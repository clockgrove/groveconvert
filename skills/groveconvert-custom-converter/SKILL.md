---
name: groveconvert-custom-converter
description: Writes a custom Converter for @clockgrove/groveconvert - a plain object that returns an mdast tree with anchors. Use when the user wants to change how GroveConvert renders a format, plug in their own parser, wrap a hosted or internal API (OCR, parsing or speech to text, such as Deepgram or AssemblyAI) as a converter or transcriber, use an external tool such as Pandoc or Docling, or debug a custom converter that is ignored, has empty segments, or fails with converter_missing or hosted_not_named.
license: MIT
compatibility: Node.js 26 or later, ESM
---

# Custom GroveConvert converters

A converter receives bytes and returns a Markdown **tree** (mdast), not a string. GroveConvert writes the Markdown, computes the segments and fills in `producer`, so the output has the same shape as every built-in's.

## Check that you need one

- A converter can only accept media types GroveConvert detects. It cannot add a new file type such as `.pages`; those fail with `unsupported_media` before any converter runs. For those, turn the file into a supported format first.
- To adjust the result of a built-in, changing the returned document is simpler, but text edits break `segments`. If the text must change, write a converter.
- For cloud OCR, vision and speech services, check those in `groveconvert-hosted` first.
- To use another service, start from [Wrap an API](#wrap-an-api).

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

## Wrap an API

`hostedService` makes the requests. It reads the key from a named variable, keeps it out of errors, stops at the deadline, asks a busy service again and throws a `ConvertError` that says what went wrong. Do not write that part yourself.

```js
// my-parser.mjs
import { AnchorBook, hostedService } from "@clockgrove/groveconvert";

const service = hostedService({ id: "my-parser", keyEnv: "MY_PARSER_KEY" });

/** Sends a PDF to a service that answers `{ pages: [{ number, paragraphs: ["..."] }] }`. */
export const myParser = {
  id: "my-parser",
  revision: "1",
  accepts: ["application/pdf"],
  leavesMachine: true, // so it runs only when it is named
  paid: true,
  deterministic: false,
  retention: "provider-terms",
  available: async () => service.available(), // whether the key is set
  estimate: async (input) => ({
    mediaType: input.mediaType,
    bytes: input.bytes.byteLength,
    pages: 1,
    pagesExact: false,
    calls: 1,
    price: "unknown",
  }),
  async convert(input) {
    const reply = await service.request("https://parser.example.com/v1/parse", {
      headers: { "content-type": input.mediaType },
      body: input.bytes,
      timeoutMs: input.limits.timeoutMs,
      signal: input.signal,
    });
    const book = new AnchorBook();
    const children = reply.pages.flatMap(({ number, paragraphs }) =>
      paragraphs.map((value) => ({
        type: "paragraph",
        data: { anchors: [book.add({ page: number })] },
        children: [{ type: "text", value }],
      })),
    );
    return { tree: { type: "root", children }, anchors: book.list(), warnings: [], assets: [] };
  },
};
```

A speech service is a transcriber, not a converter. Write `send`, and `serviceTranscriber` does the rest:

```js
// my-scribe.mjs
import { hostedService } from "@clockgrove/groveconvert";
import { serviceTranscriber, speechSegments } from "@clockgrove/groveconvert/media";

const service = hostedService({
  id: "my-scribe", // names the service in errors
  keyEnv: "ELEVENLABS_API_KEY",
  auth: (key) => ({ "xi-api-key": key }), // default: Authorization: Bearer <key>
  explain: ({ body }) => ({ message: body?.detail?.message }), // the service's words for a failure
});

export const myScribe = serviceTranscriber({
  id: "my-scribe",
  revision: "1-scribe_v3", // change it when the model or a setting changes
  retention: "provider-terms",
  maxFileBytes: 4_999_999_999, // a larger file is refused before it is sent
  price: { usdPerHour: 0.2, source: "https://elevenlabs.io/pricing/api", read: "2026-12-22" },
  async send(file, { language, signal, timeoutMs }) {
    const body = new FormData();
    body.set("model_id", "scribe_v3");
    body.set("tag_audio_events", "false");
    if (language) body.set("language_code", language);
    body.set("file", file, "recording");
    const url = "https://api.elevenlabs.io/v1/speech-to-text";
    const reply = await service.request(url, { body, signal, timeoutMs });
    // Each word with its times. The reply gives the spaces too, so the texts join as they are.
    const words = reply.words.map((w) => ({ text: w.text, startS: w.start, endS: w.end }));
    return {
      segments: speechSegments(words), // one for each sentence
      language: new Intl.Locale(reply.language_code).language,
      audioS: reply.audio_duration_secs,
      warnings: [],
    };
  },
});
```

Use it with `transcriptionConverter({ transcriber: myScribe })`, whose id is `transcription`, or with `transcribe({ path }, { transcriber: myScribe })`.

- **Read the API's own reference** for the address, the fields, the size limit and the price. Do not write them from memory.
- **Times are seconds.** Divide when the reply has milliseconds.
- **`speechSegments` joins texts as they are.** For words without spaces, put one before each: `` text: ` ${w.word}` ``. If the words also lack the text's punctuation, as Whisper's do, return the service's own segments instead. Add `speaker` to a word when the service names one.
- **Check the reply** before you use a field that may be missing, such as `words` for a silent file.
- **`explain`** turns the service's own error into `message`, and changes `code` or `reason` when its statuses mean something else.
- **Test with a saved reply**: `hostedService` takes a `fetch`.

| `code`: `details.reason`              | From                                                 |
| ------------------------------------- | ---------------------------------------------------- |
| `credential_missing`                  | The variable is not set; nothing was sent            |
| `service_failed`: `credential_rejected` | 401, 403                                           |
| `service_failed`: `over_quota`        | 402, 429; `details.retryAfterS` when the service says |
| `service_failed`: `timeout`           | 408, 504, or no reply in `timeoutMs`                 |
| `service_failed`: `reply_too_large`   | More than `maxReplyBytes`                            |
| `service_failed`: `unavailable`       | Anything else, or no connection                      |
| `input_refused`: `too_large`          | 413, or over `maxFileBytes`                          |
| `convert_failed`: `request_refused`   | 400, 415, 422                                        |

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
