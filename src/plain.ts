import type { Heading, Nodes, Root, Table, TableCell } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "./math-syntax.ts";
import { decodeReferences } from "./captions.ts";

/**
 * GFM without its bare links, which are links to a reader only: their text is the same. Looking for one at each
 * letter splits the text so often that the time to read a long paragraph grows with the square of its length.
 */
function gfmWithoutBareLinks() {
  const syntax = gfm();
  for (const [code, constructs] of Object.entries(syntax.text ?? {})) {
    const kept = [constructs].flat().filter((c) => !/Autolink$/.test(c?.name ?? ""));
    (syntax.text as Record<string, typeof kept>)[code] = kept;
  }
  return { syntax, tree: gfmFromMarkdown().filter((extension) => !extension.transforms) };
}

const { syntax, tree } = gfmWithoutBareLinks();

/** Marks that open or close something, and the noncharacters that stand in for them. */
const marks = "*_~`$[]!>+-";
const MOST_MARKS = 4000;
const MOST_NESTED = 100;
const standIn = (mark: string): string => String.fromCharCode(0xfdd0 + marks.indexOf(mark));
const standsIn = /[\uFDD0-\uFDDA]/g;
const opensBlock = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
/** An escape, which is a character already, or a mark. */
const escapeOrMark = /\\[!-/:-@[-`{-~]|[*_~`$[\]!]/g;
/** What opens or closes a block of code or mathematics, after the quotes and lists it is in. */
const fence = /^(?:[\s>]|(?:[-*+]|\d{1,9}[.)])\s)*(?:`{3,}[^`]*|~{3,}.*|\${2,}[^$]*)$/;
const heading = /^ {0,3}#{1,6}(?:\s|$)/;
/** A line of one mark repeated: a rule, or the underline of a heading. It nests nothing. */
const rule = /^\s*([-*])(?:\s*\1)*\s*$/;
const nesting = new RegExp(`^(?:[ \\t]*[>*+-]){${MOST_NESTED},}`);

/**
 * The parser's time grows with the square of the marks in one paragraph or cell, and of the quotes and lists
 * around it. No text that means its marks has thousands of them there, so such a run is read as plain
 * characters: each mark becomes a character that means nothing, in the same place, and `shown` puts it back.
 * An escaped mark stays: without it, its backslash would be text.
 */
