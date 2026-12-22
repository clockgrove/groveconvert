import type { Heading, Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { mathFromMarkdown } from "mdast-util-math";
import { gfm } from "micromark-extension-gfm";
import { math } from "micromark-extension-math";
import type { Anchor, CanonicalDocument } from "./document.ts";
import { ConvertError } from "./errors.ts";

/** What a top-level block of the Markdown is. */
export type BlockKind = "heading" | "paragraph" | "list" | "table" | "code" | "quote" | "other";

/** A heading and the range of its section. */
export interface OutlineEntry {
  /** 1 to 6. */
  level: number;
  title: string;
  /** Titles of the headings above it, outermost first, then its own. */
  path: string[];
  /** Offset of the heading in `markdown`. */
  start: number;
  /** Offset where the next heading of the same or a higher level starts, or the end of `markdown`. */
  end: number;
  /** Where the heading is in the source. */
  anchors: Anchor[];
}

export interface ChunkOptions {
  /** Most characters (UTF-16 code units) in one chunk. Default 2000. */
  maxChars?: number;
}

/** A piece of a document with the places it came from. */
export interface Chunk {
  /** The attachment it is in, as indexes into `children`; empty for the document itself. */
  path: number[];
  /** Offset into that document's `markdown`, inclusive. */
  start: number;
  /** Offset into that document's `markdown`, exclusive. */
  end: number;
  /** `markdown.slice(start, end)`. */
  text: string;
  /** Titles of the headings its first block stands under, outermost first. */
  headings: string[];
  /** The kinds of block in it. */
  kinds: BlockKind[];
  /** Where it is in the source; a sheet's range is narrowed to the chunk's rows when they are known. */
  anchors: Anchor[];
  /** The header row of a table this chunk continues. */
  header?: string;
}

interface Block {
  kind: BlockKind;
  start: number;
  end: number;
  heading?: { level: number; title: string };
}

const kinds: Partial<Record<Nodes["type"], BlockKind>> = {
  heading: "heading",
  paragraph: "paragraph",
  list: "list",
  table: "table",
  code: "code",
  blockquote: "quote",
};

function textOf(node: Nodes): string {
  if (node.type === "image") return node.alt ?? "";
  if (node.type === "html") return "";
  if ("value" in node) return node.value;
  return "children" in node ? node.children.map((c) => textOf(c)).join("") : "";
}

function blocksOf(markdown: string): Block[] {
  const tree = fromMarkdown(markdown, {
    extensions: [gfm(), math()],
    mdastExtensions: [gfmFromMarkdown(), mathFromMarkdown()],
  });
  return tree.children.map((node) => ({
    kind: kinds[node.type] ?? "other",
    start: node.position?.start.offset ?? 0,
    end: node.position?.end.offset ?? 0,
    ...(node.type === "heading"
      ? { heading: { level: (node as Heading).depth, title: textOf(node).trim() } }
      : {}),
  }));
}

function outlineOf(document: CanonicalDocument, blocks: Block[]): OutlineEntry[] {
  const byId = new Map(document.anchors.map((a) => [a.id, a]));
  const entries: OutlineEntry[] = [];
  const open: OutlineEntry[] = [];
  for (const { heading, start } of blocks) {
    if (!heading) continue;
    while (open.length > 0 && (open.at(-1) as OutlineEntry).level >= heading.level) {
      (open.pop() as OutlineEntry).end = start;
    }
    const entry: OutlineEntry = {
      ...heading,
      path: [...open.map((o) => o.title), heading.title],
      start,
      end: document.markdown.length,
      anchors: document.segments
        .filter((s) => s.start <= start && start < s.end)
        .flatMap((s) => s.anchors.flatMap((id) => byId.get(id) ?? [])),
    };
    entries.push(entry);
    open.push(entry);
  }
  return entries;
}

/** The headings of a document in order, each with the range of its section. */
export function outline(document: CanonicalDocument): OutlineEntry[] {
  return outlineOf(document, blocksOf(document.markdown));
}

interface SheetTable {
  rows: { start: number; end: number; line: string }[];
  left: string;
  right: string;
  first: number;
}

/**
 * Where each row of a sheet's table is in the Markdown; undefined when the rows do not match
 * the anchor's range one to one, since a row's cells cannot be known then.
 */
function sheetTable(document: CanonicalDocument, anchor: Anchor): SheetTable | undefined {
  const range = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(anchor.range ?? "");
  const [segment, ...more] = document.segments.filter((s) => s.anchors.includes(anchor.id));
  if (!range || !segment || more.length > 0) return undefined;
  const rows = rowsIn(document.markdown, segment.start, segment.end);
  const [, left = "", first, right = "", last] = range;
  if (rows.length !== Number(last) - Number(first) + 1) return undefined;
  return { rows, left, right, first: Number(first) };
}

/** The table rows in a range of Markdown, without the line that separates the header. */
function rowsIn(markdown: string, from: number, to: number): SheetTable["rows"] {
  const rows: SheetTable["rows"] = [];
  let start = from;
  for (const line of markdown.slice(from, to).split("\n")) {
    if (line.startsWith("|")) rows.push({ start, end: start + line.length, line });
    start += line.length + 1;
  }
  rows.splice(1, 1);
  return rows;
}

function narrow(anchor: Anchor, table: SheetTable | undefined, start: number, end: number): Anchor {
  const inside = (r: { start: number; end: number }) => r.end > start && r.start < end;
  const from = table?.rows.findIndex(inside) ?? -1;
  if (!table || from < 0) return anchor;
  const to = table.rows.findLastIndex(inside);
  const range = `${table.left}${table.first + from}:${table.right}${table.first + to}`;
  return { ...anchor, range } as Anchor;
}

/** The page, slide or sheet the anchors are on; undefined for the other kinds. */
function placeOf(anchors: Anchor[]): string | undefined {
  const a = anchors.find((x) => (x.page ?? x.slide ?? x.sheet) !== undefined);
  return a && String(a.page ?? a.slide ?? a.sheet);
}

interface Piece {
  start: number;
  end: number;
  anchors: string[];
}

/** Every range of the Markdown in order, cut at segments and headings, none over `maxChars`. */
function* pieces(document: CanonicalDocument, blocks: Block[], maxChars: number): Generator<Piece> {
  const { markdown, segments } = document;
  const heads = blocks.filter((b) => b.heading).map((b) => b.start);
  function* cut(start: number, end: number, anchors: string[]): Generator<Piece> {
    let from = start;
    for (const at of [...heads.filter((h) => h > start && h < end), end]) {
      yield* split(markdown, from, at, anchors, maxChars);
      from = at;
    }
  }
  let at = 0;
  for (const s of segments) {
    if (s.start > at) yield* cut(at, s.start, []);
    yield* cut(Math.max(at, s.start), s.end, s.anchors);
    at = Math.max(at, s.end);
  }
  yield* cut(at, markdown.length, []);
}

/** Cuts a long range at a line break, else a space, so a table row or word stays whole. */
function* split(
  markdown: string,
  from: number,
  end: number,
  anchors: string[],
  maxChars: number,
): Generator<Piece> {
  let start = from;
  while (end - start > maxChars) {
    const window = markdown.slice(start, start + maxChars);
    const cut = Math.max(window.lastIndexOf("\n"), 0) || Math.max(window.lastIndexOf(" "), 0);
    let next = start + (cut ? cut + 1 : maxChars);
    // Never between the halves of a surrogate pair.
    if (!cut && maxChars > 1 && /[\uD800-\uDBFF]/.test(markdown[next - 1] ?? "")) next--;
    yield { start, end: next, anchors };
    start = next;
  }
  if (end > start) yield { start, end, anchors };
}

/**
 * Splits a document, and the documents attached to it, into chunks for search that keep their sources.
 * A chunk never crosses a page, slide or sheet, starts at a heading when the one before it is at
 * least half full, and never passes `maxChars`.
 */
export function chunk(document: CanonicalDocument, options: ChunkOptions = {}): Chunk[] {
  const { maxChars = 2000 } = options;
  if (!Number.isInteger(maxChars) || maxChars < 1) {
    throw new ConvertError("invalid_input", "maxChars must be a positive integer", {
      option: "maxChars",
    });
  }
  return chunksOf(document, maxChars, []);
}

function chunksOf(document: CanonicalDocument, maxChars: number, path: number[]): Chunk[] {
  const { markdown } = document;
  const blocks = blocksOf(markdown);
  const headings = outlineOf(document, blocks);
  const isHeading = new Set(headings.map((h) => h.start));
  const tables = blocks
    .filter((b) => b.kind === "table")
    .map((b) => ({ ...b, rows: rowsIn(markdown, b.start, b.end) }));
  const byId = new Map(document.anchors.map((a) => [a.id, a]));
  const sheets = new Map(document.anchors.map((a) => [a.id, sheetTable(document, a)]));
  const chunks: Chunk[] = [];

  const add = (start: number, end: number, ids: Set<string>): void => {
    const text = markdown.slice(start, end);
    if (text.trim() === "") return;
    const first = start + (text.length - text.trimStart().length);
    const inside = blocks.filter((b) => b.end > start && b.start < end);
    // The last heading at or before the first block is the innermost one.
    const under = headings.findLast((h) => h.start <= first && first < h.end);
    const continued = tables.find((t) => t.start < first && first < t.end);
    const header = continued?.rows[0];
    chunks.push({
      path,
      start,
      end,
      text,
      headings: under?.path ?? [],
      kinds: [...new Set(inside.map((b) => b.kind))],
      anchors: [...ids].flatMap((id) => {
        const anchor = byId.get(id);
        return anchor ? [narrow(anchor, sheets.get(id), start, end)] : [];
      }),
      ...(header && header.end <= start ? { header: header.line } : {}),
    });
  };

  let open: { start: number; end: number; ids: Set<string>; place: string | undefined } | undefined;
  for (const piece of pieces(document, blocks, maxChars)) {
    const place = placeOf(piece.anchors.flatMap((id) => byId.get(id) ?? []));
    if (open) {
      const moved = open.place !== undefined && place !== undefined && place !== open.place;
      const section = isHeading.has(piece.start) && open.end - open.start >= maxChars / 2;
      if (moved || section || piece.end - open.start > maxChars) {
        add(open.start, open.end, open.ids);
        open = undefined;
      }
    }
    open ??= { start: piece.start, end: piece.end, ids: new Set(), place };
    open.end = piece.end;
    open.place ??= place;
    for (const id of piece.anchors) open.ids.add(id);
  }
  if (open) add(open.start, open.end, open.ids);
  (document.children ?? []).forEach((child, i) => {
    chunks.push(...chunksOf(child, maxChars, [...path, i]));
  });
  return chunks;
}

/** Where anchors point, for a person: `page 4`, `Budget!A1:B3`, `00:01:05–00:02:10`. Empty for no anchors. */
export function cite(anchors: readonly Anchor[]): string {
  const times = anchors.filter((a) => a.startS !== undefined);
  if (times.length > 0) {
    const from = Math.min(...times.map((a) => a.startS as number));
    const to = Math.max(...times.map((a) => a.endS as number));
    return `${clock(from)}–${clock(to)}`;
  }
  // An element id says little to a person where a section's name is known.
  const named = anchors.filter((a) => a.fragment === undefined);
  return [...new Set((named.length > 0 ? named : anchors).map(label))].join(", ");
}

function label(a: Anchor): string {
  if (a.page !== undefined) return `page ${a.page}`;
  if (a.slide !== undefined) return `slide ${a.slide}`;
  if (a.sheet !== undefined) return `${a.sheet}!${a.range}`;
  if (a.section !== undefined) return a.section;
  return `#${a.fragment}`;
}

function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
