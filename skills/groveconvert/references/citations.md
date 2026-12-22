# Citations and chunks

- [How anchors work](#how-anchors-work)
- [Chunk a document with its sources](#chunk-a-document-with-its-sources)
- [Find the source of one match](#find-the-source-of-one-match)
- [Rules that keep citations right](#rules-that-keep-citations-right)

## How anchors work

`doc.anchors` lists places in the source, each with an `id`. `doc.segments` lists ranges of `doc.markdown`, each naming the anchors it came from:

```json
{
  "anchors": [{ "id": "a1", "page": 4, "bbox": [72, 90.5, 540, 130] }],
  "segments": [{ "start": 0, "end": 182, "anchors": ["a1"] }]
}
```

`doc.markdown.slice(start, end)` is the segment's text.

## Chunk a document with its sources

Cut chunks from segments, not from a generic text splitter: a splitter throws the offsets away, and the citation with them. Copy this file as it is.

```js
// chunk.mjs
/**
 * Splits a document, and the documents attached to it, into chunks that keep their sources.
 * A chunk never crosses a page, slide or sheet, so its citation points at one place.
 * A chunk of a long sheet cites its own rows, and carries the table's header row in `header`.
 * `path` names the attachment a chunk came from: [] is the file itself, [0] its first child.
 */
export function chunk(doc, maxChars = 2000, path = []) {
  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  const tables = new Map(doc.anchors.map((a) => [a.id, tableOf(doc, a)]));
  const chunks = [];
  let open;
  const close = () => {
    if (open) {
      const { start, end, ids } = open;
      const text = doc.markdown.slice(start, end);
      const chunk = { path, start, end, text, anchors: [] };
      for (const id of ids) {
        const { anchor, header } = narrow(byId.get(id), tables.get(id), start, end);
        chunk.anchors.push(anchor);
        if (header) chunk.header = header;
      }
      if (text.trim()) chunks.push(chunk);
    }
    open = undefined;
  };
  for (const piece of pieces(doc, maxChars)) {
    const place = placeOf(piece.anchors.map((id) => byId.get(id)));
    const moved = open?.place !== undefined && place !== undefined && place !== open.place;
    if (open && (moved || piece.end - open.start > maxChars)) close();
    open ??= { start: piece.start, end: piece.end, ids: new Set(), place };
    open.end = piece.end;
    open.place ??= place;
    for (const id of piece.anchors) open.ids.add(id);
  }
  close();
  (doc.children ?? []).forEach((child, i) => {
    chunks.push(...chunk(child, maxChars, [...path, i]));
  });
  return chunks;
}

/**
 * Where each row of a sheet's table is in the Markdown; undefined when the rows do not match
 * the anchor's range one to one, since a row's cells cannot be known then.
 */
function tableOf(doc, anchor) {
  const range = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(anchor.range ?? "");
  const segments = doc.segments.filter((s) => s.anchors.includes(anchor.id));
  if (!range || segments.length !== 1) return undefined;
  const rows = [];
  let start = segments[0].start;
  for (const line of doc.markdown.slice(start, segments[0].end).split("\n")) {
    if (line.startsWith("|")) rows.push({ start, end: start + line.length, line });
    start += line.length + 1;
  }
  rows.splice(1, 1); // the | --- | line
  const [, left, first, right, last] = range;
  if (rows.length !== Number(last) - Number(first) + 1) return undefined;
  return { rows, left, right, first: Number(first) };
}

/** The anchor cut down to the rows inside [start, end), and the header if the range lacks it. */
function narrow(anchor, table, start, end) {
  const from = table?.rows.findIndex((r) => r.end > start && r.start < end) ?? -1;
  if (from < 0) return { anchor };
  const to = table.rows.findLastIndex((r) => r.end > start && r.start < end);
  const range = `${table.left}${table.first + from}:${table.right}${table.first + to}`;
  return { anchor: { ...anchor, range }, header: from > 0 ? table.rows[0].line : undefined };
}

/** The page, slide or sheet the anchors are on; undefined for the other kinds. */
function placeOf(anchors) {
  const a = anchors.find((x) => "page" in x || "slide" in x || "sheet" in x);
  return a && String(a.page ?? a.slide ?? a.sheet);
}

/** Every range of the Markdown in order, including text no segment covers, none over maxChars. */
function* pieces(doc, maxChars) {
  let at = 0;
  for (const s of [...doc.segments, { start: doc.markdown.length, end: doc.markdown.length, anchors: [] }]) {
    if (s.start > at) yield* split(doc.markdown, at, s.start, [], maxChars);
    yield* split(doc.markdown, Math.max(at, s.start), s.end, s.anchors, maxChars);
    at = Math.max(at, s.end);
  }
}

/** Cuts a long range at a line break, else a space, so a table row or word stays whole. */
function* split(markdown, start, end, anchors, maxChars) {
  while (end - start > maxChars) {
    const window = markdown.slice(start, start + maxChars);
    const cut = Math.max(window.lastIndexOf("\n"), 0) || Math.max(window.lastIndexOf(" "), 0);
    const next = start + (cut ? cut + 1 : maxChars);
    yield { start, end: next, anchors };
    start = next;
  }
  if (end > start) yield { start, end, anchors };
}

/** Where a chunk came from, for a person: "page 4", "Budget!A1:B3" or "00:01:05–00:02:10". */
export function cite(anchors) {
  const times = anchors.filter((a) => "startS" in a);
  if (times.length > 0) {
    const startS = Math.min(...times.map((a) => a.startS));
    return label({ startS, endS: Math.max(...times.map((a) => a.endS)) });
  }
  return [...new Set(anchors.map(label))].join(", ");
}

function label(anchor) {
  if ("page" in anchor) return `page ${anchor.page}`;
  if ("slide" in anchor) return `slide ${anchor.slide}`;
  if ("sheet" in anchor) return `${anchor.sheet}!${anchor.range}`;
  if ("startS" in anchor) return `${clock(anchor.startS)}–${clock(anchor.endS)}`;
  if ("section" in anchor) return anchor.section;
  return `#${anchor.fragment}`;
}

function clock(seconds) {
  const s = Math.floor(seconds);
  const two = (n) => String(n).padStart(2, "0");
  return `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}
```

Use it:

```js
// index-file.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { convert } from "@clockgrove/groveconvert";
import { chunk, cite } from "./chunk.mjs";

const file = process.argv[2] ?? "report.pdf";
const doc = await convert(await readFile(file), { name: path.basename(file) });
for (const c of chunk(doc)) {
  console.log(cite(c.anchors) || "no location", JSON.stringify(c.text.slice(0, 60)));
}
```

`maxChars` counts characters. For a token budget, pick it from the embedding model's limit: about four characters a token for English prose, fewer for tables, code and many other languages.

Store with each chunk: the file's own id, `path`, `start`, `end`, `text`, `anchors` and `doc.producer`. A chunk with no anchors, such as text before the first heading, still belongs in the index; cite the file alone.

When a long table is split, a later chunk has its column names in `header`. Put that line in front of the text you embed or show, or the rows lose their meaning, and keep `text` as it is so its offsets stay true. If the combined text has a hard limit, pass a smaller `maxChars` to leave room.

## Find the source of one match

When the whole Markdown is searched instead of chunks:

```js
// locate.mjs
/** The anchors of every segment that covers `offset` in doc.markdown. */
export function locate(doc, offset) {
  const byId = new Map(doc.anchors.map((a) => [a.id, a]));
  return doc.segments
    .filter((s) => s.start <= offset && offset < s.end)
    .flatMap((s) => s.anchors.map((id) => byId.get(id)));
}
```

## Rules that keep citations right

- **Search and slice the same string.** Offsets refer to `doc.markdown` as returned. Lower-case or normalise a copy for matching only if its length cannot change.
- **Offsets are UTF-16 code units**, as in JavaScript. In Python, Go or Rust, convert them before slicing, or emoji shift every later citation.
- **Anchor ids are local to one document.** `a1` in a child is not `a1` in its parent. Look ids up in the document that holds the segment.
- **A sheet has one anchor for its whole used range.** `chunk` narrows it to the rows in each chunk when the table's rows match the range one to one, and keeps the whole range when they do not. For CSV, blank lines are skipped, so in a file that has them the row numbers count only the rows with content.
- **`bbox` is `[x0, y0, x1, y1]` with a top-left origin**, in PDF points for local converters. Some hosted converters use other units; see `groveconvert-hosted`.
- **Never invent a location.** If a passage has no anchor, say so instead of naming a page.
