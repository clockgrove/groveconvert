import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import { decodeReferences } from "./captions.ts";

/** Reads the Markdown this package writes: GFM with mathematics. */
export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
}

const reference = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/y;

/** Writes text piece by piece, with the place in the Markdown that each character came from. */
class Writer {
  text = "";
  /** Offset in the Markdown of each character of `text`; it never goes down. */
  readonly from: number[] = [];
  #between = "";
  readonly #markdown: string;

  constructor(markdown: string) {
    this.#markdown = markdown;
  }

  /** Asks for `separator` before the next text, unless a longer one is due or nothing is written yet. */
  separate(separator: string): void {
    if (this.text !== "" && separator.length > this.#between.length) this.#between = separator;
  }

  #put(text: string, at: number): void {
    const place = Math.max(at, this.from.at(-1) ?? 0);
    for (let i = 0; i < text.length; i++) this.from.push(place);
    this.text += text;
  }

  /** Writes what a node shows, which its Markdown holds with escapes, references and marks in between. */
  write(value: string, start: number, end: number): void {
    if (value === "") return;
    this.#put(this.#between, start);
    this.#between = "";
    let at = start;
    for (let i = 0; i < value.length; ) {
      let length = 1;
      let next = at + 1;
      while (at < end) {
        const c = this.#markdown[at];
        reference.lastIndex = at;
        const written = c === "&" ? reference.exec(this.#markdown)?.[0] : undefined;
        const shown = written && decodeReferences(written);
        if (written && shown && value.startsWith(shown, i)) {
          length = shown.length;
          next = at + written.length;
          break;
        }
        next = at + 1;
        if (c === value[i]) break;
        at++;
      }
      // A line that ends inside a paragraph is written as a space, by the caller.
      this.#put(value.slice(i, i + length), Math.min(at, end));
      i += length;
      at = Math.min(next, end);
    }
  }
}

const span = (node: Nodes): [start: number, end: number] => [
  node.position?.start.offset ?? 0,
  node.position?.end.offset ?? 0,
];

/**
 * Writes what a reader sees of `node`, as a browser's `innerText` would: a blank line between blocks, a line
 * for each list item and table row, and a tab between cells. An image is its alternative text.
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
      out.write(node.value.replace(/[ \t\r\n]+/g, " "), start, end);
      return;
    case "break":
      out.write("\n", end, end);
      return;
    case "image":
    case "imageReference":
      out.write(node.alt ?? "", start, end);
      return;
    case "html":
    case "yaml":
    case "definition":
    case "footnoteReference":
      return;
    case "code":
    case "math":
      // The code starts under the line of its fence.
      out.write(
        node.value,
        start + (node.position && node.position.end.line > node.position.start.line ? 3 : 0),
        end,
      );
      return;
    case "tableRow":
      node.children.forEach((cell, i) => {
        if (i > 0) out.write("\t", span(cell)[0], span(cell)[0]);
        for (const child of cell.children) show(child, out);
      });
      return;
    case "table":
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
      if ("value" in node) out.write(node.value, start, end);
      else if ("children" in node) for (const child of node.children) show(child, out);
  }
}

/** Without the space that ends a line, and blank lines at the ends. Indents stay: code has them. */
const tidy = (text: string): string =>
  text
    .replace(/[ \t]+(?=\n)/g, "")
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

const row = /^\|.*\|[ \t]*(?:\n|$)/;
const divider = /^.*\n\|(?:\s*:?-+:?\s*\|)+\s*(?:\n|$)/;

/**
 * The plain text of Markdown from this package: a whole document, a segment or the header of a chunk. Escapes and
 * marks are gone, a link is its label, and a table's row is one line with a tab between cells. For a chunk, which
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
