import type { Nodes, Root, RootContent } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import { type Options, toMarkdown } from "mdast-util-to-markdown";
import type { ConverterResult } from "./converter.ts";
import type { CanonicalDocument, Producer, Segment } from "./document.ts";
import { dropUnsafeUrls } from "./urls.ts";

/**
 * The fixed options every converter's markdown is written with. Table columns are not padded
 * to line up: one long cell would widen every row, so a small file could grow a thousandfold.
 */
export const toMarkdownOptions: Options = {
  bullet: "-",
  emphasis: "*",
  strong: "*",
  fence: "`",
  fences: true,
  rule: "-",
  listItemIndent: "one",
  setext: false,
  closeAtx: false,
  resourceLink: false,
  incrementListMarker: true,
  extensions: [gfmToMarkdown({ tablePipeAlign: false }), mathToMarkdown()],
};

function collect(node: Nodes, into: string[]): void {
  for (const id of node.data?.anchors ?? []) if (!into.includes(id)) into.push(id);
  if ("children" in node) for (const child of node.children) collect(child, into);
}

const render = (children: RootContent[]): string =>
  toMarkdown({ type: "root", children }, toMarkdownOptions);

/** Gap allowed between blocks: blank lines and the comment that separates adjacent lists. */
const gap = /^\s*(?:<!---->\s*)?/;

/** Start and end (exclusive, without trailing newline) of each top-level block in `markdown`. */
function locate(markdown: string, children: RootContent[]): Array<[number, number]> {
  const fast: Array<[number, number]> = [];
  let cursor = 0;
  let ok = true;
  for (const child of children) {
    const piece = render([child]).trimEnd();
    const at = markdown.indexOf(piece, cursor);
    if (at < 0 || !/^\s*(?:<!---->\s*)?$/.test(markdown.slice(cursor, at))) {
      ok = false;
      break;
    }
    fast.push([at, at + piece.length]);
    cursor = at + piece.length;
  }
  if (ok) return fast;

  const spans: Array<[number, number]> = [];
  let previous = 0;
  for (let i = 0; i < children.length; i++) {
    const end = render(children.slice(0, i + 1)).trimEnd().length;
    const start = previous + (gap.exec(markdown.slice(previous))?.[0].length ?? 0);
    spans.push([Math.min(start, end), end]);
    previous = end;
  }
  return spans;
}

/** Writes `tree` as markdown and maps each run of anchored top-level blocks to its range. */
export function serialize(tree: Root): { markdown: string; segments: Segment[] } {
  const markdown = toMarkdown(tree, toMarkdownOptions);
  const spans = locate(markdown, tree.children);
  const segments: Segment[] = [];
  tree.children.forEach((child, i) => {
    const anchors: string[] = [];
    collect(child, anchors);
    const [start, end] = spans[i] as [number, number];
    if (anchors.length === 0 || start === end) return;
    const last = segments.at(-1);
    if (
      last &&
      last.anchors.length === anchors.length &&
      last.anchors.every((a, k) => a === anchors[k])
    ) {
      last.end = end;
    } else {
      segments.push({ start, end, anchors });
    }
  });
  return { markdown, segments };
}

/** Whether an RFC 3339 date-time names a day that exists: `Date.parse` reads February 30 as March 1. */
function realDate(value: string): boolean {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)T/.exec(value) ?? [];
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  return date.getUTCMonth() + 1 === Number(m) && date.getUTCDate() === Number(d);
}

/** Metadata comes from the file, so what the format has no place for is left out here. */
function cleaned(metadata: ConverterResult["metadata"]): ConverterResult["metadata"] {
  const out = { ...metadata };
  if (out.created !== undefined && !realDate(out.created)) delete out.created;
  if (out.modified !== undefined && !realDate(out.modified)) delete out.modified;
  return out;
}

/** Serializes the result's tree and assembles the canonical document. */
export function toCanonical(
  result: ConverterResult,
  mediaType: string,
  producer: Producer,
): CanonicalDocument {
  const unsafe = dropUnsafeUrls(result.tree);
  const { markdown, segments } = serialize(result.tree);
  const doc: CanonicalDocument = {
    markdown,
    metadata: { mediaType, ...cleaned(result.metadata) },
    anchors: result.anchors,
    segments,
    assets: result.assets,
    warnings: [...result.warnings, ...unsafe],
    producer,
  };
  if (result.children && result.children.length > 0) doc.children = result.children;
  return doc;
}
