import type { Root, Table, TableRow } from "mdast";
import Papa from "papaparse";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { Warning } from "../document.ts";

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

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
}

function sheetName(name: string | undefined): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const stem = base.replace(/\.[^.]*$/, "");
  return stem === "" ? "Sheet1" : stem;
}

function parse(input: ConverterInput): { rows: string[][]; errors: Papa.ParseError[] } {
  const tsv = input.mediaType === TSV;
  const result = Papa.parse<string[]>(decode(input.bytes), {
    delimiter: tsv ? "\t" : "",
    skipEmptyLines: "greedy",
  });
  const errors = result.errors.filter((e) => e.code !== "UndetectableDelimiter");
  return { rows: result.data, errors };
}

export const csvConverter: Converter = {
  id: "csv",
  revision: "1",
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
    const { rows, errors } = parse(input);
    const book = new AnchorBook();
    const tree: Root = { type: "root", children: [] };
    const warnings: Warning[] = errors.map((e) => ({
      code: "csv_parse_error",
      message: e.row === undefined ? e.message : `${e.message} (row ${e.row + 1})`,
    }));
    if (rows.length > 0) {
      const width = Math.max(...rows.map((r) => r.length));
      const range = `A1:${a1Column(width - 1)}${rows.length}`;
      const id = book.add({ sheet: sheetName(input.name), range });
      tree.children.push(anchorBlock(gfmTable(rows, width), id));
    }
    return { tree, anchors: book.list(), warnings, assets: [] };
  },
};
