import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Format } from "@firecrawl/anydoc-wasm";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type {
  BlockContent,
  FootnoteDefinition,
  ListItem as MdListItem,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
  TableCell,
  TableRow,
} from "mdast";
import type { InlineMath, Math as MathBlock } from "mdast-util-math";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Asset, DocumentMetadata, Warning } from "../document.ts";
import { readCfb } from "../cfb.ts";
import { ConvertError, refuse } from "../errors.ts";
import { unescapeXml } from "../xml.ts";
import { inPages } from "../pages.ts";
import { scanZip, zipEntryNames } from "../zip.ts";
import { a1Column } from "./csv.ts";
import { coreMetadata, rfc3339, tagTexts } from "../ooxml-metadata.ts";
import {
  markDrawing,
  prepareOffice,
  scripts,
  withoutMarks,
  withoutRtfDeletions,
} from "./office-text.ts";
import { bare, type PptSlides, type PptTable, pptSlides } from "./ppt.ts";
import { xlsSheets } from "./xls.ts";

type Anydoc = typeof import("@firecrawl/anydoc-wasm");
export type Doc = ReturnType<Anydoc["toDocument"]>;
type Blk = Doc["blocks"][number];
type Inl = NonNullable<Blk["content"]>[number];

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const DOCM = "application/vnd.ms-word.document.macroEnabled.12";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const PPTM = "application/vnd.ms-powerpoint.presentation.macroEnabled.12";
const XLSB = "application/vnd.ms-excel.sheet.binary.macroEnabled.12";
const ODT = "application/vnd.oasis.opendocument.text";
const ODS = "application/vnd.oasis.opendocument.spreadsheet";
const ODP = "application/vnd.oasis.opendocument.presentation";
const RTF = "application/rtf";
const DOC = "application/msword";
const PPT = "application/vnd.ms-powerpoint";
const XLS = "application/vnd.ms-excel";
const EPUB = "application/epub+zip";

/** Macro-enabled variants are read by the parser of their macro-free sibling. */
const formats: Record<string, Format> = {
  [DOCX]: "docx",
  [DOCM]: "docx",
  [PPTX]: "pptx",
  [PPTM]: "pptx",
  [XLSB]: "xlsx",
  [ODT]: "odt",
  [ODS]: "ods",
  [ODP]: "odp",
  [RTF]: "rtf",
  [DOC]: "doc",
  [PPT]: "ppt",
  // anydoc tells the binary workbook from its signature.
  [XLS]: "xlsx",
  [EPUB]: "epub",
};

let loading: Promise<Anydoc> | undefined;