function calm(markdown: string): string {
  if ((markdown.match(/[*_~`$[\]!>+-]/g)?.length ?? 0) <= MOST_NESTED) return markdown;
  const out: string[] = [];
  let run: string[] = [];
  let count = 0;
  const flush = () => {
    if (count > MOST_MARKS) {
      for (const line of run) {
        out.push(
          fence.test(line)
            ? line
            : line.replace(escapeOrMark, (c) => (c.length > 1 ? c : standIn(c))),
        );
      }
    } else for (const line of run) out.push(line);
    run = [];
    count = 0;
  };
  let before = "";
  let table = false;
  let list = false;
  for (const full of markdown.split("\n")) {
    const nested = rule.test(full) ? undefined : nesting.exec(full)?.[0];
    const line = nested ? nested.replace(/[>*+-]/g, standIn) + full.slice(nested.length) : full;
    if (line.trim() === "") table = list = false;
    else if (/^\s*(?:\|\s*)?(?::?-+:?\s*\|\s*)+/.test(line) && before.includes("|")) table = true;
    // Each of these begins text of its own, so its marks are counted alone.
    const titled = heading.test(line);
    const opens = opensBlock.test(line) && (list || !/^\s*\d/.test(line));
    if (line.trim() === "" || table || opens || titled) flush();
    list ||= opensBlock.test(line);
    count += line.match(escapeOrMark)?.filter((c) => c.length === 1).length ?? 0;
    run.push(line);
    if (titled) flush();
    before = line;
  }
  flush();
  return out.join("\n");
}

/** Puts back the marks that `calm` took out. */
const shown = (text: string): string =>
  text.replace(standsIn, (c) => marks[c.charCodeAt(0) - 0xfdd0] as string);

/** Reads the Markdown this package writes: GFM with mathematics. */
export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(calm(markdown), {
    extensions: [syntax, math()],
    mdastExtensions: [tree, mathFromMarkdown()],
  });
}

const reference = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;

/** What a backslash can escape. */
const punctuation = /[!-/:-@[-`{-~]/;

/** Writes text piece by piece, with the place in the Markdown that each character came from. */
class Writer {
  text = "";
  /** Offset in the Markdown of each character of `text`; it never goes down. */
  readonly from: number[] = [];
  #between = "";
  readonly markdown: string;

  constructor(markdown: string) {
    this.markdown = markdown;
  }

  /** Asks for `separator` before the next text, unless a longer one is due or nothing is written yet. */
  separate(separator: string): void {
    if (this.text !== "" && separator.length > this.#between.length) this.#between = separator;
  }

  /** Where the text of a code block starts: under the line of its fence, when it has one. */
  afterFence(start: number, end: number): number {
    if (!/^[`~$]{2}/.test(this.markdown.slice(start, start + 2))) return start;
    const lineEnd = this.markdown.indexOf("\n", start);
    return lineEnd < 0 ? start : Math.min(lineEnd + 1, end);
  }

  #put(text: string, at: number): void {
    const place = Math.max(at, this.from.at(-1) ?? 0);
    for (let i = 0; i < text.length; i++) this.from.push(place);
    this.text += text;
  }

  /** Writes text whose characters came from the places in `from`. */
  append(text: string, from: readonly number[]): void {
    if (text === "") return;
    this.#put(this.#between, from[0] as number);
    this.#between = "";
    for (let i = 0; i < text.length; i++) this.#put(text[i] as string, from[i] as number);
  }

  /**
   * Writes what a node shows, which its Markdown holds with escapes, references and marks in between.
   * `flowing` text has a space for each run of spaces and line ends; `code` holds no references.
   */
  write(value: string, start: number, end: number, as?: "flowing" | "code"): void {
    const flowing = as === "flowing";
    let text = "";
    const from: number[] = [];
    let at = start;
    const last = Math.min(end, this.markdown.length);
    // A search that finds nothing is read again by the next, so only so many of them keep the time in
    // proportion to the text. Text from its own Markdown needs none.
    let spare = 2 * (last - start) + 1000;
    for (let i = 0; i < value.length; ) {
      const found = spare > 0 ? this.#find(value, i, at, last, as === "code") : undefined;
      if (!found) spare -= last - at + 1;
      const shown = value.slice(i, i + (found?.shown ?? 1));
      if (found) at = found.at;
      if (!flowing || !/\s/.test(shown)) {
        text += shown;
        for (let k = 0; k < shown.length; k++) from.push(at);
      } else if (!/\s/.test(value[i - 1] ?? "")) {
        text += " ";
        from.push(at);
      }
      if (found) at += found.written;
      i += shown.length;
    }
    this.append(text, from);
  }

  /** The next place from `at` on that shows what `value` has at `i`; undefined when there is none before `end`. */
  #find(value: string, i: number, at: number, end: number, code: boolean) {
    for (let place = at; place < end; place++) {
      const c = this.markdown[place];
      if (!code && c === "\\" && punctuation.test(this.markdown[place + 1] ?? "")) {
        if (this.markdown[place + 1] === value[i]) return { at: place, shown: 1, written: 2 };
        place++;
        continue;
      }
      if (!code && c === "&") {
        reference.lastIndex = place;
        const written = reference.exec(this.markdown)?.[0];
        const shown = written && decodeReferences(written);
        if (written && shown && value.startsWith(shown, i)) {
          return { at: place, shown: shown.length, written: written.length };
        }
      }
      if (c === value[i]) return { at: place, shown: 1, written: 1 };
    }
    return undefined;
  }
}

const span = (node: Nodes): [start: number, end: number] => [
  node.position?.start.offset ?? 0,
  node.position?.end.offset ?? 0,
];

/**
 * Writes what a reader sees of `node`: a blank line between blocks, and a line for each list item and table row.
 * An image is its alternative text.
 */
function show(node: Nodes, out: Writer): void {
  const [start, end] = span(node);
  const each = (children: Nodes[], separator: string) => {
    for (const child of children) {
      out.separate(separator);
      show(child, out);
    }
  };
  switch (node.type) {
    case "text":
      out.write(shown(node.value), start, end, "flowing");
      return;
    case "break":
      out.write("\n", end, end);
      return;
    case "image":
    case "imageReference":
      out.write(shown(node.alt ?? ""), start, end);
      return;
    case "html":
      if (/^<br\b/i.test(node.value)) out.write("\n", end, end);
      return;
    case "yaml":
    case "definition":
    case "footnoteReference":
      return;
    case "code":
    case "math":
      out.write(shown(node.value), out.afterFence(start, end), end, "code");
      return;
    case "table":
      showTable(node, out);
      return;
    case "list":
    case "listItem":
      each(node.children, "\n");
      return;
    case "root":
    case "blockquote":
    case "footnoteDefinition":
      each(node.children, "\n\n");
      return;
    default:
      if ("value" in node) out.write(shown(node.value), start, end, "code");
      else if ("children" in node) for (const child of node.children) show(child, out);
  }
}

/** The text of a cell, on one line, with the places it came from. */
function readCell(cell: TableCell, markdown: string): { text: string; from: number[] } {
  const inside = new Writer(markdown);
  for (const child of cell.children) show(child, inside);
  let text = "";
  const from: number[] = [];
  for (const run of inside.text.matchAll(/\S+/g)) {
    if (text !== "") {
      text += " ";
      from.push(inside.from[run.index - 1] as number);
    }
    text += run[0];
    for (let i = 0; i < run[0].length; i++) from.push(inside.from[run.index + i] as number);
  }
  return { text, from };
}

/** A longer cell in the first row is a sentence or a title, not the name of a column. */
const LONGEST_NAME = 80;

/** Whether a cell holds a number, an amount, a date or a time. */
const isNumber = (text: string): boolean =>
  /\d/.test(text) && /^[\d\s.,:/()%+\p{Sc}-]+$/u.test(text);
const isYear = (text: string): boolean => /^(?:19|20)\d\d$/.test(text);

/**
 * Whether the first row names the columns. A wrong name is worse than none, so it does not when it has text in
 * one cell only, as a title above wider rows has, or a number above numbers, as a row of data has. A year above
 * numbers that are not years is a name.
 */
function namesColumns(header: string[], rows: string[][]): boolean {
  const filled = header.filter((text) => text !== "").length;
  if (filled === 0) return false;
  if (filled === 1 && rows.some((row) => row.filter((text) => text !== "").length > 1))
    return false;
  return !header.some((name, i) => {
    if (!isNumber(name)) return false;
    const numbers = rows.map((row) => row[i] ?? "").filter(isNumber);
    return numbers.length > 0 && !(isYear(name) && !numbers.every(isYear));
  });
}

/**
 * Writes each row as `column: value; column: value`, because a value says little away from its header. An empty
 * cell is left out, and a cell under no name is its value alone. The header gets a line of its own only when one
 * of its cells would be lost: no row has a value there, or it is too long to repeat, or names nothing.
 */
function showTable(table: Table, out: Writer): void {
  const lines = table.children.map((row) =>
    row.children.map((cell) => ({ ...readCell(cell, out.markdown), start: span(cell)[0] })),
  );
  const [header = [], ...rows] = lines;
  const texts = lines.map((line) => line.map(({ text }) => text));
  const named = namesColumns(texts[0] ?? [], texts.slice(1));
  const names = header.map(({ text }) =>
    !named || text.length > LONGEST_NAME ? "" : text.replace(/\s*:$/, ""),
  );
  const used = new Set(
    rows.flatMap((row) => row.flatMap(({ text }, i) => (text === "" ? [] : [i]))),
  );
  const lost = header.some(({ text }, i) => text !== "" && !(names[i] && used.has(i)));
  const separator = names.some((name) => name !== "") ? "; " : "\t";

  const line = (cells: typeof header, named: boolean) => {
    out.separate("\n");
    let first = true;
    cells.forEach(({ text, from, start }, i) => {
      if (text === "") return;
      if (!first) out.append(separator, Array(separator.length).fill(start));
      first = false;
      if (named && names[i])
        out.append(`${names[i]}: `, Array((names[i]?.length ?? 0) + 2).fill(start));
      out.append(text, from);
    });
  };
  if (lost) line(header, false);
  for (const row of rows) line(row, true);
}

/** Without the space that ends a line, and blank lines at the ends. Indents stay: code has them. */
const tidy = (text: string): string =>
  text
    .replace(/(?<![ \t])[ \t]+(?=\n)/g, "")
    .replace(/^\n+/, "")
    .trimEnd();

/** The plain text of a range of the Markdown, or of all of it. */
export type PlainText = (start?: number, end?: number) => string;

/** Index of the first of `offsets`, which never go down, that is `at` or more. */
function firstFrom(offsets: number[], at: number): number {
  let low = 0;
  let high = offsets.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((offsets[middle] as number) < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Reads the plain text once, so that a range that cuts through code or bold text still reads right. */
export function plainTextOf(tree: Nodes, markdown: string): PlainText {
  const out = new Writer(markdown);
  show(tree, out);
  return (start = 0, end = Number.POSITIVE_INFINITY) =>
    tidy(out.text.slice(firstFrom(out.from, start), firstFrom(out.from, end)));
}

/** The plain text of a tree that was not read from Markdown. */
export const textOf = (node: Nodes): string => plainTextOf(node, "")();

/** The single-line name used for a heading in titles, sections and chunks. */
export const headingText = (node: Heading): string => textOf(node).replace(/\s+/g, " ").trim();

const row = /^\|.*\|[ \t]*(?:\n|$)/;
const divider = /^.*\n\|(?:\s*:?-+:?\s*\|)+\s*(?:\n|$)/;

/**
 * The plain text of Markdown from this package: a whole document, a segment or the header of a chunk. Escapes and
 * marks are gone, a link is its label, and a table's row is one line of `column: value` pairs. For a chunk, which
 * may start inside a block, read its `plain`.
 */
export function markdownToText(markdown: string): string {
  let source = markdown;
  if (row.test(source) && !divider.test(source)) {
    // Rows cut from a table are a table only under a header, so they get an empty one, wide enough for all.
    const width = (/^.*/.exec(source)?.[0].match(/\|/g)?.length ?? 2) - 1;
    source = `${"| ".repeat(width)}|\n${"|-".repeat(width)}|\n${source}`;
  }
  return plainTextOf(parseMarkdown(source), source)();
}
