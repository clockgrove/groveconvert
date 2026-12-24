import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { unescapeXml } from "../xml.ts";
import { type Doc, load, plain } from "./anydoc.ts";

/** A cell as its number format shows it, with the web or mail address it links to. */
export interface FormattedCell {
  text: string;
  url?: string;
}

export interface FormattedSheet {
  name: string;
  hidden: boolean;
  /** Whether rows or columns with content may be hidden in it. */
  hiddenCells: boolean;
  /** Formulas the file holds no result for. */
  uncached: number;
  /** The used cells, with the 0-based position of the first; undefined on an empty sheet. */
  cells?: { rows: FormattedCell[][]; top: number; left: number };
}

export interface FormattedBook {
  sheets: FormattedSheet[];
}

const attribute = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : unescapeXml(value);
};

/** 0-based row and column of an A1 reference. */
function position(ref: string): { row: number; col: number } | undefined {
  const m = /^([A-Z]{1,3})(\d+)/.exec(ref);
  if (!m) return undefined;
  let col = 0;
  for (const ch of m[1] as string) col = col * 26 + ch.charCodeAt(0) - 64;
  return { row: Number(m[2]) - 1, col: col - 1 };
}

/** Relationship targets of a part by id: package paths inside `xl/`, or the address when external. */
function relationships(xml: string): Map<string, { target: string; external: boolean }> {
  const out = new Map<string, { target: string; external: boolean }>();
  for (const [tag] of xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)) {
    const id = attribute(tag, "Id");
    const target = attribute(tag, "Target");
    if (id && target) {
      out.set(id, { target, external: attribute(tag, "TargetMode") === "External" });
    }
  }
  return out;
}

const cellTag = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;