/** Loads the package and instantiates its wasm once. */
export function load(): Promise<Anydoc> {
  loading ??= (async () => {
    const mod = await import("@firecrawl/anydoc-wasm");
    const wasm = readFileSync(
      fileURLToPath(import.meta.resolve("@firecrawl/anydoc-wasm/anydoc_wasm_bg.wasm")),
    );
    mod.initSync({ module: wasm });
    return mod;
  })().catch((error) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

const isLegacy = (mediaType: string) => [DOC, PPT, XLS].includes(mediaType);
const isZip = (mediaType: string) => mediaType !== RTF && !isLegacy(mediaType);
const isOoxml = (mediaType: string) => [DOCX, DOCM, PPTX, PPTM, XLSB].includes(mediaType);
const isOdf = (mediaType: string) => [ODT, ODS, ODP].includes(mediaType);

const MAX_META_PART = 16 * 1024 * 1024;

/** Visits each BIFF12 record of a binary workbook part: its type and payload bounds. */
function biffRecords(
  data: Uint8Array,
  visit: (type: number, start: number, end: number) => void,
): void {
  const varint = (at: number, max: number): [number, number] => {
    let value = 0;
    for (let i = 0; i < max; i++) {
      const byte = data[at + i] ?? 0;
      value |= (byte & 0x7f) << (7 * i);
      if (!(byte & 0x80)) return [value, at + i + 1];
    }
    return [value, at + max];
  };
  let pos = 0;
  while (pos < data.length) {
    const [type, afterType] = varint(pos, 2);
    const [size, start] = varint(afterType, 4);
    visit(type, start, Math.min(start + size, data.length));
    pos = start + size;
  }
}

/** Writes one BIFF12 record: 1-2 byte type, 1-4 byte size, payload (MS-XLSB 2.1.4). */
function biffRecord(type: number, payload: Uint8Array): Uint8Array {
  const head: number[] = type < 0x80 ? [type] : [(type & 0x7f) | 0x80, type >> 7];
  let size = payload.length;
  do {
    head.push((size & 0x7f) | (size > 0x7f ? 0x80 : 0));
    size >>>= 7;
  } while (size > 0);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
}

const validTabId = (id: number) => id >= 1 && id <= 65535;

/**
 * A binary workbook with every pre-release BrtBundleSh (Excel 2007 betas wrote 4 extra bytes
 * before iTabID, which must lie in 1..65535) rewritten to the published layout, or the bytes
 * unchanged when there is none. anydoc reads only the published layout.
 */
function standardXlsbBundles(bytes: Uint8Array): Uint8Array {
  const files = unzipSync(bytes);
  const data = files["xl/workbook.bin"];
  if (!data) return bytes;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const records: Uint8Array[] = [];
  let changed = false;
  let pos = 0;
  biffRecords(data, (type, start, end) => {
    let record: Uint8Array = data.subarray(pos, end);
    pos = end;
    if (
      type === 156 &&
      start + 12 <= end &&
      !validTabId(view.getUint32(start + 4, true)) &&
      validTabId(view.getUint32(start + 8, true))
    ) {
      record = biffRecord(type, data.subarray(start + 4, end));
      changed = true;
    }
    records.push(record);
  });
  if (!changed) return bytes;
  const out = new Uint8Array(records.reduce((n, r) => n + r.length, 0));
  let at = 0;
  for (const r of records) {
    out.set(r, at);
    at += r.length;
  }
  return zipSync({ ...files, "xl/workbook.bin": out }, { level: 0 });
}

/** The sheets a binary workbook lists, in order, with the relationship id of each sheet part. */
function xlsbSheets(bytes: Uint8Array): Array<{ name: string; relId: string }> {
  const raw = unzipSync(bytes, {
    filter: (f) => f.name === "xl/workbook.bin" && f.originalSize <= MAX_META_PART,
  });
  const data = raw["xl/workbook.bin"];
  if (!data) return [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const utf16 = new TextDecoder("utf-16le");
  const wide = (at: number): [string, number] => {
    const length = view.getUint32(at, true);
    return [utf16.decode(data.subarray(at + 4, at + 4 + length * 2)), at + 4 + length * 2];
  };
  const sheets: Array<{ name: string; relId: string }> = [];
  biffRecords(data, (type, start, end) => {
    if (type !== 156 || start + 12 > end) return;
    const [relId, at] = wide(start + 8);
    const [name] = wide(at);
    if (name) sheets.push({ name, relId });
  });
  return sheets;
}

/** BIFF12 cell records that hold a value: RK, error, bool, real, string, shared string, the four formula kinds and rich string; a blank cell (1) holds none. */
const XLSB_VALUE_CELLS = new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 62]);

/**
 * Each sheet's used range in a binary workbook, from the cells that hold a value. anydoc drops
 * a sheet's leading empty rows and columns, so its table alone cannot place the range.
 */
function xlsbUsedRanges(bytes: Uint8Array): Map<string, string> {
  const ranges = new Map<string, string>();
  try {
    const sheets = xlsbSheets(bytes);
    const rels = readParts(bytes, (n) => n === "xl/_rels/workbook.bin.rels")[
      "xl/_rels/workbook.bin.rels"
    ];
    const targets = new Map<string, string>();
    for (const m of (rels ?? "").matchAll(/<Relationship\b[^>]*>/g)) {
      const id = /\bId="([^"]*)"/.exec(m[0])?.[1];
      const raw = /\bTarget="([^"]*)"/.exec(m[0])?.[1];
      if (!id || !raw) continue;
      const target = unescapeXml(raw);
      targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
    }
    const wanted = new Set(sheets.map((s) => targets.get(s.relId)));
    const parts = unzipSync(bytes, { filter: (f) => wanted.has(f.name) });
    for (const { name, relId } of sheets) {
      const data = parts[targets.get(relId) ?? ""];
      if (!data) continue;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      let row = 0;
      let top = Number.POSITIVE_INFINITY;
      let left = Number.POSITIVE_INFINITY;
      let bottom = -1;
      let right = -1;
      biffRecords(data, (type, start, end) => {
        if (start + 4 > end) return;
        if (type === 0) row = view.getUint32(start, true);
        else if (XLSB_VALUE_CELLS.has(type)) {
          const col = view.getUint32(start, true);
          top = Math.min(top, row);
          bottom = Math.max(bottom, row);
          left = Math.min(left, col);
          right = Math.max(right, col);
        }
      });
      if (bottom >= 0)
        ranges.set(name, `${a1Column(left)}${top + 1}:${a1Column(right)}${bottom + 1}`);
    }
  } catch {}
  return ranges;
}

/** Name of the first sheet, read from the container; anydoc names sheets only when there are several. */
function firstSheetName(bytes: Uint8Array, mediaType: string): string | undefined {
  try {
    if (mediaType === ODS) {
      const xml = readParts(bytes, (n) => n === "content.xml")["content.xml"] ?? "";
      const name = /<table:table\b[^>]*\btable:name="([^"]*)"/.exec(xml)?.[1];
      return name ? unescapeXml(name) : undefined;
    }
    return xlsbSheets(bytes)[0]?.name;
  } catch {}
  return undefined;
}

/** Inflates only the parts `wanted` selects. */
function readParts(bytes: Uint8Array, wanted: (name: string) => boolean): Record<string, string> {
  const raw = unzipSync(bytes, {
    filter: (f) => wanted(f.name) && f.originalSize <= MAX_META_PART,
  });
  const out: Record<string, string> = {};
  for (const [name, data] of Object.entries(raw)) out[name] = strFromU8(data);
  return out;
}

interface PackageInfo {
  metadata: Omit<DocumentMetadata, "mediaType">;
  /** Source's own page or slide count. */
  pages?: number;
  macros: boolean;
  /** Hidden sheets of a legacy workbook, which anydoc leaves out. */
  hiddenSheets?: string[];
  /** Whether a Word file holds text marked hidden. */
  hiddenText?: boolean;
  /** Count of external references that nothing fetches. */
  external: number;
}

