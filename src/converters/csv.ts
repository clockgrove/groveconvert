import type { Root, Table, TableRow } from "mdast";
import Papa from "papaparse";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";
import { decodeText } from "../text.ts";

const CSV = "text/csv";
const TSV = "text/tab-separated-values";

/** Column letters for a 0-based column index: 0 is A, 26 is AA. */
export function a1Column(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

/** GFM table whose first row is the header; every row is padded to `width` cells. */
export function gfmTable(rows: string[][], width: number): Table {
  const row = (cells: string[]): TableRow => ({
    type: "tableRow",
    children: Array.from({ length: width }, (_, i) => {
      const text = (cells[i] ?? "").replace(/\s*[\r\n]+\s*/g, " ");
      return {
        type: "tableCell",
        children: text === "" ? [] : [{ type: "text", value: text }],
      };
    }),
  });
  return {
    type: "table",
    align: Array.from({ length: width }, () => null),
    children: rows.map(row),
  };
}

function sheetName(name: string | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.[^.]*$/, "");
  return stem === "" ? "Sheet1" : stem;
}

const sampled = 200;

/**
 * The delimiter that splits most of the first rows into the same number of columns. Between two that do so
 * equally, a comma that only ever stands inside numbers is a decimal mark, and more columns beat fewer.
 */
function delimiterOf(text: string): string {
  let best = { delimiter: ",", share: 0, width: 1 };
  for (const delimiter of [",", ";", "\t", "|"]) {
    if (!text.includes(delimiter)) continue;
    const { data } = Papa.parse<string[]>(text, { delimiter, preview: sampled });
    const rows = data.filter((row) => row.some((cell) => cell.trim() !== ""));
    const widths = new Map<number, number>();
    for (const row of rows) widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    const [width, count] = [...widths].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0] ?? [1, 0];
    if (width < 2) continue;
    const share = count / rows.length;
    const decimal =
      best.delimiter === "," && best.width > 1 && !/(?:^|\D),|,(?!\d)/m.test(text.slice(0, 20_000));
    if (share > best.share || (share === best.share && (decimal || width > best.width))) {
      best = { delimiter, share, width };
    }
  }
  return best.delimiter;
}

interface Parsed {
  /** The rows that hold something. */
  rows: string[][];
  /** The 1-based numbers of the first and last of them, counting blank lines as a spreadsheet does. */
  first: number;
  last: number;
  errors: Papa.ParseError[];
}

function parse(input: ConverterInput): Parsed {
  const tsv = input.mediaType === TSV;
  const text = decodeText(input.bytes, input.hints.encoding);
  const result = Papa.parse<string[]>(text, { delimiter: tsv ? "\t" : delimiterOf(text) });
  const filled = (row: string[]): boolean => row.some((cell) => cell.trim() !== "");
  return {
    rows: result.data.filter(filled),
    first: result.data.findIndex(filled) + 1,
    last: result.data.findLastIndex(filled) + 1,
    errors: result.errors,
  };
}

export const csvConverter: Converter = {
  id: "csv",
  revision: "3",
  accepts: [CSV, TSV],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return typeof Papa.parse === "function";
  },
  async estimate(input): Promise<Estimate> {
    const { rows } = parse(input);
    return {
      mediaType: input.mediaType,
      bytes: input.bytes.byteLength,
      pages: Math.max(1, Math.ceil(rows.length / 50)),
      pagesExact: false,
    };
  },
  async convert(input): Promise<ConverterResult> {
    const { rows, first, last, errors } = parse(input);
    const book = new AnchorBook();
    const tree: Root = { type: "root", children: [] };
    const warnings: Warning[] = errors.map((e) => ({
      code: "csv_parse_error",
      message: e.row === undefined ? e.message : `${e.message} (row ${e.row + 1})`,
    }));
    if (rows.length > 0) {
      const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
      const range = `A${first}:${a1Column(width - 1)}${last}`;
      const id = book.add({ sheet: sheetName(input.name), range });
      tree.children.push(anchorBlock(gfmTable(rows, width), id));
    }
    return { tree, anchors: book.list(), warnings, assets: [] };
  },
};
