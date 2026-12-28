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

For an ODP with an empty second slide, use `convert(bytes, { pages: "3" })` to read the third slide. Its text carries `{ slide: 3 }` even if the second slide has no text to cite. In PPTX and PPTM, section boundaries leave slide numbers unchanged.

## Chunk a document with its sources

Use `chunk` from the package, not a generic text splitter: a splitter throws the offsets away, and the citation with them.

```js
// index-file.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chunk, cite, convert } from "@clockgrove/groveconvert";

const file = process.argv[2] ?? "report.pdf";
const doc = await convert(await readFile(file), { name: path.basename(file) });
for (const c of chunk(doc)) {
  console.log(cite(c.anchors) || "no location", JSON.stringify(c.text.slice(0, 60)));
}
```

Each chunk is `{ path, start, end, text, plain, headings, kinds, anchors, header? }`:

- It never crosses a page, slide, sheet or section, so its headings are true of all its text.
- `path` says which attachment it is in: `[]` is the file itself, `[0]` its first child.
- `headings` are the titles above it. Put them in front of the text you embed, since "It rose 4%" means little alone. Under `# Guide` and a level-two image heading with alt text `Setup`, the body chunk has `headings: ["Guide", "Setup"]` and a `{ section: "Guide > Setup" }` anchor. If the next level-two heading is an image without alt text, its body has `headings: ["Guide"]` and a `{ section: "Guide" }` anchor.
- `kinds` names the blocks in it, such as `table`, for filters.
- `text` is Markdown, so `R&D` is written `R\&D`. `plain` is the same without marks and escapes, with each row of a table as `column: value` pairs: use it for search and snippets. The values stand alone when the first row is data or a title and so names no columns, and a line with the names alone comes first when a column has no values. A paragraph or cell with over 4,000 marks such as `*` keeps them, so that a hostile file cannot make `chunk` slow.
- For a sheet, `anchors` cite the chunk's own rows.

`chunk(doc, { maxChars: 1200 })` sets the size in characters; the default is 2000. For a token budget, pass the model's own counter instead of guessing from characters:

```js
// token-chunks.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chunk, convert } from "@clockgrove/groveconvert";

const file = process.argv[2] ?? "report.pdf";
const doc = await convert(await readFile(file), { name: path.basename(file) });
const countTokens = (text) => Math.ceil(Buffer.byteLength(text) / 3); // put your tokenizer here
const written = (c) => [...c.headings, c.plain].filter(Boolean).join("\n");
const size = (c) => countTokens(written(c));
for (const c of chunk(doc, { size, max: 256, overlap: 30 })) {
  console.log(size(c), JSON.stringify(written(c).slice(0, 60)));
}
```

`size` must be synchronous, and must count the text exactly as you will send it, headings included. `overlap` applies only inside a long paragraph.

Store with each chunk: the file's own id, `path`, `start`, `end`, `text`, `headings`, `anchors` and `doc.producer`. A chunk with no anchors, such as text before the first heading, still belongs in the index; cite the file alone.

When a long table is split, `plain` names the columns in every row, but the `text` of a later chunk does not: its column names are in `header`. If you embed or show `text`, put `header` in front of it, and keep `text` as it is so its offsets stay true. If the combined text has a hard limit, count all of it in `size`.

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
- **A sheet has one anchor for its whole used range.** `chunk` narrows it to the rows in each chunk when the table's rows match the range one to one, and keeps the whole range when they do not. A CSV with blank lines keeps the whole range, because its table leaves them out.
- **`bbox` is `[x0, y0, x1, y1]` with a top-left origin**, in PDF points for local converters. Some hosted converters use other units; see `groveconvert-hosted`.
- **Never invent a location.** If a passage has no anchor, say so instead of naming a page.