function readPackage(bytes: Uint8Array, mediaType: string): PackageInfo {
  const info: PackageInfo = { metadata: {}, macros: false, external: 0 };
  if (isLegacy(mediaType)) {
    info.macros = readCfb(bytes)?.entries.some((e) => /^_?VBA/i.test(e.name)) ?? false;
    if (mediaType === PPT) info.pages = pptSlides(bytes)?.count;
    const sheets = mediaType === XLS ? xlsSheets(bytes) : undefined;
    if (sheets) {
      const hidden = sheets.filter((s) => s.hidden).map((s) => s.name);
      info.metadata.properties = {
        sheets: sheets.map((s) => s.name),
        ...(hidden.length > 0 ? { hiddenSheets: hidden } : {}),
      };
      info.hiddenSheets = hidden;
    }
    return info;
  }
  if (!isZip(mediaType)) return info;
  const parts = readParts(bytes, (n) => {
    const lower = n.toLowerCase();
    return (
      lower.endsWith(".rels") ||
      lower === "word/document.xml" ||
      lower === "ppt/presentation.xml" ||
      lower === "docprops/core.xml" ||
      lower === "docprops/app.xml" ||
      lower === "meta.xml" ||
      lower === "content.xml" ||
      lower === "meta-inf/container.xml" ||
      lower.endsWith(".opf")
    );
  });
  info.macros = zipEntryNames(bytes).some(
    (n) => /(^|\/)vbaProject\.bin$/i.test(n) || /^(Basic|Scripts)\//.test(n),
  );
  const md = info.metadata;

  if (isOoxml(mediaType)) {
    for (const [name, xml] of Object.entries(parts)) {
      if (name.endsWith(".rels"))
        info.external += (xml.match(/<(?:\w+:)?Relationship\b[^>]*>/g) ?? []).filter(
          (r) =>
            /TargetMode\s*=\s*["']External["']/.test(r) &&
            !/Type\s*=\s*["'][^"']*\/hyperlink["']/.test(r),
        ).length;
    }
    info.hiddenText = /<w:vanish(?:\s*\/>|\s+w:val\s*=\s*"(?:1|true|on)")/.test(
      parts["word/document.xml"] ?? "",
    );
    const core = parts["docProps/core.xml"] ?? "";
    Object.assign(md, coreMetadata(core));
    const app = parts["docProps/app.xml"] ?? "";
    const count = Number(
      tagTexts(app, mediaType === DOCX || mediaType === DOCM ? "Pages" : "Slides")[0],
    );
    // A deck's own list of slides; the count its properties declare is optional and can be stale.
    const slides = ooxmlSlides(parts["ppt/presentation.xml"] ?? "")?.items.length;
    if (slides) info.pages = slides;
    else if (Number.isInteger(count) && count >= 1) info.pages = count;
  } else if (isOdf(mediaType)) {
    const meta = parts["meta.xml"] ?? "";
    const title = tagTexts(meta, "dc:title")[0];
    if (title) md.title = title;
    const author = tagTexts(meta, "meta:initial-creator")[0] ?? tagTexts(meta, "dc:creator")[0];
    if (author) md.authors = [author];
    const language = tagTexts(meta, "dc:language")[0];
    if (language) md.language = language;
    const created = rfc3339(tagTexts(meta, "meta:creation-date")[0]);
    if (created) md.created = created;
    const modified = rfc3339(tagTexts(meta, "dc:date")[0]);
    if (modified) md.modified = modified;
    const count = Number(/meta:page-count="(\d+)"/.exec(meta)?.[1]);
    const content = parts["content.xml"] ?? "";
    const slides = mediaType === ODP ? content.match(odpPage)?.length : undefined;
    if (slides) info.pages = slides;
    else if (Number.isInteger(count) && count >= 1) info.pages = count;
    info.external = (
      content.match(
        /<draw:(?:object|object-ole|image|plugin|floating-frame)\b[^>]*xlink:href="(?:https?|ftp|file):/gi,
      ) ?? []
    ).length;
  } else if (mediaType === EPUB) {
    const root = /full-path="([^"]+)"/.exec(parts["META-INF/container.xml"] ?? "")?.[1];
    const opf =
      (root && parts[root]) || Object.entries(parts).find(([n]) => n.endsWith(".opf"))?.[1] || "";
    const title = tagTexts(opf, "dc:title")[0];
    if (title) md.title = title;
    const creators = tagTexts(opf, "dc:creator");
    if (creators.length > 0) md.authors = creators;
    const language = tagTexts(opf, "dc:language")[0];
    if (language) md.language = language;
    const created = rfc3339(tagTexts(opf, "dc:date")[0]);
    if (created) md.created = created;
    const modified = rfc3339(
      [...opf.matchAll(/<meta\b[^>]*property="dcterms:modified"[^>]*>([^<]*)</g)].map((m) =>
        (m[1] ?? "").trim(),
      )[0],
    );
    if (modified) md.modified = modified;
  }
  return info;
}

const fallbackPages = (bytes: number) => Math.max(1, Math.ceil(bytes / 3000));

export const plain = (inlines: readonly Inl[] | undefined): string =>
  (inlines ?? [])
    .map((i) => {
      if (i.kind === "text" || i.kind === "math") return i.text ?? "";
      if (i.kind === "link") return plain(i.content);
      if (i.kind === "image") return i.alt ?? "";
      if (i.kind === "lineBreak") return " ";
      return "";
    })
    .join("")
    .replace(/[\uE5B1-\uE5B3]/g, "")
    .replace(/\s+/g, " ")
    .trim();

