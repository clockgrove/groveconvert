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
  /** Error cells occupy space even though the stored-value reader returns null for them. */
  lastError: number;
  /** The cells with a value. */
  valued: Box;
  /** The formulas that have no saved result, and their number. */
  missing: Box;
  uncached: number;
  /** Whether a cell with content is in neither, as its place or its value is written in a way not read here. */
  unsure: boolean;
}

function scan(xml: string, hiddenCells: boolean): Scan {
  let lastError = -1;
  const valued = emptyBox();
  const missing = emptyBox();
  let uncached = 0;
  let unsure = false;
  for (const [, attributes = "", body = ""] of xml.matchAll(cellTag)) {
    const value = /<(?:\w+:)?(?:v|t)\b(?:[^>]*[^>/])?>[^<]/.test(body);
    // A result of type `str` can be the empty string.
    const noResult =
      !value && /<(?:\w+:)?f\b/.test(body) && !/\bt\s*=\s*["']str["']/.test(attributes);
    if (!value && /<!|<\?/.test(body)) unsure = true;
    if (!value && !noResult) continue;
    if (noResult) uncached++;
    const at = position(attribute(` ${attributes}`, "r") ?? "");
    if (at) {
      extend(value ? valued : missing, at);
      if (value && /\bt\s*=\s*["']e["']/.test(attributes)) lastError = Math.max(at.row, lastError);
    } else if (value) unsure = true;
  }
  return { valued, missing, uncached, unsure, hiddenCells, lastError };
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
  for (const { valued: box, unsure } of scans) {
    // It may have a table, which would then be taken for another sheet's.
    if (box.bottom < 0 && unsure) return undefined;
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

/** The same from a copy with marks, which are taken out again, as are rows at the end that show nothing. */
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
    const rows = grid.slice(0, height).map((r) => r.slice(0, width));
    out.push(rows.slice(0, rows.findLastIndex((r) => r.some((c) => shownIn(c).trim() !== "")) + 1));
  }
  return next === tables.length ? out : undefined;
}

/** Retain the worksheet facts even when anydoc cannot return complete tables. */
export async function readWorkbook(bytes: Uint8Array, listed: { path: string }[]) {
  const files = unzipSync(bytes, { filter: (f) => /\.(?:xml|rels)$/i.test(f.name) });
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
  const scans = listed.map(({ path }, i) => scan(sheets[i] as string, partlyHidden.has(path)));
  const grids = await formattedGrids();
  const formatted = grids?.map((grid, i) => {
    const { path } = listed[i] as { path: string };
    const slash = path.lastIndexOf("/");
    const rels = files[`${path.slice(0, slash)}/_rels${path.slice(slash)}.rels`];
    const urls = links(sheets[i] as string, rels && strFromU8(rels));
    const { valued } = scans[i] as Scan;
    return {
      bounds: grid.length ? { ...valued, bottom: valued.top + grid.length - 1 } : emptyBox(),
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

      const boxes = scans.map((s) => s.valued);
      const anydoc = await load();
      const shown = changed ? zipSync(files, { level: 0 }) : bytes;
      let grids = plainGrids(anydoc.toDocument(shown, "xlsx"), scans);
      if (!grids) {
        if (scans.some((s) => s.unsure)) return undefined;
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

/** Stored values are indexed from A1. Include any cells the XML scan couldn't place. */
export function storedBounds(scan: Scan, data: unknown[][]): Box {
  const box = { ...scan.valued };
  if (scan.unsure) {
    data.forEach((cells, row) => {
      cells.forEach((value, col) => {
        if (value != null) extend(box, { row, col });
      });
    });
  }
  const last = data.findLastIndex((row) =>
    row.some((value) => value != null && String(value).trim() !== ""),
  );
  box.bottom = Math.max(last, scan.lastError);
  return box;
}

/** Both readers leave room for blank formulas outside the valued cells. */
export function usedRange(scan: Scan, valued: Box): Box {
  const used = { ...scan.missing };
  if (valued.bottom >= valued.top) {
    extend(used, { row: valued.top, col: valued.left });
    extend(used, { row: valued.bottom, col: valued.right });
  }
  return used;
}
