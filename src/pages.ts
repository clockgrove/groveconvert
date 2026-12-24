import type { Anchor } from "./document.ts";
import type { ConverterResult } from "./converter.ts";
import { ConvertError } from "./errors.ts";
import type { Limits } from "./limits.ts";

/** Inclusive ranges of 1-based page numbers, in order; the last may be open-ended (`Infinity`). */
export type PageRanges = readonly (readonly [from: number, to: number])[];

function invalid(message: string, details: Record<string, unknown> = {}): ConvertError {
  return new ConvertError("invalid_input", message, { option: "pages", ...details });
}

/** Reads a selection such as `"1-3,7,12-"`. */
export function parsePages(text: unknown): PageRanges {
  const ranges: [number, number][] = [];
  for (const part of typeof text === "string" ? text.split(",") : [""]) {
    const m = /^(\d{1,9}) ?(?:(-) ?(\d{1,9})?)?$/.exec(part.trim());
    const from = Number(m?.[1]);
    const to = m?.[2] ? (m[3] === undefined ? Number.POSITIVE_INFINITY : Number(m[3])) : from;
    if (!m || from < 1 || to < from) {
      throw invalid(
        `pages must be a list such as "1-3,7,12-", counted from 1; got ${JSON.stringify(text)}`,
      );
    }
    ranges.push([from, to]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return ranges;
}

export const inPages = (ranges: PageRanges, page: number): boolean =>
  ranges.some(([from, to]) => page >= from && page <= to);

/** How many of `total` pages are selected. */
export function countSelected(ranges: PageRanges, total: number): number {
  let count = 0;
  let after = 0;
  for (const [from, to] of ranges) {
    const start = Math.max(from, after + 1);
    const end = Math.min(to, total);
    if (end >= start) count += end - start + 1;
    after = Math.max(after, end);
  }
  return count;
}

/** The selection without what lies past `total`, as `"1-3,7"`. */
export const formatPages = (ranges: PageRanges, total = Number.POSITIVE_INFINITY): string =>
  ranges
    .filter(([from]) => from <= total)
    .map(([from, to]) => {
      const end = Math.min(to, total);
      return end === from ? `${from}` : `${from}-${end === Number.POSITIVE_INFINITY ? "" : end}`;
    })
    .join(",");

/**
 * Keeps only the blocks, anchors, assets and warnings of the selected pages, slides or sheets.
 * Sheets count in workbook order.
 */
export function selectPages(
  result: ConverterResult,
  ranges: PageRanges,
  forecast: { pages: number; pagesExact: boolean },
): void {
  const listed = result.metadata?.properties?.sheets;
  const sheets = Array.isArray(listed) ? listed : [];
  for (const a of result.anchors) {
    if (a.sheet !== undefined && !sheets.includes(a.sheet)) sheets.push(a.sheet);
  }
  const numberOf = (a: Anchor): number | undefined =>
    a.page ?? a.slide ?? (a.sheet === undefined ? undefined : sheets.indexOf(a.sheet) + 1);
  const numbers = result.anchors.map(numberOf).filter((n) => n !== undefined);
  const none = (total: number) =>
    invalid(`the file has ${total} page(s), and none of them is selected`, { pages: total });
  if (forecast.pagesExact && countSelected(ranges, forecast.pages) === 0) {
    throw none(forecast.pages);
  }
  if (numbers.length === 0) {
    throw invalid("this file has no pages, slides or sheets to select");
  }
  const total = Math.max(result.metadata?.pageCount ?? 0, sheets.length, ...numbers);
  if (countSelected(ranges, total) === 0) throw none(total);
  const kept = new Set(
    result.anchors.filter((a) => inPages(ranges, numberOf(a) ?? 0)).map((a) => a.id),
  );
  result.tree.children = result.tree.children.filter((node) =>
    node.data?.anchors?.some((id) => kept.has(id)),
  );
  // A block can also name a place with no number, such as its section.
  for (const node of result.tree.children) for (const id of node.data?.anchors ?? []) kept.add(id);
  result.anchors = result.anchors.filter((a) => kept.has(a.id));
  result.assets = result.assets.filter((a) => a.anchor === undefined || kept.has(a.anchor));
  result.warnings = result.warnings.filter((w) => w.anchor === undefined || kept.has(w.anchor));
  result.warnings.push({
    code: "pages_selected",
    message: `Converted only ${formatPages(ranges, total)} of ${total} pages, slides or sheets, as asked.`,
  });
}

/** The selection as LiteParse takes it, with no open end. */
export const targetPages = (ranges: PageRanges, limits: Limits): string =>
  formatPages(
    ranges.map(([from, to]) => [
      from,
      to === Number.POSITIVE_INFINITY ? Math.max(from, limits.maxPages) : to,
    ]),
  );