interface Ctx {
  /** Asset names by anydoc asset id. */
  assetNames: Map<number, string>;
  notePrefix: string;
  droppedImages: number;
  noteRefs: Map<string, string[]>;
  /** Anchor ids of the top-level block being mapped. */
  current: string[];
}

function styled(text: string, style: Inl["style"]): PhrasingContent[] {
  if (!style || !(style.bold || style.italic || style.strike || style.code))
    return [{ type: "text", value: text }];
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
  const lead = m?.[1] ?? "";
  const core = m?.[2] ?? text;
  const trail = m?.[3] ?? "";
  if (core === "") return [{ type: "text", value: text }];
  let node: PhrasingContent = style.code
    ? { type: "inlineCode", value: core }
    : { type: "text", value: core };
  if (style.strike) node = { type: "delete", children: [node] };
  if (style.italic) node = { type: "emphasis", children: [node] };
  if (style.bold) node = { type: "strong", children: [node] };
  const out: PhrasingContent[] = [];
  if (lead) out.push({ type: "text", value: lead });
  out.push(node);
  if (trail) out.push({ type: "text", value: trail });
  return out;
}

const sameStyle = (a: Inl["style"], b: Inl["style"]) =>
  a?.bold === b?.bold && a?.italic === b?.italic && a?.strike === b?.strike && a?.code === b?.code;

function phrasing(inlines: readonly Inl[] | undefined, ctx: Ctx): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  const list = inlines ?? [];
  for (let i = 0; i < list.length; i++) {
    const inl = list[i] as Inl;
    switch (inl.kind) {
      case "text": {
        let text = inl.text ?? "";
        while (list[i + 1]?.kind === "text" && sameStyle(inl.style, list[i + 1]?.style)) {
          i++;
          text += list[i]?.text ?? "";
        }
        if (text !== "") out.push(...scripts(text, (part) => styled(part, inl.style)));
        break;
      }
      case "link": {
        const children = phrasing(inl.content, ctx);
        const value = inl.target?.value ?? "";
        const url = inl.target?.kind === "anchor" ? `#${value}` : value;
        if (children.length === 0) children.push({ type: "text", value });
        out.push({ type: "link", url, children });
        break;
      }
      case "image": {
        const alt = inl.alt ?? "";
        const source = inl.source;
        if (
          source?.kind === "asset" &&
          source.assetId !== undefined &&
          ctx.assetNames.has(source.assetId)
        ) {
          out.push({ type: "image", url: ctx.assetNames.get(source.assetId) as string, alt });
        } else {
          if (source?.kind === "external") ctx.droppedImages++;
          if (alt) out.push({ type: "text", value: alt });
        }
        break;
      }
      case "noteRef": {
        const id = `${ctx.notePrefix}${inl.noteId ?? ""}`;
        const refs = ctx.noteRefs.get(id) ?? [];
        for (const a of ctx.current) if (!refs.includes(a)) refs.push(a);
        ctx.noteRefs.set(id, refs);
        out.push({ type: "footnoteReference", identifier: id, label: id });
        break;
      }
      case "lineBreak":
        out.push({ type: "break" });
        break;
      case "math":
        out.push({ type: "inlineMath", value: inl.text ?? "" } satisfies InlineMath);
        break;
      case "checkbox":
        out.push({ type: "text", value: inl.checked ? "[x] " : "[ ] " });
        break;
      default:
        break;
    }
  }
  return out;
}

/** The inline content of a block, flattened for a table cell. */
function cellContent(blocks: readonly Blk[], ctx: Ctx): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  const add = (nodes: PhrasingContent[]) => {
    if (nodes.length === 0) return;
    if (out.length > 0) out.push({ type: "break" });
    out.push(...nodes);
  };
  for (const b of blocks) {
    if (b.content) add(phrasing(b.content, ctx));
    else if (b.text !== undefined) add([{ type: "text", value: withoutMarks(b.text) }]);
    else if (b.list) for (const item of b.list.items) add(cellContent(item.blocks, ctx));
    else if (b.blocks) add(cellContent(b.blocks, ctx));
    else if (b.table) {
      for (const row of b.table.grid)
        for (const slot of row) if (slot.cell) add(cellContent(slot.cell.blocks, ctx));
    }
  }
  return out;
}

