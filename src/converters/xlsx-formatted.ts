import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { unescapeXml } from "../xml.ts";
import { type Doc, load, plain } from "./anydoc.ts";

const attribute = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\s(?:\\w+:)?${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const value = m?.[1] ?? m?.[2];
  return value === undefined ? undefined : unescapeXml(value);
};

/** The letters of a 0-based column. */
function letters(col: number): string {
  let out = "";
  for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  }
  return out;
}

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

export interface Scan {
  hiddenCells: boolean;
  /** Last nonblank row before adding uncached formulas. */
  last: number;
  /** The cells with a value. */
  valued: Box;
  /** The formulas that have no saved result, and their number. */
  missing: Box;
  uncached: number;
  /** Whether a cell with content is in neither, as its place or its value is written in a way not read here. */
  unsure: boolean;
}

/** Shared and inline strings can contain multiple rich text runs. */
function blankString(xml: string): boolean {
  if (xml.includes("<![CDATA[")) return false;
  for (const [, text] of xml.matchAll(/>([^<]+)/g)) {
    if (text && unescapeXml(text).trim()) return false;
  }
  return true;
}

/** Only empty format sections affect the extent. Leave rendering to anydoc. */
function blankCells(styles: string, strings: string) {
  const formats = new Map<string, string[]>();
  for (const [tag] of styles.matchAll(/<(?:\w+:)?numFmt\b[^>]*>/g)) {
    const code = attribute(tag, "formatCode");
    const id = attribute(tag, "numFmtId");
    if (id && code?.includes(";") && !/\[[<>=]/.test(code)) {
      formats.set(id, code.replace(/"[^"]*"|\\./g, "x").split(";"));
    }
  }
  const xfs = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(styles)?.[1] ?? "";
  const sections = Array.from(xfs.matchAll(/<(?:\w+:)?xf\b[^>]*>/g), ([tag]) =>
    formats.get(attribute(tag, "numFmtId") ?? ""),
  );
  const blanks = new Set<number>();
  let index = 0;
  for (const [item] of strings.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?si>)/g)) {
    if (blankString(item)) blanks.add(index);
    index++;
  }
  return (attrs: string, body: string) => {
    const type = attribute(attrs, "t");
    const value = /<(?:\w+:)?v\b[^>]*>([^<]*)/.exec(body)?.[1];
    if (type === "s") return blanks.has(Number(value));
    if (type === "inlineStr") return blankString(body);
    if (type === "str") return !body.includes("<![CDATA[") && !unescapeXml(value ?? "").trim();
    if (type && type !== "n") return false;
    const parts = sections[Number(attribute(attrs, "s") ?? 0)];
    if (!parts) return false;
    const n = Number(value);
    // Sections are positive, negative, zero and text. With two, zero uses positive.
    return parts[n < 0 ? 1 : n === 0 && parts.length >= 3 ? 2 : 0] === "";
  };
}

