import type { Anchor } from "./document.ts";
import type { ConverterResult } from "./converter.ts";
import { ConvertError } from "./errors.ts";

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
  const failures = new Set(
    result.warnings
      .filter((w) => w.code === "page_failed" || w.code === "page_not_rendered")
      .map((w) => w.anchor),
  );
  const failed = result.anchors
    .filter((a) => failures.has(a.id))
    .flatMap((a) => (a.page === undefined ? [] : [a.page]));
  const converted = failed.length ? withoutFailedPages(ranges, failed, total) : ranges;
  result.warnings.push({
    code: "pages_selected",
    message: converted.length
      ? `Converted only ${formatPages(converted, total)} of ${total} pages, slides or sheets, as asked.`
      : `None of the selected pages of ${total} could be converted.`,
  });
}

function withoutFailedPages(ranges: PageRanges, failed: number[], total: number): PageRanges {
  const kept: [number, number][] = [];
  failed.sort((a, b) => a - b);
  let index = 0;
  let next = 1;
  for (const [from, to] of ranges) {
    next = Math.max(from, next);
    const end = Math.min(to, total);
    while (index < failed.length && failed[index]! <= end) {
      const page = failed[index++]!;
      if (page > next) kept.push([next, page - 1]);
      next = Math.max(next, page + 1);
    }
    if (next <= end) kept.push([next, end]);
    next = Math.max(next, end + 1);
  }
  return kept;
}

function none(total: number): ConvertError {
  return invalid(`the file has ${total} page(s), and none of them is selected`, { pages: total });
}

/** LiteParse needs finite ranges and treats an empty target as the whole file. */
export function targetPages(ranges: PageRanges, total: number): string {
  const target = formatPages(ranges, total);
  if (!target) throw none(total);
  return target;
}
