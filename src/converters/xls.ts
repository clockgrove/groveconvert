import { a1Column } from "./csv.ts";
import { readCfb } from "../cfb.ts";

export interface XlsSheet {
  name: string;
  hidden: boolean;
  /** Used range in A1 notation; absent for a sheet with no value. */
  range?: string;
}

const BOF = 0x809;
const EOF = 0x0a;
const BOUNDSHEET = 0x85;
/** FORMULA, LABELSST, NUMBER, LABEL, BOOLERR, RK: one cell each, by row and column. */
const CELLS = new Set([0x06, 0xfd, 0x203, 0x204, 0x205, 0x27e]);
/** Several cells of one row. */
const MULRK = 0xbd;

/**
 * The worksheets of a legacy workbook in order. anydoc drops a sheet's leading empty rows and columns,
 * so where its table stands has to be read from the file. Undefined when it is not a BIFF8 workbook.
 */
export function xlsSheets(bytes: Uint8Array): XlsSheet[] | undefined {
  const book = readCfb(bytes)?.stream("Workbook");
  if (!book) return undefined;
  const dv = new DataView(book.buffer, book.byteOffset, book.byteLength);
  const sheets: XlsSheet[] = [];
  const { length: end } = book;
  function* records(from: number): Generator<{ type: number; at: number; size: number }> {
    for (let at = from; at + 4 <= end; ) {
      const type = dv.getUint16(at, true);
      const size = dv.getUint16(at + 2, true);
      if (at + 4 + size > end) return;
      yield { type, at: at + 4, size };
      if (type === EOF) return;
      at += 4 + size;
    }
  }
  for (const { type, at, size } of records(0)) {
    if (type === BOF && dv.getUint16(at, true) !== 0x600) return undefined;
    // Only worksheets: a chart or macro sheet has no table.
    if (type !== BOUNDSHEET || size < 8 || book[at + 5] !== 0) continue;
    const length = book[at + 6] as number;
    const wide = ((book[at + 7] as number) & 1) === 1;
    const name = Buffer.from(
      book.subarray(at + 8, Math.min(at + size, at + 8 + length * (wide ? 2 : 1))),
    ).toString(wide ? "utf16le" : "latin1");
    let [top, left, bottom, right] = [Infinity, Infinity, -1, -1];
    for (const cell of records(dv.getUint32(at, true))) {
      if (!CELLS.has(cell.type) && cell.type !== MULRK) continue;
      if (cell.size < 6) continue;
      const row = dv.getUint16(cell.at, true);
      const col = dv.getUint16(cell.at + 2, true);
      const last = cell.type === MULRK ? dv.getUint16(cell.at + cell.size - 2, true) : col;
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      left = Math.min(left, col);
      right = Math.max(right, last);
    }
    sheets.push({
      name,
      hidden: ((book[at + 4] as number) & 3) !== 0,
      ...(bottom < 0
        ? {}
        : { range: `${a1Column(left)}${top + 1}:${a1Column(right)}${bottom + 1}` }),
    });
  }
  return sheets.length > 0 ? sheets : undefined;
}
