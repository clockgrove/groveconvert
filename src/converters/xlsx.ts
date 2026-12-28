import type { Heading, Root, Text } from "mdast";
import readXlsxFile, { readSheet } from "read-excel-file/universal-single-thread";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { Parser } from "saxen";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { DocumentMetadata, Warning } from "../document.ts";
import { refuse } from "../errors.ts";
import { ConvertError } from "../errors.ts";
import { unescapeXml } from "../xml.ts";
import { coreMetadata } from "../ooxml-metadata.ts";
import { a1Column, gfmTable } from "./csv.ts";
import { type Scan, readWorkbook, xmlParts, usedRange } from "./xlsx-formatted.ts";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSM = "application/vnd.ms-excel.sheet.macroEnabled.12";

interface Package {
  paths: Set<string>;
  metadata: Omit<DocumentMetadata, "mediaType">;
  hasMacros: boolean;
}

const workbookRels = "xl/_rels/workbook.xml.rels";

function partPath(target: string, paths: Set<string>): string {
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
  if (paths.has(path) || !path.includes("%")) return path;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** The two readers disagree on percent decoding. Give both the same unambiguous ZIP names. */
function workbookBytes(bytes: Uint8Array, names: Set<string>): Uint8Array {
  const rels = unzipSync(bytes, { filter: (f) => f.name === workbookRels })[workbookRels];
  if (!rels) return bytes;
  const relationships = strFromU8(rels);
  if (!relationships.includes("%")) return bytes;
  const moves = new Map<string, string>();
  let next = 0;
  const xml = relationships.replace(/<(?:\w+:)?Relationship\b[^>]*>/g, (tag) => {
    if (/\sTargetMode\s*=\s*["']External["']/.test(tag)) return tag;
    if (!/\sType\s*=\s*["'][^"']*\/(?:worksheet|styles|sharedStrings)["']/.test(tag)) return tag;
    return tag.replace(/\sTarget\s*=\s*(?:"([^"]*)"|'([^']*)')/, (attr, double, single) => {
      const target = unescapeXml(double ?? single);
      if (!target.includes("%")) return attr;
      const path = partPath(target, names);
      if (!names.has(path)) return attr;
      let alias = moves.get(path);
      if (!alias) {
        do {
          alias = `part${next++}.xml`;
        } while (names.has(`xl/${alias}`) || names.has(`xl/_rels/${alias}.rels`));
        moves.set(path, alias);
      }
      return ` Target="${alias}"`;
    });
  });
  if (!moves.size) return bytes;
  const files = xmlParts(bytes);
  if (!files) return bytes;
  files[workbookRels] = strToU8(xml);
  for (const [path, alias] of moves) {
    const part = files[path];
    if (!part) continue;
    files[`xl/${alias}`] = part;
    delete files[path];
    const slash = path.lastIndexOf("/");
    const links = files[`${path.slice(0, slash)}/_rels${path.slice(slash)}.rels`];
    if (links) files[`xl/_rels/${alias}.rels`] = links;
  }
  return zipSync(files, { level: 0 });
}

function inspect(input: ConverterInput): Package {
  let hasMacros = false;
  let inflated = 0;
  const names = new Set<string>();
  let entries = 0;
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(input.bytes, {
      filter(file) {
        entries++;
        names.add(file.name);
        inflated += file.originalSize;
        if (file.name === "xl/vbaProject.bin") hasMacros = true;
        return file.name === "docProps/core.xml";
      },
    });
  } catch (cause) {
    throw new ConvertError(
      "convert_failed",
      "not a readable spreadsheet package",
      { converter: "xlsx" },
      { cause },
    );
  }
  if (entries > input.limits.maxZipEntries) {
    throw refuse("maxZipEntries", `workbook has ${entries} zip entries`);
  }
  if (inflated > input.limits.maxInflatedBytes) {
    throw refuse("maxInflatedBytes", `workbook inflates to ${inflated} bytes`);
  }
  const core = parts["docProps/core.xml"];
  return {
    paths: names,
    metadata: core ? coreMetadata(strFromU8(core)) : {},
    hasMacros,
  };
}