function block(b: Blk, ctx: Ctx): RootContent[] {
  switch (b.kind) {
    case "heading": {
      const children = phrasing(b.content, ctx);
      if (children.length === 0) return [];
      const depth = Math.min(6, Math.max(1, b.level ?? 1)) as 1 | 2 | 3 | 4 | 5 | 6;
      return [{ type: "heading", depth, children }];
    }
    case "paragraph": {
      const children = phrasing(b.content, ctx);
      // A page break comes as a line break at the edge of its paragraph.
      while (children.at(-1)?.type === "break") children.pop();
      while (children[0]?.type === "break") children.shift();
      return children.length === 0 ? [] : [{ type: "paragraph", children }];
    }
    case "list": {
      const list = b.list;
      if (!list) return [];
      const items: MdListItem[] = list.items.map((item) => ({
        type: "listItem",
        spread: false,
        children: item.blocks.flatMap((x) => block(x, ctx)) as BlockContent[],
      }));
      const ordered = list.marker !== "bullet";
      return [
        {
          type: "list",
          ordered,
          start: ordered ? list.start : null,
          spread: false,
          children: items,
        },
      ];
    }
    case "table": {
      const table = b.table;
      if (!table || table.grid.length === 0) return [];
      if (table.kind === "layout") {
        return table.grid.flatMap((row) =>
          row.flatMap((slot) => (slot.cell ? slot.cell.blocks.flatMap((x) => block(x, ctx)) : [])),
        );
      }
      const columns = table.grid.reduce((n, r) => Math.max(n, r.length), 0);
      const rows: TableRow[] = table.grid.map((row) => {
        const cells: TableCell[] = [];
        for (let c = 0; c < columns; c++) {
          const slot = row[c];
          cells.push({
            type: "tableCell",
            children: slot?.cell ? cellContent(slot.cell.blocks, ctx) : [],
          });
        }
        return { type: "tableRow", children: cells };
      });
      return [
        { type: "table", align: Array.from({ length: columns }, () => null), children: rows },
      ];
    }
    case "blockQuote":
      return [
        {
          type: "blockquote",
          children: (b.blocks ?? []).flatMap((x) => block(x, ctx)) as BlockContent[],
        },
      ];
    case "codeBlock":
      return [{ type: "code", lang: b.lang || null, value: b.text ?? "" }];
    case "rule":
      return [{ type: "thematicBreak" }];
    case "math":
      return [{ type: "math", value: b.text ?? "" } satisfies MathBlock];
    default:
      return [];
  }
}

/**
 * A sheet table's used range, from the grid positions that hold content. anydoc keeps an ODS
 * sheet's leading empty rows and columns, so grid indexes are true A1 offsets there.
 */
function usedRange(b: Blk | undefined): string {
  let top = Number.POSITIVE_INFINITY;
  let left = Number.POSITIVE_INFINITY;
  let bottom = 0;
  let right = 0;
  b?.table?.grid.forEach((row, r) => {
    row.forEach((slot, c) => {
      if (slot.kind !== "origin" || !slot.cell?.blocks.length) return;
      top = Math.min(top, r);
      bottom = Math.max(bottom, r);
      left = Math.min(left, c);
      right = Math.max(right, c);
    });
  });
  if (top === Number.POSITIVE_INFINITY) return "A1:A1";
  return `${a1Column(left)}${top + 1}:${a1Column(right)}${bottom + 1}`;
}

type Placement =
  | { kind: "section" }
  /** With `titled`, a slide's title names a section too. */
  | { kind: "slide"; slide: number; titled?: boolean }
  | { kind: "sheet"; first?: string; ranges?: Map<string, string> };

/** True when the blocks hold an image and no text. */
function imagesOnly(blocks: RootContent[]): boolean {
  let images = 0;
  const hasText = (node: Nodes): boolean => {
    if (node.type === "image") images++;
    if ("value" in node) return node.value.trim() !== "";
    return "children" in node && node.children.some(hasText);
  };
  return !blocks.some(hasText) && images > 0;
}

class Mapper {
  readonly book = new AnchorBook();
  readonly tree: Root = { type: "root", children: [] };
  readonly assets: Asset[] = [];
  readonly warnings: Warning[] = [];
  readonly assetBytes: Map<string, Uint8Array> | undefined;
  droppedImages = 0;
  readonly #names = new Set<string>();
  readonly #stack: Array<{ level: number; text: string }> = [];

  constructor(keepAssets: boolean) {
    if (keepAssets) this.assetBytes = new Map();
  }

  #addAssets(doc: Doc): Map<number, string> {
    const names = new Map<number, string>();
    for (const a of doc.assets) {
      let name = a.originPart.split("/").pop() || `asset-${a.id}`;
      if (this.#names.has(name)) name = `${this.assets.length + 1}-${name}`;
      this.#names.add(name);
      names.set(a.id, name);
      const sha256 = createHash("sha256").update(a.data).digest("hex");
      this.assets.push({
        id: `asset${this.assets.length + 1}`,
        name,
        mediaType: a.mediaType,
        byteLength: a.data.byteLength,
        sha256,
      });
      this.assetBytes?.set(sha256, a.data);
    }
    return names;
  }