function scan(xml: string, hiddenCells: boolean, blank: ReturnType<typeof blankCells>): Scan {
  let last = -1;
  const valued = emptyBox();
  const missing = emptyBox();
  let uncached = 0;
  let unsure = false;
  for (const [, attributes = "", body = ""] of xml.matchAll(cellTag)) {
    const value = /<(?:\w+:)?(?:v|t)\b(?:[^>]*[^>/])?>(?:[^<]|<!\[CDATA\[)/.test(body);
    // A result of type `str` can be the empty string.
    const noResult =
      !value && /<(?:\w+:)?f\b/.test(body) && !/\bt\s*=\s*["']str["']/.test(attributes);
    if (!value && /<!|<\?/.test(body)) unsure = true;
    if (!value && !noResult) continue;
    if (noResult) uncached++;
    const at = position(attribute(` ${attributes}`, "r") ?? "");
    if (at) {
      extend(value ? valued : missing, at);
      if (value && at.row > last && !blank(attributes, body)) last = at.row;
    } else if (value) unsure = true;
  }
  return { valued, missing, uncached, unsure, hiddenCells, last };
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

/** The most cells that merged cells beyond those with a value may add to a marked copy. */
const MOST_CELLS_ADDED = 100_000;

/** A sheet with marks around the cells with a value, and where they stand in its table. */
interface Marked {
  xml: string;
  mark: string;
  row: number;
  col: number;
}

/**
 * Adds a text at the top right, the bottom left and the bottom right of the cells with a value. anydoc
 * leaves out rows and columns at the edges that show nothing; between marks it leaves out none, and a mark
 * that is missing or elsewhere shows that it did not read the sheet whole.
 */
function withMarks(
  xml: string,
  { top, left, bottom, right }: Box,
  mark: string,
): Marked | undefined {
  // A mark inside merged cells would not be read.
  let lastRow = bottom;
  let lastCol = right;
  for (const [tag] of xml.matchAll(/<(?:\w+:)?mergeCell\b[^>]*>/g)) {
    const to = position((attribute(tag, "ref") ?? "").split(":").at(-1) ?? "");
    if (!to) continue;
    lastRow = Math.max(lastRow, to.row);
    lastCol = Math.max(lastCol, to.col);
  }
  const cells = (toRow: number, toCol: number) => (toRow - top + 1) * (toCol - left + 1);
  if (cells(lastRow, lastCol) - cells(bottom, right) > MOST_CELLS_ADDED) return undefined;
  const end = xml.lastIndexOf("sheetData>");
  const open = xml.lastIndexOf("</", end);
  const prefix = xml.slice(open + 2, end);
  if (open < 0 || !/^(?:\w+:)?$/.test(prefix)) return undefined;
  const cell = (row: number, col: number) =>
    `<${prefix}c r="${letters(col)}${row + 1}" t="inlineStr"><${prefix}is><${prefix}t>${mark}</${prefix}t></${prefix}is></${prefix}c>`;
  const row = (at: number, cells: string) => `<${prefix}row r="${at + 1}">${cells}</${prefix}row>`;
  const marks =
    row(top, cell(top, lastCol + 1)) +
    row(lastRow + 1, cell(lastRow + 1, left) + cell(lastRow + 1, lastCol + 1));
  return {
    xml: xml.slice(0, open) + marks + xml.slice(open),
    mark,
    row: lastRow + 1 - top,
    col: lastCol + 1 - left,
  };
}

type Grid = NonNullable<Doc["blocks"][number]["table"]>["grid"];

const shownIn = (slot: Grid[number][number] | undefined): string =>
  slot?.cell?.blocks.map((b) => plain(b.content)).join(" ") ?? "";

const tablesOf = (doc: Doc): (Grid | undefined)[] =>
  doc.blocks.filter((b) => b.kind === "table").map((b) => b.table?.grid);

/** Each sheet's table as anydoc gives it; undefined when they are not surely the sheets' own and whole. */
function plainGrids(doc: Doc, scans: readonly Scan[]): Grid[] | undefined {
  const tables = tablesOf(doc);
  const out: Grid[] = [];
  let next = 0;
  for (const { valued: box } of scans) {
    // anydoc's table is the cells with a value, and it has none for a sheet without any.
    const grid = box.bottom < 0 ? [] : tables[next++];
    const width = grid?.reduce((n, r) => Math.max(n, r.length), 0) ?? 0;
    if (
      !grid ||
      (box.bottom >= 0 &&
        (grid.length < box.bottom - box.top + 1 || width < box.right - box.left + 1))
    ) {
      return undefined;
    }
    out.push(grid);
  }
  return next === tables.length ? out : undefined;
}

/** The same from a copy with marks, which are taken out again, along with merge padding. */
function markedGrids(
  doc: Doc,
  boxes: readonly Box[],
  marked: readonly (Marked | undefined)[],
): Grid[] | undefined {
  const tables = tablesOf(doc);
  const out: Grid[] = [];
  let next = 0;
  for (const [i, box] of boxes.entries()) {
    const m = marked[i];
    if (!m) {
      out.push([]);
      continue;
    }
    const grid = tables[next++];
    if (
      grid?.length !== m.row + 1 ||
      shownIn(grid[0]?.[m.col]) !== m.mark ||
      shownIn(grid[m.row]?.[0]) !== m.mark ||
      shownIn(grid[m.row]?.[m.col]) !== m.mark
    ) {
      return undefined;
    }
    const height = box.bottom - box.top + 1;
    const width = box.right - box.left + 1;
    // Besides the three marks nothing may show outside the cells with a value.
    let outside = 0;
    for (const [r, row] of grid.entries()) {
      for (let c = r < height ? width : 0; c < row.length; c++) {
        if (shownIn(row[c]).trim() !== "") outside++;
      }
    }
    if (outside !== 3) return undefined;
    out.push(grid.slice(0, height).map((r) => r.slice(0, width)));
  }
  return next === tables.length ? out : undefined;
}

export function xmlParts(bytes: Uint8Array) {
  try {
    return unzipSync(bytes, { filter: (f) => /\.(?:xml|rels)$/i.test(f.name) });
  } catch {
    // A corrupt member must not prevent the stored reader from trying each sheet.
    return undefined;
  }
}

/** Retain the worksheet facts even when anydoc cannot return complete tables. */
export async function readWorkbook(
  bytes: Uint8Array,
  listed: { path: string }[],
  shared: { styles: string; sharedStrings: string },
) {
  const files = xmlParts(bytes) ?? {};
  const read = (path: string) => (files[path] ? strFromU8(files[path]) : "");
  const partlyHidden = new Set<string>();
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
  const sheets = listed.map((s) => read(s.path));
  const blank = blankCells(read(shared.styles), read(shared.sharedStrings));
  const scans = listed.map(({ path }, i) =>
    scan(sheets[i] as string, partlyHidden.has(path), blank),
  );
  const grids = await formattedGrids();
  const formatted = grids?.map((grid, i) => {
    const { path } = listed[i] as { path: string };
    const slash = path.lastIndexOf("/");
    const rels = files[`${path.slice(0, slash)}/_rels${path.slice(slash)}.rels`];
    const urls = links(sheets[i] as string, rels && strFromU8(rels));
    const facts = scans[i] as Scan;
    const { valued } = facts;
    return {
      range: usedRange(facts),
      text: (row: number, col: number) => shownIn(grid[row - valued.top]?.[col - valued.left]),
      urls,
    };
  });
  return { scans, formatted };

  async function formattedGrids(): Promise<Grid[] | undefined> {
    try {
      // anydoc reads a truncated sheet as far as it goes and says nothing.
      if (sheets.some((xml) => !/(?:<\/(?:\w+:)?\w+|\/)>\s*$/.test(xml.slice(-200))))
        return undefined;

      if (scans.some((s) => s.unsure)) return undefined;
      const boxes = scans.map((s) => s.valued);
      const anydoc = await load();
      const shown = changed ? zipSync(files, { level: 0 }) : bytes;
      let grids = plainGrids(anydoc.toDocument(shown, "xlsx"), scans);
      if (!grids) {
        // CDATA can contain literal tags, so do not splice marks into such XML.
        if (sheets.some((xml) => xml.includes("<![CDATA["))) return undefined;
        const marked: (Marked | undefined)[] = [];
        const copy = { ...files };
        for (const [i, box] of boxes.entries()) {
          const m =
            box.bottom < 0 ? undefined : withMarks(sheets[i] as string, box, `\uE000${i}\uE001`);
          if (box.bottom >= 0 && !m) return undefined;
          marked.push(m);
          if (m) copy[(listed[i] as { path: string }).path] = strToU8(m.xml);
        }
        grids = markedGrids(anydoc.toDocument(zipSync(copy, { level: 0 }), "xlsx"), boxes, marked);
      }
      return grids;
    } catch {
      return undefined;
    }
  }
}

/** Ignore merge padding and trailing blank rows in either grid. */
export function usedRange(scan: Scan, data?: unknown[][]): Box {
  const valued = { ...scan.valued, bottom: scan.last };
  // Only the stored reader can place cells whose coordinates the scan missed.
  if (data && (scan.unsure || scan.valued.bottom < 0)) {
    data.forEach((cells, row) => {
      cells.forEach((value, col) => {
        if (value != null && String(value).trim()) extend(valued, { row, col });
      });
    });
  }
  const used = { ...scan.missing };
  if (valued.bottom >= valued.top) {
    extend(used, { row: valued.top, col: valued.left });
    extend(used, { row: valued.bottom, col: valued.right });
  }
  return used;
}