interface Box {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

const emptyBox = (): Box => ({ top: Infinity, left: Infinity, bottom: -1, right: -1 });

function extend(box: Box, { row, col }: { row: number; col: number }): void {
  box.top = Math.min(box.top, row);
  box.left = Math.min(box.left, col);
  box.bottom = Math.max(box.bottom, row);
  box.right = Math.max(box.right, col);
}

const isBlank = (xml: string): boolean => unescapeXml(xml).trim() === "";

/** The text of a string's `t` elements, still escaped. */
const textOf = (xml: string): string =>
  [...xml.matchAll(/<(?:\w+:)?t\b[^>]*?(?:\/>|>([^<]*)<)/g)].map((m) => m[1] ?? "").join("");

/** The indexes of the shared strings that show nothing. */
function blankStrings(xml: string): Set<string> {
  const out = new Set<string>();
  let index = 0;
  for (const [, body = ""] of xml.matchAll(
    /<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g,
  )) {
    if (isBlank(textOf(body))) out.add(String(index));
    index++;
  }
  return out;
}

/** Whether a cell with a value may show nothing: a blank string, or a number whose format can hide it. */
function mayShowNothing(attributes: string, body: string, blanks: ReadonlySet<string>): boolean {
  const type = attribute(attributes, "t") ?? "n";
  const value = /<(?:\w+:)?v\b[^>]*>([^<]*)/.exec(body)?.[1] ?? "";
  if (type === "s") return blanks.has(value.trim());
  if (type === "str") return isBlank(value);
  if (type === "inlineStr") return isBlank(textOf(body));
  return type === "n" && (attribute(attributes, "s") ?? "0") !== "0";
}

/**
 * The cells with a value, the formulas that have no saved result and their number, and the last row
 * that is sure to show something, or -1.
 */
function scan(
  xml: string,
  blanks: ReadonlySet<string>,
): { valued: Box; missing: Box; uncached: number; shown: number } {
  const valued = emptyBox();
  const missing = emptyBox();
  let uncached = 0;
  let shown = -1;
  for (const [, inTag = "", body = ""] of xml.matchAll(cellTag)) {
    const attributes = ` ${inTag}`;
    const value = /<(?:\w+:)?(?:v|t)\b[^>/]*>[^<]/.test(body);
    // A result of type `str` can be the empty string.
    const noResult =
      !value && /<(?:\w+:)?f\b/.test(body) && !/\bt\s*=\s*["']str["']/.test(attributes);
    if (!value && !noResult) continue;
    if (noResult) uncached++;
    const at = position(attribute(attributes, "r") ?? "");
    if (!at) continue;
    extend(value ? valued : missing, at);
    if (value && at.row > shown && !mayShowNothing(attributes, body, blanks)) shown = at.row;
  }
  return { valued, missing, uncached, shown };
}

/** Addresses of linked cells by `row,col`; only web and mail links are kept. */
function links(xml: string, rels: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const targets = relationships(rels ?? "");
  for (const [tag] of xml.matchAll(/<(?:\w+:)?hyperlink\b[^>]*>/g)) {
    const at = position(attribute(tag, "ref") ?? "");
    const rel = targets.get(attribute(tag, "id") ?? "");
    if (at && rel?.external && /^(?:https?|mailto):/i.test(rel.target)) {
      out.set(`${at.row},${at.col}`, rel.target);
    }
  }
  return out;
}

/**
 * Reads a workbook with every cell as its number format shows it: `$1,200.50`, `09:15:00`,
 * `02134`, `#DIV/0!`, dates as `2026-03-14`. Undefined when anydoc cannot read the workbook
 * whole or its sheets do not match the package, so the caller can read the stored values.
 */
export async function readFormatted(bytes: Uint8Array): Promise<FormattedBook | undefined> {
  let doc: Doc;
  let listed: { name: string; hidden: boolean; path: string }[];
  const partlyHidden = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => /\.(?:xml|rels)$/i.test(f.name) });
    const read = (name: string): string => {
      const part = files[name];
      return part ? strFromU8(part) : "";
    };
    const workbook = read("xl/workbook.xml");
    const targets = relationships(read("xl/_rels/workbook.xml.rels"));
    listed = [...workbook.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)].map(([tag]) => {
      const target = targets.get(attribute(tag, "id") ?? "")?.target ?? "";
      return {
        name: attribute(tag, "name") ?? "",
        hidden: /hidden$/i.test(attribute(tag, "state") ?? ""),
        path: target.startsWith("/") ? target.slice(1) : `xl/${target}`,
      };
    });
    if (listed.length === 0 || listed.some((s) => !s.name || !files[s.path])) return undefined;
    // anydoc leaves out hidden sheets, rows and columns, so they are shown to it.
    let changed = false;
    const show = (path: string, hidden: RegExp): void => {
      const xml = read(path);
      const shown = xml.replace(hidden, "$1");
      if (shown === xml) return;
      files[path] = strToU8(shown);
      changed = true;
      partlyHidden.add(path);
    };
    show(
      "xl/workbook.xml",
      /(<(?:\w+:)?sheet\b[^>]*?)\sstate\s*=\s*(?:"(?:very)?hidden"|'(?:very)?hidden')/gi,
    );
    for (const { path } of listed) {
      show(path, /(<(?:\w+:)?(?:row|col)\b[^>]*?)\shidden\s*=\s*(?:"(?:1|true)"|'(?:1|true)')/g);
    }
    const shown = changed ? zipSync(files, { level: 0 }) : bytes;
    doc = (await load()).toDocument(shown, "xlsx");
  } catch {
    return undefined;
  }

  // A sheet's table comes after a heading with its name, which the only sheet of a workbook does not have.
  // A sheet that shows nothing has neither.
  const tables = doc.blocks.flatMap((b, i) => {
    const heading = doc.blocks[i - 1];
    return b.kind === "table" && b.table
      ? [
          {
            grid: b.table.grid,
            sheet: heading?.kind === "heading" ? plain(heading.content) : undefined,
          },
        ]
      : [];
  });
  const strings = files["xl/sharedStrings.xml"];
  const blanks = blankStrings(strings ? strFromU8(strings) : "");
  const sheets: FormattedSheet[] = [];
  let next = 0;
  for (const { name, hidden, path } of listed) {
    const xml = strFromU8(files[path] as Uint8Array);
    // anydoc reads a truncated sheet as far as it goes and says nothing.
    if (!/(?:<\/(?:\w+:)?\w+|\/)>\s*$/.test(xml.slice(-200))) return undefined;
    const { valued, missing, uncached, shown } = scan(xml, blanks);
    const table = tables[next];
    const another = !table || (table.sheet !== undefined && table.sheet !== name);
    const empty = valued.bottom < 0 || (shown < 0 && another);
    if (empty && uncached === 0) {
      sheets.push({ name, hidden, hiddenCells: false, uncached: 0 });
      continue;
    }
    const grid = empty ? [] : tables[next++]?.grid;
    const width = grid?.reduce((n, r) => Math.max(n, r.length), 0) ?? 0;
    // anydoc leaves out rows at the end that show nothing.
    if (
      !grid ||
      (!empty && (grid.length < shown - valued.top + 1 || width < valued.right - valued.left + 1))
    ) {
      return undefined;
    }
    const used = { ...missing };
    if (!empty) {
      extend(used, { row: valued.top, col: valued.left });
      extend(used, { row: valued.top + grid.length - 1, col: valued.right });
    }
    const slash = path.lastIndexOf("/");
    const rels = files[`${path.slice(0, slash)}/_rels${path.slice(slash)}.rels`];
    const urls = links(xml, rels && strFromU8(rels));
    const blank = (count: number): FormattedCell[] =>
      Array.from({ length: Math.max(0, count) }, () => ({ text: "" }));
    // Blank cells for the formulas without a result that lie outside the table.
    const before = grid.length > 0 ? valued.left - used.left : 0;
    const full = Math.max(before + width, used.right - used.left + 1);
    const rows = grid.map((row, r) => {
      const cells = row.map((slot, c): FormattedCell => {
        const text = slot.cell?.blocks.map((b) => plain(b.content)).join(" ") ?? "";
        const url = urls.get(`${valued.top + r},${valued.left + c}`);
        return url ? { text, url } : { text };
      });
      return [...blank(before), ...cells, ...blank(full - before - cells.length)];
    });
    if (grid.length > 0) {
      for (let r = used.top; r < valued.top; r++) rows.unshift(blank(full));
    }
    while (rows.length < used.bottom - used.top + 1) rows.push(blank(full));
    sheets.push({
      name,
      hidden,
      hiddenCells: partlyHidden.has(path),
      uncached,
      cells: { rows, top: used.top, left: used.left },
    });
  }
  return next === tables.length ? { sheets } : undefined;
}
