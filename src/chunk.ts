import type { Heading, Nodes, Root } from "mdast";
import type { Anchor, CanonicalDocument } from "./document.ts";
import { ConvertError } from "./errors.ts";
import { type PlainText, parseMarkdown, plainTextOf, textOf } from "./plain.ts";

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

/** What `size` measures: a chunk without its place in the source. */
export interface ChunkPiece {
  /** The attachment it is in, as indexes into `children`; empty for the document itself. */
  path: number[];
  /** Its Markdown: `markdown.slice(start, end)`. */
  text: string;
  /** Its plain text, without the marks and escapes of Markdown. */
  plain: string;
  /** Titles of the headings its text stands under, outermost first. */
  headings: string[];
  /** The header row, as Markdown, of a table this chunk continues. */
  header?: string;
}

export interface ChunkOptions {
  /** Most characters (UTF-16 code units) of Markdown in one chunk. Default 2000. For another unit, give `size` and `max`. */
  maxChars?: number;
  /** The size of a piece in a unit of your own, such as a model's tokens, with whatever you add to its text counted in. */
  size?: (piece: ChunkPiece) => number;
  /** Largest `size` of a chunk; needed with `size`. */
  max?: number;
  /** Most that a chunk may repeat of the one before it when both are of one long paragraph, in the same unit. Default 0. */
  overlap?: number;
}

