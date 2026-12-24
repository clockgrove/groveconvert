import type { Heading, Root, Text } from "mdast";
import readXlsxFile, { readSheet } from "read-excel-file/universal-single-thread";
import { strFromU8, unzipSync } from "fflate";
import { Parser } from "saxen";
import { AnchorBook, anchorBlock } from "../anchors.ts";
import type { Converter, ConverterInput, ConverterResult, Estimate } from "../converter.ts";
import type { DocumentMetadata, Warning } from "../document.ts";
import { refuse } from "../errors.ts";
import { ConvertError } from "../errors.ts";
import { coreMetadata } from "../ooxml-metadata.ts";
import { a1Column, gfmTable } from "./csv.ts";
import { type FormattedBook, readFormatted } from "./xlsx-formatted.ts";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XLSM = "application/vnd.ms-excel.sheet.macroEnabled.12";

interface Package {
  metadata: Omit<DocumentMetadata, "mediaType">;
  hasMacros: boolean;
}

/** Checks the container's limits and reads the core properties and the presence of a VBA part; nothing else is inflated. */
function inspect(input: ConverterInput): Package {
  let hasMacros = false;
  let inflated = 0;
  let entries = 0;
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(input.bytes, {
      filter(file) {
        entries++;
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
  return { metadata: core ? coreMetadata(strFromU8(core)) : {}, hasMacros };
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
 * The sheet names in `xl/workbook.xml`, in its order, spelled as read-excel-file takes them.
 * No worksheet is read, so a damaged one is still listed. The parts that every sheet needs are
 * checked: without them the workbook cannot be read. A workbook with no sheets is a failure.
 */
function sheetNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const book = "xl/workbook.xml";
  const rels = "xl/_rels/workbook.xml.rels";
  try {
    const parts = unzipSync(bytes, { filter: (f) => f.name === book || f.name === rels });
    for (const name of [book, rels]) if (!parts[name]) throw new Error(`${name} is missing`);
    eachTag(strFromU8(parts[book] as Uint8Array), (tag, { name }) => {
      if (tag === "sheet" && name) names.push(unescapeName(name));
    });
    const shared = { styles: "xl/styles.xml", sharedStrings: "xl/sharedStrings.xml" };
    eachTag(strFromU8(parts[rels] as Uint8Array), (tag, { Type = "", Target }) => {
      const type = Type.slice(Type.lastIndexOf("/") + 1);
      if (tag === "Relationship" && Target && (type === "styles" || type === "sharedStrings")) {
        shared[type] = Target.startsWith("/") ? Target.slice(1) : `xl/${Target}`;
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
  if (names.length === 0) throw failed("the workbook lists no sheets");
  return names;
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
  revision: "4",
  accepts: [XLSX, XLSM],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  async available() {
    return typeof readSheet === "function";
  },
  async estimate(input): Promise<Estimate> {
    inspect(input);
    return {
      mediaType: input.mediaType,
      bytes: input.bytes.byteLength,
      pages: sheetNames(input.bytes).length,
      pagesExact: true,
    };
  },
  async convert(input): Promise<ConverterResult> {
    const pkg = inspect(input);
    const book = await readFormatted(input.bytes);
    return book ? formatted(book, pkg) : raw(input, pkg);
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

/** The workbook with each cell as its number format shows it. */
function formatted(workbook: FormattedBook, pkg: Package): ConverterResult {
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const warnings: Warning[] = pkg.hasMacros ? [macros] : [];
  for (const sheet of workbook.sheets) {
    const heading = headingOf(sheet.name);
    if (!sheet.cells) {
      tree.children.push(heading);
      continue;
    }
    const { rows, top, left } = sheet.cells;
    const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
    const range = `${a1Column(left)}${top + 1}:${a1Column(left + width - 1)}${top + rows.length}`;
    const id = book.add({ sheet: sheet.name, range });
    const table = gfmTable(
      rows.map((r) => r.map((c) => c.text)),
      width,
    );
    rows.forEach((row, r) => {
      row.forEach(({ url }, c) => {
        const cell = table.children[r]?.children[c];
        if (url && cell && cell.children.length > 0) {
          cell.children = [{ type: "link", url, children: cell.children as Text[] }];
        }
      });
    });
    tree.children.push(anchorBlock(heading, id), anchorBlock(table, id));
    if (sheet.hiddenCells) {
      warnings.push({
        code: "hidden_text_kept",
        message: `Sheet "${sheet.name}" has hidden rows or columns; their cells were kept.`,
        anchor: id,
      });
    }
    if (sheet.uncached > 0) {
      warnings.push({
        code: "formula_not_cached",
        message: `${sheet.uncached} formula(s) on sheet "${sheet.name}" have no saved result; their cells are blank`,
        anchor: id,
      });
    }
  }
  return {
    tree,
    metadata: metadataOf(
      pkg,
      workbook.sheets.map((s) => s.name),
      workbook.sheets.filter((s) => s.hidden).map((s) => s.name),
    ),
    anchors: book.list(),
    warnings,
    assets: [],
  };
}

/** The workbook's stored values without their formats, for one the formatted reader cannot take. */
async function raw(input: ConverterInput, pkg: Package): Promise<ConverterResult> {
  const names = sheetNames(input.bytes);
  // Every sheet at once; when one sheet breaks that, each is read alone and a failure is a warning.
  let all: Map<string, Cell[][]> | undefined;
  try {
    const sheets = await readXlsxFile(input.bytes);
    all = new Map(sheets.map((s) => [s.sheet, s.data as Cell[][]]));
  } catch {
    all = undefined;
  }
  const book = new AnchorBook();
  const tree: Root = { type: "root", children: [] };
  const warnings: Warning[] = [];
  if (pkg.hasMacros) warnings.push(macros);
  warnings.push({
    code: "cell_formats_ignored",
    message:
      "the workbook is too large or damaged to read with its formats; cells hold stored values, and error values are blank",
  });
  for (const name of names) {
    let data: Cell[][];
    try {
      data = all?.get(name) ?? ((await readSheet(input.bytes, name)) as Cell[][]);
    } catch (cause) {
      warnings.push({
        code: "sheet_failed",
        message: `sheet "${name}" could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
      continue;
    }
    // The library keeps leading empty rows and columns as nulls, so indexes are true A1 offsets.
    const filled = data.map((row) => row.findIndex((c) => c !== null && c !== undefined));
    const first = data.findIndex((_, i) => (filled[i] as number) >= 0);
    const heading = headingOf(name);
    if (first < 0) {
      tree.children.push(heading);
      continue;
    }
    const last = filled.findLastIndex((c) => c >= 0);
    let left = Number.POSITIVE_INFINITY;
    let right = 0;
    data.forEach((row, i) => {
      if ((filled[i] as number) < 0) return;
      left = Math.min(left, filled[i] as number);
      right = Math.max(
        right,
        row.findLastIndex((c) => c !== null && c !== undefined),
      );
    });
    const rows = data
      .slice(first, last + 1)
      .map((row) => Array.from({ length: right - left + 1 }, (_, i) => text(row[left + i])));
    const range = `${a1Column(left)}${first + 1}:${a1Column(right)}${last + 1}`;
    const id = book.add({ sheet: name, range });
    tree.children.push(anchorBlock(heading, id), anchorBlock(gfmTable(rows, right - left + 1), id));
  }
  return {
    tree,
    metadata: metadataOf(pkg, names, []),
    anchors: book.list(),
    warnings,
    assets: [],
  };
}
