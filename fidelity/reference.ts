import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The kinds of document the set covers, in the order they are reported. */
export const formats = ["multi-column-pdf", "scan", "spreadsheet", "presentation"] as const;
export type Format = (typeof formats)[number];

/** Where an item stands in the source. `within` is the sheet's used range, so a citation cannot be broader. */
export type Place = { page: number } | { slide: number } | Cell;
export interface Cell {
  sheet: string;
  cell: string;
  within: string;
}

/** A run of text, copied from the source. */
export interface Passage {
  at: Place;
  text: string;
}

/** A value and what gives it its meaning: the labels of its row and column, or the words around it. */
export type Value = { at: Place; value: string } & (
  | {
      /** Text of other cells in the value's row, enough to tell the row apart. */
      row: string[];
      /** Headers over the value, outermost first. All but the last may span several columns. */
      column: string[];
    }
  | {
      /** The words around the value, with `{}` in its place. */
      text: string;
    }
);

/** The checked answers for one corpus document. */
export interface Reference {
  /** The document's id in `corpus/manifest.json`, which is also this file's name. */
  id: string;
  format: Format;
  /** How the answers were read from the source, without a GroveConvert conversion. */
  checked: string;
  /** In reading order. */
  passages: Passage[];
  /** Empty only when the document has no number worth checking. */
  values: Value[];
}

/** The corners of an A1 range, 1-based and inclusive; undefined when it is not one. */
export function parseRange(range: string): [number, number, number, number] | undefined {
  const m = /^\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/.exec(range.toUpperCase());
  if (!m) return undefined;
  const column = (letters: string) =>
    [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const left = column(m[1] as string);
  const top = Number(m[2]);
  return [left, top, column(m[3] ?? (m[1] as string)), Number(m[4] ?? m[2])];
}

/** Whether range `outer` contains range `inner`; false when either is not a range. */
export function contains(outer: string, inner: string): boolean {
  const o = parseRange(outer);
  const i = parseRange(inner);
  return !!o && !!i && o[0] <= i[0] && o[1] <= i[1] && o[2] >= i[2] && o[3] >= i[3];
}

const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isTexts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);

const placeKind: Record<Format, string> = {
  "multi-column-pdf": "page",
  scan: "page",
  spreadsheet: "sheet",
  presentation: "slide",
};

function placeProblem(at: Partial<Record<string, unknown>> | undefined, kind: string) {
  if (typeof at !== "object" || at === null) return "at must be an object";
  if (kind === "sheet") {
    if (Object.keys(at).sort().join() !== "cell,sheet,within")
      return "at must have sheet, cell and within";
    if (!isText(at.sheet)) return "at.sheet must be a sheet name";
    if (!contains(String(at.within), String(at.cell))) return "at.cell must lie in at.within";
    return undefined;
  }
  const n = at[kind];
  if (Object.keys(at).join() !== kind || !Number.isInteger(n) || (n as number) < 1)
    return `at must be a ${kind} number`;
  return undefined;
}

/** Every problem with a reference file's content, `[]` when it is valid. */
export function validateReference(value: unknown, id: string): string[] {
  const r = value as Partial<Reference> | null;
  if (typeof r !== "object" || r === null) return [`${id}: must be an object`];
  const out: string[] = [];
  const unknown = Object.keys(r).filter(
    (k) => !["id", "format", "checked", "passages", "values"].includes(k),
  );
  if (unknown.length > 0) out.push(`unknown key ${unknown.join(", ")}`);
  if (r.id !== id) out.push("id must match the file name");
  if (!isText(r.checked)) out.push("checked must say how the answers were read");
  const kind = r.format && placeKind[r.format];
  if (!kind)
    return [...out, `format must be one of ${formats.join(", ")}`].map((p) => `${id}: ${p}`);
  if (!Array.isArray(r.passages) || r.passages.length === 0) out.push("passages must not be empty");
  if (!Array.isArray(r.values)) out.push("values must be an array");
  const items = (list: unknown): Record<string, unknown>[] =>
    Array.isArray(list) ? (list as Record<string, unknown>[]) : [];
  items(r.passages).forEach((p, i) => {
    const problem = placeProblem(p.at as never, kind);
    if (problem) out.push(`passage ${i + 1}: ${problem}`);
    if (!isText(p.text)) out.push(`passage ${i + 1}: text must not be empty`);
  });
  items(r.values).forEach((v, i) => {
    const problem = placeProblem(v.at as never, kind);
    if (problem) out.push(`value ${i + 1}: ${problem}`);
    if (!isText(v.value) || !/\d/.test(v.value)) out.push(`value ${i + 1}: value needs a digit`);
    const inText = isText(v.text) && v.text.split("{}").length === 2 && v.text.trim() !== "{}";
    const inTable = isTexts(v.row) && isTexts(v.column);
    if (inText === inTable) out.push(`value ${i + 1}: needs row and column, or text with one {}`);
  });
  return out.map((p) => `${id}: ${p}`);
}

const directory = fileURLToPath(new URL("references/", import.meta.url));

/** Every reference in `references/`, by id; throws with every problem when one is invalid. */
export async function readReferences(): Promise<Reference[]> {
  const names = (await readdir(directory)).filter((n) => n.endsWith(".json")).sort();
  const problems: string[] = [];
  const references: Reference[] = [];
  for (const name of names) {
    const value: unknown = JSON.parse(await readFile(join(directory, name), "utf8"));
    problems.push(...validateReference(value, name.slice(0, -".json".length)));
    references.push(value as Reference);
  }
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return references;
}