  #section(): string | undefined {
    return this.#stack.length > 0 ? this.#stack.map((s) => s.text).join(" > ") : undefined;
  }

  /** Maps a document's blocks into the tree and anchors them. */
  add(doc: Doc, place: Placement, notePrefix = ""): void {
    const before = this.tree.children.length;
    const ctx: Ctx = {
      assetNames: this.#addAssets(doc),
      notePrefix,
      droppedImages: 0,
      noteRefs: new Map(),
      current: [],
    };
    const blocks = doc.blocks;
    const sheetOf = (index: number): { sheet: string; range: string } | undefined => {
      if (place.kind !== "sheet") return undefined;
      const b = blocks[index];
      const at = (sheet: string, table: Blk | undefined) => ({
        sheet,
        range: place.ranges?.get(sheet) ?? usedRange(table),
      });
      if (b?.kind === "heading") {
        const sheet = plain(b.content);
        return sheet ? at(sheet, blocks[index + 1]) : undefined;
      }
      if (index === 0 && place.first) return at(place.first, b);
      return undefined;
    };
    let sheetAnchor: string | undefined;
    const titled = place.kind === "slide" && place.titled === true;
    if (titled) this.#stack.length = 0;
    blocks.forEach((b, index) => {
      const slideAnchor =
        place.kind === "slide" ? this.book.add({ slide: place.slide }) : undefined;
      let anchorId: string | undefined;
      if (place.kind === "slide" && !titled) {
        // The slide is the only place.
      } else if (place.kind === "sheet") {
        const sheet = sheetOf(index);
        if (sheet) sheetAnchor = this.book.add(sheet);
        anchorId = sheetAnchor;
      } else if (b.kind === "heading") {
        const text = plain(b.content);
        if (text) {
          const level = b.level ?? 1;
          while (this.#stack.length > 0 && (this.#stack.at(-1)?.level ?? 0) >= level)
            this.#stack.pop();
          this.#stack.push({ level, text });
        }
        const section = this.#section();
        if (section) anchorId = this.book.add({ section });
      } else {
        const section = this.#section();
        if (section) anchorId = this.book.add({ section });
      }
      ctx.current = [slideAnchor, anchorId].filter((id) => id !== undefined);
      for (const node of block(b, ctx)) {
        if (ctx.current.length > 0) anchorBlock(node, ...ctx.current);
        this.tree.children.push(node);
      }
    });
    for (const note of doc.notes) {
      const id = `${notePrefix}${note.id}`;
      const refs = ctx.noteRefs.get(id);
      if (!refs) continue;
      const def: FootnoteDefinition = {
        type: "footnoteDefinition",
        identifier: id,
        label: id,
        children: note.blocks.flatMap((x) => block(x, ctx)) as BlockContent[],
      };
      if (def.children.length === 0) continue;
      anchorBlock(def, ...refs);
      this.tree.children.push(def);
    }
    this.droppedImages += ctx.droppedImages;
    if (imagesOnly(this.tree.children.slice(before))) {
      const slide = place.kind === "slide" ? place.slide : undefined;
      this.warnings.push({
        code: "needs_ocr",
        message: `${slide === undefined ? "the document" : `slide ${slide}`} holds only images, which are not read`,
        ...(slide === undefined ? {} : { anchor: this.book.add({ slide }) }),
      });
    }
  }
}

/**
 * One package per slide, each with only that slide listed, built on demand so that only one
 * re-packed copy exists at a time; undefined when the slide order cannot be read.
 */
interface SlideVariants {
  count: number;
  /** Indexes of the slides a presentation skips. */
  hidden?: ReadonlySet<number>;
  build(index: number): Uint8Array;
}

// Section extensions repeat slide IDs in lists of their own after the presentation list.
function ooxmlSlides(xml: string) {
  const list = /<(?:\w+:)?sldIdLst\b[^>]*>([\s\S]*?)<\/(?:\w+:)?sldIdLst>/.exec(xml);
  if (!list) return undefined;
  const inner = list[1] ?? "";
  const items = inner.match(/<(?:\w+:)?sldId\b[^>]*\/>/g);
  if (!items) return undefined;
  return {
    items,
    only(index: number) {
      return xml.replace(inner, () => items[index] ?? "");
    },
  };
}

function ooxmlSlideVariants(bytes: Uint8Array): SlideVariants | undefined {
  const files = unzipSync(bytes);
  const presentation = files["ppt/presentation.xml"];
  if (!presentation) return undefined;
  const xml = strFromU8(presentation);
  const slides = ooxmlSlides(xml);
  if (!slides) return undefined;
  const { items } = slides;
  const targets = new Map(
    [
      ...strFromU8(files["ppt/_rels/presentation.xml.rels"] ?? new Uint8Array()).matchAll(
        /<(?:\w+:)?Relationship\b[^>]*>/g,
      ),
    ].map(([tag]) => [/\sId="([^"]*)"/.exec(tag)?.[1], /\sTarget="([^"]*)"/.exec(tag)?.[1] ?? ""]),
  );
  const parts = items.map((item) => {
    const target = targets.get(/\sr:id="([^"]*)"/.exec(item)?.[1]) ?? "";
    return target.startsWith("/") ? target.slice(1) : `ppt/${target}`;
  });
  // Slides and media are most of a deck, so a slide's package holds only what it may show: itself, and
  // the notes, slides and media that its own relationships name, or those of anything but a slide.
  const relsOf = (part: string) => part.replace(/([^/]+)$/, "_rels/$1.rels");
  const slideRels = new Set(parts.map(relsOf));
  const own = /^ppt\/(?:media|slides|notesSlides)\//;
  const owned = new Map<string, string[]>();
  const rest: Record<string, Uint8Array> = {};
  for (const [name, file] of Object.entries(files)) {
    if (!own.test(name) && !slideRels.has(name) && !parts.includes(name)) rest[name] = file;
    else if (!name.endsWith(".rels")) {
      const base = name.slice(name.lastIndexOf("/") + 1);
      owned.set(base, [...(owned.get(base) ?? []), name]);
    }
  }
  const namedIn = (rels: string): string[] =>
    [...strFromU8(files[rels] ?? new Uint8Array()).matchAll(/\sTarget="([^"]*)"/g)].flatMap(
      ([, target = ""]) => owned.get(target.slice(target.lastIndexOf("/") + 1)) ?? [],
    );
  const shared = Object.keys(rest)
    .filter((name) => name.endsWith(".rels") && name !== "ppt/_rels/presentation.xml.rels")
    .flatMap(namedIn);
  const hidden = new Set<number>();
  parts.forEach((name, i) => {
    const part = files[name];
    if (part) files[name] = strToU8(markDrawing(strFromU8(part)));
    if (part && /<(?:\w+:)?sld\b[^>]*\sshow="(?:0|false)"/.test(strFromU8(part))) hidden.add(i);
  });
  return {
    count: items.length,
    hidden,
    build(index) {
      const kept = slides.only(index);
      const part = parts[index] ?? "";
      const named = namedIn(relsOf(part));
      const notes = named.filter((name) => name.startsWith("ppt/notesSlides/"));
      const shown = [part, ...shared, ...named, ...notes.flatMap((name) => namedIn(relsOf(name)))]
        .flatMap((name) => [name, relsOf(name)])
        .filter((name) => files[name]);
      return zipSync(
        {
          ...rest,
          ...Object.fromEntries(shown.map((name) => [name, files[name] as Uint8Array])),
          "ppt/presentation.xml": new TextEncoder().encode(kept),
        },
        { level: 0 },
      );
    },
  };
}

