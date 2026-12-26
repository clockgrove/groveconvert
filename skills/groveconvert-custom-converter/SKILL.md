---
name: groveconvert-custom-converter
description: Writes a custom Converter for @clockgrove/groveconvert - a plain object that returns an mdast tree with anchors. Use when the user wants to change how GroveConvert renders a format, plug in their own parser, wrap a hosted or internal API (OCR, parsing or speech to text, such as Speechmatics or Rev.ai) as a converter or transcriber, use an external tool such as Pandoc or Docling, or debug a custom converter that is ignored, has empty segments, or fails with converter_missing or hosted_not_named.
license: MIT
compatibility: Node.js 26 or later, ESM
---

# Custom GroveConvert converters

A converter receives bytes and returns a Markdown **tree** (mdast), not a string. GroveConvert writes the Markdown, computes the segments and fills in `producer`, so the output has the same shape as every built-in's.

## Check that you need one

- A converter can only accept media types GroveConvert detects. It cannot add a new file type such as `.pages`; those fail with `unsupported_media` before any converter runs. For those, turn the file into a supported format first.
- To adjust the result of a built-in, changing the returned document is simpler, but text edits break `segments`. If the text must change, write a converter.
- For cloud OCR, vision and speech services, check those in `groveconvert-hosted` first.
- To wrap another service as a converter or transcriber, read [Wrap an API](references/wrap-an-api.md).

## Write it

This one keeps CSV as a code block instead of a table:

```js
// csv-verbatim.mjs
import { convert } from "@clockgrove/groveconvert";

export const csvVerbatim = {
  id: "csv-verbatim",
  revision: "1",
  accepts: ["text/csv"],
  leavesMachine: false,
  paid: false,
  deterministic: true,
  available: async () => true,
  estimate: async (input) => ({
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages: 1,
    pagesExact: false,
  }),
  async convert(input) {
    const value = new TextDecoder().decode(input.bytes).trimEnd();
    const anchor = { id: "a1", section: input.name ?? "data" };
    const block = { type: "code", lang: "csv", value, data: { anchors: [anchor.id] } };
    return {
      tree: { type: "root", children: [block] },
      anchors: [anchor],
      warnings: [],
      assets: [],
    };
  },
};

const doc = await convert(new TextEncoder().encode("item,price\napple,1.20\n"), {
  name: "prices.csv",
  converters: [csvVerbatim],
  converter: csvVerbatim.id,
});
console.log(doc.markdown, doc.segments, doc.producer.converter);
```

In TypeScript, type it as `Converter` from the package and install `@types/mdast` for the tree.

## Start from a built-in when you can

The built-in converters are exported (`csvConverter`, `xlsxConverter`, `htmlConverter`, `markdownConverter`, `captionsConverter`, `emailConverter`, `anydocConverter`, `pdfConverter`, `liteparseConverter`, `textConverter`, `calendarConverter`, `archiveConverter`). To change how a format is written, not how it is read, call one inside your own `convert` and edit its tree. You keep its encoding detection, warnings and metadata:

```js
// csv-no-table.mjs
import { AnchorBook, convert, csvConverter } from "@clockgrove/groveconvert";

/** Writes each data row of a CSV as a paragraph instead of a table row. */
const csvParagraphs = {
  ...csvConverter,
  id: "csv-paragraphs",
  revision: "1",
  async convert(input) {
    const result = await csvConverter.convert(input);
    const table = result.tree.children.find((node) => node.type === "table");
    if (!table) return result;
    const [header, ...rows] = table.children;
    const book = new AnchorBook();
    const [whole] = result.anchors;
    const id = book.add({ sheet: whole.sheet, range: whole.range });
    const children = rows.map((row) => ({
      type: "paragraph",
      data: { anchors: [id] },
      children: row.children.flatMap((cell, i) => [
        { type: "text", value: i === 0 ? "" : "; " },
        ...header.children[i].children,
        { type: "text", value: ": " },
        ...cell.children,
      ]),
    }));
    return { ...result, tree: { type: "root", children }, anchors: book.list() };
  },
};

const doc = await convert(new TextEncoder().encode("item,price\napple,1.20\npear,0.95\n"), {
  name: "prices.csv",
  converters: [csvParagraphs],
  converter: csvParagraphs.id,
});
console.log(doc.markdown);
```

Know what the built-in leaves out before you derive locations from it. The CSV converter drops empty lines, for example, so a row's place in its table is not always its line in the file.

## Get these right

- **Name it.** Built-ins come first, so for a type a built-in accepts, yours runs only with `converter: "its-id"`. Passing it in `converters` alone does nothing visible. Check `doc.producer.converter`.
- **Give every top-level block an anchor** in `data.anchors`. Segments are made per top-level block, so ids on a nested node count for its whole block. A block with none converts but cannot be cited.
- **List every anchor you use** in `anchors`, each with one kind of location. With many blocks, let `AnchorBook` assign ids and reuse equal anchors: `const book = new AnchorBook(); const id = book.add({ page: 3 });` then return `anchors: book.list()`.
- **Build nodes, not Markdown strings.** Text such as `*` or `|` in a `text` node is escaped for you. If your parser already emits Markdown, parse it with `mdast-util-from-markdown` and the GFM extension; do not put it in one `html` or `text` node.
- **Be honest in the flags.** `leavesMachine: true` if content goes to any service, even an internal one: that forces callers to name it and is recorded in the result. `paid: true` if using it costs money: callers must name it then too. `deterministic: false` if the same input can give different output: that turns caching on. For such a converter, put every setting that changes the output in `options`, or the cache returns results from old settings. Never put a secret there.
- **Raise `revision` whenever the output changes.** It is the cache key and tells callers to convert again.
- **Warn, do not hide.** Push `{ code, message, anchor }` to `warnings` for a part you skipped. Throw `ConvertError("convert_failed", message, { converter, mediaType })` only when nothing useful came out; other errors are wrapped the same way.
- **Say whether you read `input.pages`.** The caller's `pages` option arrives as `[from, to]` pairs. A local converter may ignore it, since the other pages are dropped from its result by their anchors. One with `leavesMachine: true` must send only those pages and set `selectsPages: true`, or the call is refused.
- **Return asset bytes only when `input.keepAssets` is true**, in `assetBytes`, a `Map` keyed by the lowercase hex sha256 also listed on the asset.

## Safety

A custom converter runs in the calling thread, not in a worker. `timeoutMs` stops waiting for it but does not stop the work, and there is no memory cap. So:

- Bound the work with `input.limits`, and kill child processes at `input.limits.timeoutMs` or when `input.signal` aborts.
- Run external tools with `execFile` or `spawn` and a fixed argument list, never a shell string, and never let the file's own name choose a path. Write the bytes to a new temporary directory and remove it in `finally`.
- Do not follow links or load files that the document refers to.

## Verify

Convert a real file and check all four:

1. `doc.producer.converter` is `your-id@revision`.
2. `doc.segments` is not empty, and `doc.markdown.slice(s.start, s.end)` is the text you expect for each.
3. Every id in `segments` exists in `doc.anchors`.
4. An empty file and a corrupt file end in a `ConvertError` or a warning, not a hang.