/** A piece of a document with the places it came from. */
export interface Chunk extends ChunkPiece {
  /** Offset into that document's `markdown`, inclusive. */
  start: number;
  /** Offset into that document's `markdown`, exclusive. */
  end: number;
  /** The kinds of block in it. */
  kinds: BlockKind[];
  /** Where it is in the source; a sheet's range is narrowed to the chunk's rows when they are known. */
  anchors: Anchor[];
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

function blocksOf(tree: Root): Block[] {
  return tree.children.map((node) => ({
    kind: kinds[node.type] ?? "other",
    start: node.position?.start.offset ?? 0,
    end: node.position?.end.offset ?? 0,
    ...(node.type === "heading"
      ? {
          heading: {
            level: (node as Heading).depth,
            title: textOf(node).replace(/\s+/g, " ").trim(),
          },
        }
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
  return outlineOf(document, blocksOf(parseMarkdown(document.markdown)));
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
  if (!range) return undefined;
  const [segment, ...more] = document.segments.filter((s) => s.anchors.includes(anchor.id));
  if (!segment || more.length > 0) return undefined;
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

interface Range {
  start: number;
  end: number;
}

/** Index of the first of `ranges`, which are in order and apart, that ends after `at`. */
function firstAfter(ranges: readonly Range[], at: number): number {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((ranges[middle] as Range).end <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Those of `ranges` that share a character with `start` to `end`. */
function within<T extends Range>(ranges: readonly T[], start: number, end: number): T[] {
  const first = firstAfter(ranges, start);
  let last = first;
  while (last < ranges.length && (ranges[last] as T).start < end) last++;
  return ranges.slice(first, last);
}

function narrow(anchor: Anchor, table: SheetTable | undefined, start: number, end: number): Anchor {
  if (!table) return anchor;
  const count = within(table.rows, start, end).length;
  if (count === 0) return anchor;
  const from = table.first + firstAfter(table.rows, start);
  const range = `${table.left}${from}:${table.right}${from + count - 1}`;
  return { ...anchor, range } as Anchor;
}

/** The page, slide or sheet the anchors are on; undefined for the other kinds. */
function placeOf(anchors: Anchor[]): string | undefined {
  const a = anchors.find((x) => (x.page ?? x.slide ?? x.sheet) !== undefined);
  return a && String(a.page ?? a.slide ?? a.sheet);
}

/** A run of the Markdown with one set of anchors, cut at headings too. */
interface Unit extends Range {
  place: string | undefined;
}

function unitsOf(document: CanonicalDocument, headings: OutlineEntry[]): Unit[] {
  const byId = new Map(document.anchors.map((a) => [a.id, a]));
  const units: Unit[] = [];
  let next = 0;
  const add = (from: number, end: number, ids: string[]) => {
    const place = placeOf(ids.flatMap((id) => byId.get(id) ?? []));
    let start = from;
    while (start < end) {
      while (next < headings.length && (headings[next] as OutlineEntry).start <= start) next++;
      const to = Math.min(end, headings[next]?.start ?? end);
      units.push({ start, end: to, place });
      start = to;
    }
  };
  let at = 0;
  for (const s of document.segments) {
    add(at, s.start, []);
    add(Math.max(at, s.start), s.end, s.anchors);
    at = Math.max(at, s.end);
  }
  add(at, document.markdown.length, []);
  return units;
}

interface Limits {
  size: (piece: ChunkPiece) => number;
  max: number;
  overlap: number;
}

const invalid = (option: string, message: string) =>
  new ConvertError("invalid_input", message, { option });

function limitsOf({ maxChars, size, max, overlap = 0 }: ChunkOptions): Limits {
  if (maxChars !== undefined && (size !== undefined || max !== undefined)) {
    throw invalid("maxChars", "Give maxChars, or size with max, not both");
  }
  if (maxChars !== undefined && (!Number.isInteger(maxChars) || maxChars < 1)) {
    throw invalid("maxChars", "maxChars must be a positive integer");
  }
  if ((size === undefined) !== (max === undefined)) {
    throw invalid(size ? "max" : "size", "size and max go together");
  }
  if (max !== undefined && !(max > 0)) throw invalid("max", "max must be above 0");
  if (!(overlap >= 0)) throw invalid("overlap", "overlap must be 0 or more");
  if (size && max !== undefined) return { size, max, overlap };
  return { size: (piece) => piece.text.length, max: maxChars ?? 2000, overlap };
}

/**
 * Splits a document, and the documents attached to it, into chunks for search that keep their sources.
 * A chunk never crosses a page, slide, sheet or section, and is never larger than the limit. A heading with
 * no text of its own goes with the section after it.
 */
export function chunk(document: CanonicalDocument, options: ChunkOptions = {}): Chunk[] {
  return chunksOf(document, limitsOf(options), []);
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

function chunksOf(document: CanonicalDocument, limits: Limits, path: number[]): Chunk[] {
  const { markdown, segments } = document;
  const tree = parseMarkdown(markdown);
  const chunks = new Chunker(document, tree, limits, path).run();
  const byId = new Map(document.anchors.map((a) => [a.id, a]));
  const sheets = new Map(document.anchors.map((a) => [a.id, sheetTable(document, a)]));
  const blocks = blocksOf(tree);
  return [
    ...chunks.map(({ start, end, ...piece }) => ({
      ...piece,
      start,
      end,
      kinds: [...new Set(within(blocks, start, end).map((b) => b.kind))],
      anchors: [...new Set(within(segments, start, end).flatMap((s) => s.anchors))].flatMap(
        (id) => {
          const anchor = byId.get(id);
          return anchor ? [narrow(anchor, sheets.get(id), start, end)] : [];
        },
      ),
    })),
    ...(document.children ?? []).flatMap((child, i) => chunksOf(child, limits, [...path, i])),
  ];
}

/** Cuts one document into pieces. */
class Chunker {
  readonly #markdown: string;
  readonly #plain: PlainText;
  readonly #blocks: Block[];
  readonly #headings: OutlineEntry[];
  readonly #units: Unit[];
  readonly #limits: Limits;
  readonly #path: number[];
  /** First rows of the tables, by where the table starts. */
  readonly #headers = new Map<number, SheetTable["rows"][number] | undefined>();
  /** Characters of Markdown to one of `size`, as last measured, for the next guess. */
  #ratio: number;

  constructor(document: CanonicalDocument, tree: Root, limits: Limits, path: number[]) {
    this.#markdown = document.markdown;
    this.#plain = plainTextOf(tree, document.markdown);
    this.#blocks = blocksOf(tree);
    this.#headings = outlineOf(document, this.#blocks);
    this.#units = unitsOf(document, this.#headings);
    this.#limits = limits;
    this.#path = path;
    this.#ratio = 1;
  }

  run(): (ChunkPiece & Range)[] {
    const out: (ChunkPiece & Range)[] = [];
    let start = 0;
    while (start < this.#markdown.length) {
      const last = out.at(-1);
      let from = start;
      let end: number;
      if (last && last.end === start && this.#limits.overlap > 0) {
        [from, end] = this.#overlapping(last.start, start);
      } else end = this.#endOf(start);
      if (this.#markdown.slice(start, end).trim() !== "") {
        out.push({ ...this.#piece(from, end), start: from, end });
      }
      start = end;
    }
    return out;
  }

  #piece(start: number, end: number): ChunkPiece {
    const text = this.#markdown.slice(start, end);
    const first = start + (text.length - text.trimStart().length);
    const header = this.#headerAt(first);
    return {
      path: this.#path,
      text,
      plain: this.#plain(start, end),
      headings: this.#headings[this.#headingsTo(this.#titled(first, end)) - 1]?.path ?? [],
      ...(header && header.end <= start ? { header: header.line } : {}),
    };
  }

  /** Start of the last heading of the run of headings at `start`, before `end`; `start` when there is none. */
  #titled(start: number, end: number): number {
    let at = start;
    for (let i = firstAfter(this.#blocks, start); i < this.#blocks.length; i++) {
      const block = this.#blocks[i] as Block;
      if (block.kind !== "heading" || block.start >= end) break;
      at = Math.max(at, block.start);
    }
    return at;
  }

  /** Where the first text from `start` on begins, after the headings there, and where its section ends. */
  #sectionAt(start: number): { body: number; end: number } {
    let i = firstAfter(this.#blocks, start);
    while (this.#blocks[i]?.kind === "heading") i++;
    const body = Math.max(start, this.#blocks[i]?.start ?? this.#markdown.length);
    const next = this.#headings[this.#headingsTo(body)];
    return { body, end: next?.start ?? this.#markdown.length };
  }

  /** How many headings start at or before `at`. */
  #headingsTo(at: number): number {
    let low = 0;
    let high = this.#headings.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.#headings[middle] as OutlineEntry).start <= at) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** The first row of the table that `at` is inside of. */
  #headerAt(at: number): SheetTable["rows"][number] | undefined {
    const block = this.#blockAt(at);
    if (block?.kind !== "table" || block.start >= at) return undefined;
    if (!this.#headers.has(block.start)) {
      this.#headers.set(block.start, rowsIn(this.#markdown, block.start, block.end)[0]);
    }
    return this.#headers.get(block.start);
  }

  #blockAt(at: number): Block | undefined {
    const block = this.#blocks[firstAfter(this.#blocks, at)];
    return block && block.start <= at ? block : undefined;
  }

  #size(start: number, end: number): number {
    const size = this.#limits.size(this.#piece(start, end));
    if (typeof size !== "number" || Number.isNaN(size)) {
      throw invalid("size", "size must return a number");
    }
    if (size > 0) this.#ratio = (end - start) / size;
    return size;
  }

  /** `at`, or a place beside it that is not between the halves of a surrogate pair. */
  #whole(at: number, after: number): number {
    if (!/[\uD800-\uDBFF]/.test(this.#markdown[at - 1] ?? "")) return at;
    return at - 1 > after ? at - 1 : Math.min(at + 1, this.#markdown.length);
  }

  /** About how far a piece from `start` can go and still fit: at most `limit`, and never too far. */
  #reach(start: number, limit: number): number {
    const { max } = this.#limits;
    let fits = start;
    let fitsSize = 0;
    let over: number | undefined;
    let overSize = 0;
    let guess = start + Math.max(1, Math.floor(max * this.#ratio));
    for (;;) {
      const end = this.#whole(Math.min(Math.max(guess, fits + 1), limit), fits);
      if (over !== undefined && end >= over) break;
      const size = this.#size(start, end);
      if (size <= max) {
        fits = end;
        fitsSize = size;
        if (end >= limit || size >= max * 0.98) break;
      } else {
        over = end;
        overSize = size;
      }
      if (over === undefined) {
        // Grow by what was measured, in steps, so that a small limit never costs the size of a long text.
        const grown = (end - start) * Math.min(4, max / Math.max(size, max / 4));
        guess = start + Math.ceil(grown);
      } else if (fits === start) {
        guess = start + Math.floor((over - start) * Math.min(0.9, max / overSize));
      } else {
        // Close enough: a cut at a word or a sentence gives up more than this.
        if (over - fits <= Math.max(1, (fits - start) * 0.02)) break;
        const part = (max - fitsSize) / (overSize - fitsSize);
        guess = fits + Math.floor((over - fits) * Math.min(0.9, Math.max(0.1, part)));
      }
    }
    if (fits === start) {
      throw invalid(
        "max",
        "Not even one character fits in the limit, with the headings and table header it stands under",
      );
    }
    return fits;
  }

  /** Where the piece that starts at `start` ends. */
  #endOf(start: number): number {
    const { max } = this.#limits;
    const first = firstAfter(this.#units, start);
    // The end of the page, slide or sheet.
    let last = first;
    let place = this.#units[first]?.place;
    while (last + 1 < this.#units.length) {
      const next = this.#units[last + 1]?.place;
      if (place !== undefined && next !== undefined && next !== place) break;
      place ??= next;
      last++;
    }
    const section = this.#sectionAt(start);
    const limit = Math.min(this.#units[last]?.end ?? this.#markdown.length, section.end);
    const far = this.#reach(start, limit);
    if (far === limit) return limit;

    // Headings alone fill the reach: the cut falls among them, so no text is left to keep apart.
    const body = section.body > far ? start : section.body;
    const unit = this.#units[firstAfter(this.#units, far) - 1];
    let end = unit && unit.end > body ? unit.end : this.#cut(start, body, far);
    // A shorter piece is hardly ever larger, but `size` is the caller's.
    while (end > start && end < far && this.#size(start, end) > max) {
      end = this.#cut(start, body, end - 1);
    }
    return end > start ? end : far;
  }

  /**
   * The best place to cut in a run that is too long, after `start` and at most at `far`. The text begins at `body`:
   * a cut before it would leave headings alone.
   */
  #cut(start: number, body: number, far: number): number {
    if (far <= start + 1) return far;
    const text = this.#markdown.slice(start, far);
    const next = firstAfter(this.#blocks, far);
    const block =
      (this.#blocks[next]?.start ?? far + 1) <= far ? this.#blocks[next] : this.#blocks[next - 1];
    if (block && block.start > body && block.start - start >= (far - start) / 2) return block.start;
    const inside = this.#blockAt(far - 1);
    const line = text.lastIndexOf("\n") + 1;
    // A row, an item and a line of code stay whole.
    if (start + line > body && inside && /^(?:table|list|code)$/.test(inside.kind))
      return start + line;
    const ahead = this.#markdown.slice(start, far + 40);
    let sentence = 0;
    for (const { index } of sentences.segment(ahead)) if (index <= far - start) sentence = index;
    if (start + sentence > body) return start + sentence;
    const space = text.lastIndexOf(" ") + 1;
    return start + space > body ? start + space : far;
  }

  /** The next piece after a cut at `at`, with as many words from before the cut as `overlap` allows. */
  #overlapping(previous: number, at: number): [start: number, end: number] {
    const none = (): [number, number] => [at, this.#endOf(at)];
    const block = this.#blockAt(at);
    if (block?.kind !== "paragraph" || block.start >= at) return none();
    const lowest = Math.max(previous + 1, block.start);
    let words = Math.floor(this.#limits.overlap * this.#ratio);
    while (words > 0) {
      const from = Math.max(lowest, at - words);
      const word = this.#markdown.slice(from - 1, at).search(/\s\S/);
      if (word < 0) break;
      const start = from + word;
      if (start >= at) break;
      const end = this.#endOf(start);
      if (end > at) {
        const repeated = this.#size(start, end) - this.#size(at, end);
        if (repeated <= this.#limits.overlap) return [start, end];
      }
      words = Math.floor((at - start) * 0.7);
    }
    return none();
  }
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
