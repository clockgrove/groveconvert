import type { Nodes, Root, Text } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import { defaultHandlers, type Options, toMarkdown } from "mdast-util-to-markdown";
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

/** Gap allowed between blocks: blank lines and the comment that separates adjacent lists. */
const gap = /^\s*(?:<!---->\s*)?/;

/**
 * The markdown of `tree`, with the start and end (exclusive, without trailing newline) of each top-level
 * block. The blocks are noted as they are written, because one written by itself can differ: the second of
 * two adjacent lists has another bullet.
 */
function render(tree: Root): { markdown: string; spans: Array<[number, number]> } {
  const blocks: string[] = [];
  const markdown = toMarkdown(tree, {
    ...toMarkdownOptions,
    handlers: {
      root(node, parent, state, info) {
        const handle = state.handle;
        const noted: typeof handle = (child, owner, ...rest) => {
          const text = handle(child, owner, ...rest);
          if (owner === tree) blocks.push(text.trimEnd());
          return text;
        };
        // The library also reads the handlers by node type off this function.
        state.handle = Object.assign(noted, handle);
        return defaultHandlers.root(node, parent, state, info);
      },
    },
  });
  const spans: Array<[number, number]> = [];
  let cursor = 0;
  for (const block of blocks) {
    const next = cursor + (gap.exec(markdown.slice(cursor, cursor + 32))?.[0].length ?? 0);
    const start = markdown.startsWith(block, next) ? next : markdown.indexOf(block, cursor);
    cursor = start + block.length;
    spans.push([start, cursor]);
  }
  return { markdown, spans };
}

/** Writes `tree` as markdown and maps each run of anchored top-level blocks to its range. */
export function serialize(tree: Root): { markdown: string; segments: Segment[] } {
  const { markdown, spans } = render(tree);
  const segments: Segment[] = [];
  tree.children.forEach((child, i) => {
    const anchors: string[] = [];
    collect(child, anchors);
    const [start, end] = spans[i] as [number, number];
    if (anchors.length === 0 || start === end) return;
    const last = segments.at(-1);
    const source = child.data?.generated ? "generated" : undefined;
    if (
      last &&
      last.source === source &&
      last.anchors.length === anchors.length &&
      last.anchors.every((a, k) => a === anchors[k])
    ) {
      last.end = end;
    } else {
      segments.push({ start, end, anchors, ...(source ? { source } : {}) });
    }
  });
  return { markdown, segments };
}

const blank = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n";

/** `value` without the blanks at its start, its end or both. */
function trimmed(value: string, start: boolean, end: boolean): string {
  let from = 0;
  let to = value.length;
  while (start && from < to && blank(value[from])) from++;
  while (end && to > from && blank(value[to - 1])) to--;
  return value.slice(from, to);
}

/** Texts in reading order, with `undefined` for content such as an image or code. */
function textsOf(node: Nodes, into: Array<Text | undefined> = []): Array<Text | undefined> {
  if (node.type === "text") into.push(node);
  else if ("children" in node) for (const child of node.children) textsOf(child, into);
  else into.push(undefined);
  return into;
}

/** Drops texts left empty, and the emphasis that held nothing else, which would be written as `****`. */
function dropEmpty(node: Nodes): void {
  if (!("children" in node)) return;
  const kept = (node.children as Nodes[]).filter((child) => {
    dropEmpty(child);
    if (child.type === "text") return child.value !== "";
    return !(/^(?:strong|emphasis|delete)$/.test(child.type) && textsOf(child).length === 0);
  });
  (node as { children: Nodes[] }).children = kept;
}

/**
 * Drops the blanks that begin or end a line of text. They show nothing, and Markdown could keep them only
 * as the code `&#x20;`.
 */
function trimLines(node: Nodes): void {
  if (!("children" in node)) return;
  if (node.type !== "paragraph" && node.type !== "heading" && node.type !== "tableCell") {
    for (const child of node.children) trimLines(child);
    return;
  }
  const texts = textsOf(node);
  for (const text of texts) {
    if (!text?.value.includes("\n")) continue;
    const lines = text.value.split("\n");
    text.value = lines.map((l, i) => trimmed(l, i > 0, i < lines.length - 1)).join("\n");
  }
  for (const [list, start] of [
    [texts, true],
    [[...texts].reverse(), false],
  ] as const) {
    for (const text of list) {
      if (!text) break;
      text.value = trimmed(text.value, start, !start);
      if (text.value !== "") break;
    }
  }
  if (texts.some((t) => t?.value === "")) dropEmpty(node);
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
  trimLines(result.tree);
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