// End a self-closing page at its own tag, even when the next page has a body.
const odpPage =
  /<draw:page(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*?(?:\/>|>[\s\S]*?<\/draw:page\s*>)/g;

function odpSlideVariants(bytes: Uint8Array): SlideVariants | undefined {
  const files = unzipSync(bytes);
  const content = files["content.xml"];
  if (!content) return undefined;
  const xml = strFromU8(content);
  const count = xml.match(odpPage)?.length;
  if (!count) return undefined;
  return {
    count,
    build(keep) {
      let i = -1;
      const only = xml.replace(odpPage, (m) => (++i === keep ? m : ""));
      return zipSync({ ...files, "content.xml": new TextEncoder().encode(only) }, { level: 0 });
    },
  };
}

/** The text of a block and all it holds, as `bare` leaves it. */
const bareText = (b: Blk): string =>
  bare(plain(b.content) + (b.text ?? "")) +
  [...(b.list?.items.flatMap((item) => item.blocks) ?? []), ...(b.blocks ?? [])]
    .map(bareText)
    .join("");

/** Puts a table in place of the run of blocks that are its cells; the blocks as they are when none match. */
function withTable(blocks: Blk[], table: PptTable): Blk[] {
  // A block with no text, such as a table already placed, is no part of a cell.
  const texts = blocks.map((b) => bareText(b) || "\0");
  if (table.cells.every((c) => c.text === "")) return blocks;
  for (let from = 0; from < blocks.length; from++) {
    let next = from;
    const held = table.cells.map((cell) => {
      const start = next;
      let text = "";
      while (text.length < cell.text.length && next < blocks.length) text += texts[next++];
      return text === cell.text ? blocks.slice(start, next) : undefined;
    });
    if (held.includes(undefined)) continue;
    const grid: NonNullable<Blk["table"]>["grid"] = Array.from({ length: table.rows }, () =>
      Array.from({ length: table.columns }, () => ({ kind: "covered" as const })),
    );
    table.cells.forEach(({ row, column, rowSpan, colSpan }, i) => {
      const cell = { blocks: held[i] ?? [], rowSpan, colSpan };
      (grid[row] as (typeof grid)[number])[column] = { kind: "origin", cell };
    });
    const block: Blk = { kind: "table", table: { grid, headerRows: 1, kind: "data" } };
    return [...blocks.slice(0, from), block, ...blocks.slice(next)];
  }
  return blocks;
}

/**
 * The blocks of each slide of a legacy presentation, by converting each slide alone. Undefined unless
 * the slides together are exactly what the whole file gives, so no text is lost, doubled or misplaced.
 */
function pptSlideBlocks(
  whole: Doc,
  slides: PptSlides,
  parse: (bytes: Uint8Array) => Doc,
): Blk[][] | undefined {
  try {
    const each = Array.from({ length: slides.count }, (_, i) => {
      const only = slides.only(i);
      return only ? parse(only).blocks : [];
    });
    return whole.notes.length === 0 && JSON.stringify(each.flat()) === JSON.stringify(whole.blocks)
      ? each.map((blocks, i) => slides.tables(i).reduce(withTable, blocks))
      : undefined;
  } catch {
    return undefined;
  }
}

function failure(error: unknown, id: string): ConvertError {
  if (error instanceof ConvertError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "encrypted")
    return new ConvertError("input_refused", message, { reason: "encrypted" }, { cause: error });
  if (code === "resourceLimit") return refuse("maxInflatedBytes", message);
  return new ConvertError("convert_failed", message, { converter: id }, { cause: error });
}

export const anydocConverter: Converter = {
  id: "anydoc",
  revision: "7",
  accepts: Object.keys(formats),
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    try {
      await load();
      return true;
    } catch {
      return false;
    }
  },
  async estimate(input: ConverterInput): Promise<Estimate> {
    let pages: number | undefined;
    try {
      pages = readPackage(input.bytes, input.mediaType).pages;
    } catch {}
    return {
      mediaType: input.mediaType,
      bytes: input.bytes.byteLength,
      pages: pages ?? fallbackPages(input.bytes.byteLength),
      pagesExact: pages !== undefined,
    };
  },
  async convert(input: ConverterInput): Promise<ConverterResult> {
    const format = formats[input.mediaType];
    if (!format)
      throw new ConvertError("unsupported_media", `anydoc does not accept ${input.mediaType}`, {
        mediaType: input.mediaType,
      });
    if (isZip(input.mediaType)) scanZip(input.bytes, input.limits);
    let anydoc: Anydoc;
    try {
      anydoc = await load();
    } catch (cause) {
      throw new ConvertError(
        "unavailable",
        "anydoc wasm could not be loaded",
        { converter: "anydoc" },
        { cause },
      );
    }
    let info: PackageInfo;
    try {
      info = readPackage(input.bytes, input.mediaType);
    } catch (cause) {
      throw failure(cause, "anydoc");
    }
    const mapper = new Mapper(input.keepAssets === true);
    const warnings = mapper.warnings;
    let comments = 0;
    const parse = (bytes: Uint8Array): Doc => anydoc.toDocument(bytes, format);

    try {
      let variants: SlideVariants | undefined;
      if (input.mediaType === PPTX || input.mediaType === PPTM)
        variants = ooxmlSlideVariants(input.bytes);
      else if (input.mediaType === ODP) variants = odpSlideVariants(input.bytes);

      if (variants) {
        let failed = 0;
        let tried = 0;
        for (let i = 0; i < variants.count; i++) {
          const slide = i + 1;
          if (input.pages && !inPages(input.pages, slide)) continue;
          tried++;
          try {
            mapper.add(parse(variants.build(i)), { kind: "slide", slide }, `s${slide}-`);
            if (variants.hidden?.has(i)) {
              warnings.push({
                code: "hidden_text_kept",
                message: `Slide ${slide} is hidden in the presentation; its text was kept.`,
                anchor: mapper.book.add({ slide }),
              });
            }
          } catch (error) {
            const code = (error as { code?: unknown } | null)?.code;
            if (code === "encrypted" || code === "resourceLimit") throw error;
            failed++;
            warnings.push({
              code: "slide_failed",
              message: `Slide ${slide} could not be converted: ${error instanceof Error ? error.message : String(error)}`,
              anchor: mapper.book.add({ slide }),
            });
          }
        }
        if (failed > 0 && failed === tried)
          throw new ConvertError("convert_failed", "No slide could be converted", {
            converter: "anydoc",
          });
      } else {
        let bytes = input.bytes;
        if (input.mediaType === XLSB) bytes = standardXlsbBundles(bytes);
        else if (input.mediaType === RTF) bytes = withoutRtfDeletions(bytes);
        else if ([DOCX, DOCM, ODT, ODS].includes(input.mediaType)) {
          const word = isOoxml(input.mediaType);
          const ready = prepareOffice(bytes, word ? "word" : "odf");
          bytes = ready.bytes;
          comments = ready.comments;
        }
        const xls = input.mediaType === XLS ? xlsSheets(bytes) : undefined;
        const place: Placement =
          input.mediaType === XLS
            ? {
                kind: "sheet",
                first: xls?.find((s) => !s.hidden && s.range)?.name,
                ranges: new Map(xls?.flatMap((s) => (s.range ? [[s.name, s.range]] : []))),
              }
            : input.mediaType === ODS || input.mediaType === XLSB
              ? {
                  kind: "sheet",
                  first: firstSheetName(bytes, input.mediaType),
                  ranges: input.mediaType === XLSB ? xlsbUsedRanges(bytes) : undefined,
                }
              : { kind: "section" };
        const doc = parse(bytes);
        const deck = input.mediaType === PPT ? pptSlides(bytes) : undefined;
        const slides = deck && pptSlideBlocks(doc, deck, parse);
        if (slides)
          slides.forEach((blocks, i) => {
            mapper.add(
              { blocks, notes: [], assets: i === 0 ? doc.assets : [] },
              { kind: "slide", slide: i + 1, titled: true },
            );
          });
        else mapper.add(doc, place);
      }
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === "needsOcr") {
        warnings.push({
          code: "needs_ocr",
          message: error instanceof Error ? error.message : "Pages need OCR",
        });
      } else {
        throw failure(error, "anydoc");
      }
    }

    if (comments > 0) {
      warnings.push({
        code: "comments_ignored",
        message: `${comments} comment(s) were left out.`,
      });
    }
    if (info.hiddenSheets?.length) {
      warnings.push({
        code: "hidden_text_removed",
        message: `Hidden sheets were left out: ${info.hiddenSheets.join(", ")}.`,
      });
    }
    if (info.hiddenText) {
      warnings.push({
        code: "hidden_text_kept",
        message: "The document has text marked hidden; it was kept.",
      });
    }
    if (info.macros) {
      warnings.push({
        code: "macros_ignored",
        message: "The document contains macros; they were not read or run.",
      });
    }
    const external = info.external > 0 ? info.external : mapper.droppedImages;
    if (external > 0) {
      warnings.push({
        code: "external_reference_ignored",
        message: `${external} external reference(s) were not fetched.`,
      });
    }
    const metadata: ConverterResult["metadata"] = { ...info.metadata };
    if (info.pages !== undefined) metadata.pageCount = info.pages;
    const result: ConverterResult = {
      tree: mapper.tree,
      metadata,
      anchors: mapper.book.list(),
      warnings,
      assets: mapper.assets,
    };
    if (mapper.assetBytes) result.assetBytes = mapper.assetBytes;
    return result;
  },
};