const failed = (message: string, cause?: unknown) =>
  new ConvertError("convert_failed", message, { converter: "xlsx" }, { cause });

/** Calls `open` with each start tag of a part, names without their prefixes. Throws on XML that is not well formed. */
function eachTag(
  xml: string,
  open: (name: string, attributes: Record<string, string>) => void = () => {},
): void {
  const local = (name: string) => name.slice(name.indexOf(":") + 1);
  const parser = new Parser();
  parser.on("error", (error) => {
    throw error;
  });
  parser.on("openTag", (name, attributes, decode) => {
    const values = Object.entries(attributes())
      .filter(([key]) => !key.startsWith("xmlns:"))
      .map(([key, value]) => [local(key), decode(value)]);
    open(local(name), Object.fromEntries(values));
  });
  parser.write(xml);
  parser.end();
}

/** Undoes the `_xHHHH_` escapes of a string in a workbook (ECMA-376 part 1, 22.9.2.19). */
const unescapeName = (name: string): string =>
  name.replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));

/**
 * Sheet names, visibility and worksheet paths in workbook order.
 * No worksheet is read, so a damaged one is still listed. The parts that every sheet needs are
 * checked: without them the workbook cannot be read. A workbook with no sheets is a failure.
 */
function listSheets(bytes: Uint8Array, paths: Set<string>) {
  const sheets: { name: string; hidden: boolean; id: string }[] = [];
  const targets = new Map<string, { path: string; chart: boolean }>();
  const shared = { styles: "xl/styles.xml", sharedStrings: "xl/sharedStrings.xml" };
  const book = "xl/workbook.xml";
  const rels = workbookRels;
  try {
    const parts = unzipSync(bytes, { filter: (f) => f.name === book || f.name === rels });
    for (const name of [book, rels]) if (!parts[name]) throw new Error(`${name} is missing`);
    eachTag(strFromU8(parts[book] as Uint8Array), (tag, { name, state = "", id = "" }) => {
      if (tag === "sheet" && name)
        sheets.push({ name: unescapeName(name), hidden: /hidden$/i.test(state), id });
    });
    eachTag(strFromU8(parts[rels] as Uint8Array), (tag, { Type = "", Target, Id, TargetMode }) => {
      if (tag === "Relationship" && Id && Target && TargetMode !== "External")
        targets.set(Id, { path: partPath(Target, paths), chart: Type.endsWith("/chartsheet") });
      const type = Type.slice(Type.lastIndexOf("/") + 1);
      if (tag === "Relationship" && Target && (type === "styles" || type === "sharedStrings")) {
        shared[type] = partPath(Target, paths);
      }
    });
    const needed = Object.values(shared);
    for (const part of Object.values(
      unzipSync(bytes, { filter: (f) => needed.includes(f.name) }),
    )) {
      eachTag(strFromU8(part));
    }
  } catch (cause) {
    throw failed("the workbook could not be read", cause);
  }
  if (sheets.length === 0) throw failed("the workbook lists no sheets");
  return {
    shared,
    sheets: sheets.map(({ id, ...sheet }) => ({
      ...sheet,
      ...(targets.get(id) ?? { path: "", chart: false }),
    })),
  };
}

type Cell = string | number | boolean | Date | null | undefined;

function text(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) {
    const iso = cell.toISOString();
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  }
  if (typeof cell === "boolean") return cell ? "TRUE" : "FALSE";
  return String(cell);
}

