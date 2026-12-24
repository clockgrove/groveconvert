import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "../src/math-syntax.ts";
import type { CanonicalDocument } from "../src/index.ts";
import type { Block, Case, Part, Place } from "./cases.ts";

/** Each score is from 0 to 1. `tables` is absent when the document has no table. */
export interface Scores {
  /** Share of the document's words that are in the output. */
  text: number;
  /** Share of the output's words that are in the document. */
  clean: number;
  /** Share of the document's words that the output has in the right order. */
  order: number;
  /** Share of the document's numbers that are in the output, exact to the digit and with their exponents. */
  numbers: number;
  /** F1 of the pairs of neighbouring cells, so a shifted column costs every pair it breaks. */
  tables?: number;
  /** Share of the blocks whose text is in segments anchored to the right place. */
  cites: number;
}

export const scoreNames = ["text", "clean", "order", "numbers", "tables", "cites"] as const;

export const parse = (markdown: string): Root =>
  fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });

export const phrasing = new Set([
  ..."break delete emphasis footnoteReference html image imageReference inlineCode".split(" "),
  ..."inlineMath link linkReference strong text".split(" "),
]);

const superscripts = "\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079\u207a\u207b";

/**
 * Text with every superscript written `^6`, whether it was `<sup>6</sup>`, a Unicode superscript or
 * TeX's `^{6}`. Without the mark 10 to the sixth power and the number 106 would be the same word.
 */
const marked = (text: string): string =>
  text
    .replace(/<sup(?:\s[^>]*)?>/gi, "^")
    .replace(new RegExp(`[${superscripts}]+`, "g"), (run) => `^${run}`)
    .replace(/\^\{([^{}]*)\}/g, "^$1");

/**
 * The text a reader sees in raw HTML, with superscripts marked. A tag cut short ends with the
 * node, so no part of any tag is left.
 */
export const htmlText = (html: string): string =>
  marked(html)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]*(?:>|$)/g, "");

/** The text a reader sees, with a line break around every block and cell. */
function visible(node: Nodes): string {
  if (node.type === "html") return htmlText(node.value);
  if ("value" in node) return node.value;
  if (node.type === "break") return " ";
  if (!("children" in node)) return "";
  const text = node.children.map(visible).join("");
  return phrasing.has(node.type) ? text : `\n${text}\n`;
}

/** Words without the punctuation around them, in one form of quote and dash. */
export function words(text: string): string[] {
  return marked(text)
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .split(/\s+/)
    .map((w) => w.replace(/^["'.,;:!?*\u2022-]+(?=\D|$)|["'.,;:!?*]+$/g, ""))
    .filter((w) => w !== "");
}

const count = (items: string[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return counts;
};

/** How many of `wanted` are in `found`, each used once. */
function matched(wanted: string[], found: string[]): number {
  const left = count(found);
  let n = 0;
  for (const item of wanted) {
    const have = left.get(item) ?? 0;
    if (have === 0) continue;
    left.set(item, have - 1);
    n++;
  }
  return n;
}

const share = (part: number, whole: number): number => (whole === 0 ? 1 : part / whole);

/** Length of the longest common subsequence. */
export function commonLength(a: string[], b: string[]): number {
  let previous = new Uint32Array(b.length + 1);
  for (const item of a) {
    const row = new Uint32Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) {
      row[j] =
        item === b[j - 1]
          ? (previous[j - 1] as number) + 1
          : Math.max(previous[j] as number, row[j - 1] as number);
    }
    previous = row;
  }
  return previous[b.length] as number;
}

/** Each pair of neighbouring cells, across and down, passing over blank cells. */
export function cellPairs(grid: string[][]): string[] {
  const pairs: string[] = [];
  const line = (cells: string[], direction: string) => {
    const filled = cells.map((c) => words(c).join(" ")).filter((c) => c !== "");
    filled.slice(1).forEach((c, i) => pairs.push(JSON.stringify([direction, filled[i], c])));
  };
  for (const row of grid) line(row, "across");
  const width = grid.reduce((n, r) => Math.max(n, r.length), 0);
  for (let c = 0; c < width; c++)
    line(
      grid.map((r) => r[c] ?? ""),
      "down",
    );
  return pairs;
}

function tablesIn(node: Nodes, into: string[][][] = []): string[][][] {
  if (node.type === "table") {
    into.push(node.children.map((row) => row.children.map((cell) => visible(cell))));
  } else if ("children" in node) {
    for (const child of node.children) tablesIn(child, into);
  }
  return into;
}

const untagged = (text: string): string => marked(text).replace(/<\/?(?:b|i|sup)>/g, "");

const textOf = (b: Block): string =>
  untagged(
    "h" in b
      ? b.text
      : "p" in b
        ? b.p
        : "list" in b
          ? b.list.join("\n")
          : b.table.flat().join("\n"),
  );

/** True when an anchor names the place of `block`: its page, slide or sheet, else its heading. */
function anchored(
  anchor: CanonicalDocument["anchors"][number],
  place: Place | undefined,
  part: Part,
  index: number,
  heading: string,
): boolean {
  if (place === "sheet") return "sheet" in anchor && anchor.sheet === part.name;
  if (place === "slide") return "slide" in anchor && anchor.slide === index + 1;
  if (place === "page") return "page" in anchor && anchor.page === index + 1;
  return "section" in anchor && ((anchor.section ?? "").split(" > ").at(-1) ?? "") === heading;
}

/** Scores a conversion against what the case says. */
export function score(doc: CanonicalDocument, c: Case, place: Place | undefined): Scores {
  const tree = parse(doc.markdown);
  const output = words(visible(tree));

  const body = c.parts.flatMap((p) => [
    ...(p.name === undefined ? [] : words(p.name)),
    ...p.blocks.flatMap((b) => words(textOf(b))),
  ]);
  const running = (c.running ?? []).flatMap(words);
  const everyPage = place === "page" ? c.parts.flatMap(() => running) : [];
  const wanted = [...body, ...everyPage];
  // Office formats may give the running lines once, on every page or not at all.
  const allowed = [...body, ...c.parts.flatMap(() => running)];
  const numbers = wanted.filter((w) => /\d/.test(w));

  const scores: Scores = {
    text: share(matched(wanted, output), wanted.length),
    clean: share(matched(output, allowed), output.length),
    order: share(commonLength(body, output), body.length),
    numbers: share(matched(numbers, output), numbers.length),
    cites: 0,
  };

  const tables = c.parts.flatMap((p) => p.blocks.flatMap((b) => ("table" in b ? [b.table] : [])));
  if (tables.length > 0) {
    const pairs = tables.flatMap(cellPairs);
    const found = tablesIn(tree).flatMap(cellPairs);
    scores.tables = share(2 * matched(pairs, found), pairs.length + found.length);
  }

  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  let blocks = 0;
  let cited = 0;
  let heading = "";
  c.parts.forEach((part, index) => {
    for (const b of part.blocks) {
      if ("h" in b) heading = untagged(b.text);
      const text = doc.segments
        .filter((s) =>
          s.anchors.some((id) => {
            const anchor = byId.get(id);
            return anchor !== undefined && anchored(anchor, place, part, index, heading);
          }),
        )
        .map((s) => visible(parse(doc.markdown.slice(s.start, s.end))))
        .join("\n");
      const sought = words(textOf(b));
      blocks++;
      if (share(matched(sought, words(text)), sought.length) >= 0.8) cited++;
    }
  });
  scores.cites = share(cited, blocks);
  for (const name of scoreNames) {
    const value = scores[name];
    if (value !== undefined) scores[name] = Math.round(value * 1000) / 1000;
  }
  return scores;
}
