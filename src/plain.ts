import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";

/** Reads the Markdown this package writes: GFM with mathematics. */
export function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
}

/**
 * What a reader sees of `node`, as a browser's `innerText` would give it: a blank line between blocks, a line
 * for each list item and table row, and a tab between cells. An image is its alternative text.
 */
export function textOf(node: Nodes): string {
  switch (node.type) {
    case "text":
      // A line that ends inside a paragraph is only a space. A no-break space stays.
      return node.value.replace(/[ \t\r\n]+/g, " ");
    case "break":
      return "\n";
    case "image":
    case "imageReference":
      return node.alt ?? "";
    case "html":
    case "yaml":
    case "definition":
    case "footnoteReference":
      return "";
    case "table":
      return lines(node.children, "\n");
    case "tableRow":
      return node.children
        .map((cell) => textOf(cell).replace(/\s+/g, " ").trim())
        .join("\t")
        .trimEnd();
    case "list":
      return lines(node.children, "\n");
    case "listItem":
      return lines(node.children, "\n");
    case "root":
    case "blockquote":
    case "footnoteDefinition":
      return lines(node.children, "\n\n");
    case "paragraph":
    case "heading":
      return inline(node.children);
    default:
      if ("value" in node) return node.value;
      return "children" in node ? inline(node.children) : "";
  }
}

const inline = (children: Nodes[]): string =>
  children
    .map(textOf)
    .join("")
    .replace(/ *\n */g, "\n");

/** The nodes that have text, each trimmed of blank space around it. */
const lines = (children: Nodes[], between: string): string =>
  children
    .map((c) => (c.type === "code" || c.type === "tableRow" ? textOf(c) : textOf(c).trim()))
    .filter((t) => t !== "")
    .join(between);

const row = /^\|.*\|[ \t]*(?:\n|$)/;
const divider = /^.*\n\|(?:\s*:?-+:?\s*\|)+\s*(?:\n|$)/;

/**
 * The plain text of Markdown from this package: a whole document, a segment's or a chunk's. Escapes and marks
 * are gone, a link is its label, and what a table's row holds is on one line with tabs between the cells.
 */
export function markdownToText(markdown: string): string {
  let source = markdown;
  if (row.test(source) && !divider.test(source)) {
    // Rows cut from a table are a table only under a header, so they get an empty one, wide enough for all.
    const width = (/^.*/.exec(source)?.[0].match(/\|/g)?.length ?? 2) - 1;
    source = `${"| ".repeat(width)}|\n${"|-".repeat(width)}|\n${source}`;
  }
  return textOf(parseMarkdown(source)).trim();
}