export const xlsxConverter: Converter = {
  id: "xlsx",
  revision: "6",
  accepts: [XLSX, XLSM],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return typeof readSheet === "function";
  },
  async estimate(input): Promise<Estimate> {
    const pkg = inspect(input);
    return {
      mediaType: input.mediaType,
      bytes: input.bytes.byteLength,
      pages: listSheets(input.bytes, pkg.paths).sheets.length,
      pagesExact: true,
    };
  },
  async convert(input): Promise<ConverterResult> {
    const pkg = inspect(input);
    const bytes = workbookBytes(input.bytes, pkg.paths);
    return convertWorkbook(bytes, pkg);
  },
};

const macros: Warning = {
  code: "macros_ignored",
  message: "the workbook contains macros; they were not run",
};

const headingOf = (name: string): Heading => ({
  type: "heading",
  depth: 2,
  children: [{ type: "text", value: name }],
});

const metadataOf = (pkg: Package, names: string[], hidden: string[]) => ({
  ...pkg.metadata,
  properties: { sheets: names, ...(hidden.length > 0 ? { hiddenSheets: hidden } : {}) },
});

async function convertWorkbook(bytes: Uint8Array, pkg: Package): Promise<ConverterResult> {
  const { sheets, shared } = listSheets(bytes, pkg.paths);
  const { scans, formatted } = await readWorkbook(bytes, sheets, shared);
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const warnings: Warning[] = pkg.hasMacros ? [macros] : [];
  let all: Cell[][][] | undefined;
  if (!formatted) {
    warnings.push({
      code: "cell_formats_ignored",
      message:
        "the workbook is too large or damaged to read with its formats; cells hold stored values, and error values are blank",
    });
    try {
      all = (await readXlsxFile(bytes)).map((s) => s.data as Cell[][]);
    } catch {
      // Retry separately so a damaged sheet does not cost the others their tables.
    }
  }
  for (const [i, sheet] of sheets.entries()) {
    const heading = headingOf(sheet.name);
    if (sheet.chart) {
      tree.children.push(heading);
      continue;
    }
    const scan = scans[i] as Scan;
    let values = formatted?.[i];
    if (!values) {
      try {
        const data = all?.[i] ?? ((await readSheet(bytes, i + 1)) as Cell[][]);
        values = {
          range: usedRange(scan, data),
          text: (r, c) => text(data[r]?.[c]),
          urls: new Map(),
        };
      } catch (cause) {
        warnings.push({
          code: "sheet_failed",
          message: `sheet "${sheet.name}" could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
        });
        continue;
      }
    }
    const { top, left, right, bottom } = values.range;
    if (bottom < 0) {
      tree.children.push(heading);
      continue;
    }
    const width = right - left + 1;
    const { text: valueAt, urls } = values;
    const rows = Array.from({ length: bottom - top + 1 }, (_, r) =>
      Array.from({ length: width }, (_, c) => valueAt(top + r, left + c)),
    );
    const range = `${a1Column(left)}${top + 1}:${a1Column(right)}${bottom + 1}`;
    const id = book.add({ sheet: sheet.name, range });
    const table = gfmTable(rows, width);
    for (const [position, url] of urls) {
      const [r, c] = position.split(",").map(Number) as [number, number];
      const cell = table.children[r - top]?.children[c - left];
      if (cell && cell.children.length > 0) {
        cell.children = [{ type: "link", url, children: cell.children as Text[] }];
      }
    }
    tree.children.push(anchorBlock(heading, id), anchorBlock(table, id));
    if (scan.hiddenCells) {
      warnings.push({
        code: "hidden_text_kept",
        message: `Sheet "${sheet.name}" has hidden rows or columns; their cells were kept.`,
        anchor: id,
      });
    }
    if (scan.uncached > 0) {
      warnings.push({
        code: "formula_not_cached",
        message: `${scan.uncached} formula(s) on sheet "${sheet.name}" have no saved result; their cells are blank`,
        anchor: id,
      });
    }
  }
  return {
    tree,
    metadata: metadataOf(
      pkg,
      sheets.map((s) => s.name),
      sheets.filter((s) => s.hidden).map((s) => s.name),
    ),
    anchors: book.list(),
    warnings,
    assets: [],
  };
}
