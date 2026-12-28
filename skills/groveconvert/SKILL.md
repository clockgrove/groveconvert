---
name: groveconvert
description: Converts documents, images, audio and video to Markdown in Node.js with @clockgrove/groveconvert, keeping page, slide, cell and timestamp citations. Runs locally with no key for PDFs, Word, PowerPoint, Excel, CSV, HTML, email, EPUB, captions and plain text, and reads the text in scans, screenshots and photos by OCR. Transcribes audio and video locally with a speech model you add. Describing pictures and charts needs a hosted converter. Use when code needs to extract, parse, OCR, transcribe, ingest, chunk or index files, build RAG or search over documents, images or recordings, cite answers to a page, cell or timestamp, or handle a GroveConvert document, warning or ConvertError, even if the user only says "read these files", "get the text out of this PDF" or "what does this screenshot say".
license: MIT
compatibility: Node.js 26 or later, ESM
---

# GroveConvert

`convert(bytes, options)` turns documents, images, audio and video into one JSON shape: Markdown, metadata, and anchors that tie ranges of the Markdown to places in the source: a page, a slide, a cell range or a time range.

- **Local, with no key and no network:** documents, spreadsheets, email, web pages, captions and archives, and the text in images, read by the English OCR that comes with the install.
- **Local, once a speech model and FFmpeg are added:** audio and video, as transcripts with timestamps. Read [references/media.md](references/media.md) before writing this code.
- **Hosted only, with the user's key and consent:** a vision model to describe what a picture, chart or figure shows. Local OCR reads text in an image; it does not describe the image.

Do not add a PDF, Office or OCR library beside it, and do not write a parser per format: every format below already goes through the one call.

## Start here

1. Check `node --version` is 26 or later, then `npm install @clockgrove/groveconvert`. The package is ESM, so use `import` in an `.mjs` file or a `"type": "module"` project.
2. Convert, and handle all three outcomes: a thrown error, a document with warnings, and a clean document.

```js
// convert.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ConvertError, convert } from "@clockgrove/groveconvert";

const file = process.argv[2] ?? "report.pdf";
try {
  const doc = await convert(await readFile(file), { name: path.basename(file) });
  for (const w of doc.warnings) console.error(`${file}: ${w.code}: ${w.message}`);
  if (doc.markdown.trim() === "") console.error(`${file}: no text was found`);
  console.log(doc.markdown);
} catch (error) {
  if (!(error instanceof ConvertError)) throw error;
  console.error(`${file}: ${error.code}`, error.details);
  process.exitCode = 1;
}
```

3. Run it on one real file of each format the task involves, and read the Markdown and the warnings before building on top of it.

To read a file yourself rather than write code, run the command: `npx @clockgrove/groveconvert report.pdf`. `--outline` lists the headings, `--pages 3-5` converts part of a file, `--chunks` prints pieces with a `cite` field, `--json` prints the whole document. Warnings go to standard error; read them. The command uses the built-in converters only, so it does not take audio or video. For an agent that cannot run commands, `npx @clockgrove/groveconvert mcp --root <dir>` is an MCP server over the files in one folder.

## What goes wrong most often

- **Pass bytes, not a path.** The input is a `Uint8Array`, `ArrayBuffer`, web stream or async iterable. A path string throws a plain `TypeError`.
- **Always pass `name`.** Ordinary text starting with `BM` or `ID3` stays text even without a name or hint. Openings such as `%PDF-` and `{\rtf` identify the format by default. A text extension or text hint keeps ordinary prose such as `%PDF-1.7 is on the hinges.` in `note.txt` as text. A real PDF still wins by content, even when every byte is ASCII. With a `%PDF-` opening, a `.pdf` name or `application/pdf` hint keeps even a damaged file on the PDF path. Text formats such as Markdown, CSV, HTML, JSON and source code are told apart by the file extension. CSV also takes its sheet name from it.
- **No error does not mean complete.** A failed page, slide, sheet or attachment becomes an entry in `doc.warnings` and the rest still converts. A scan that OCR cannot read resolves with empty Markdown and a `no_text_found` warning, and so does a photo without words, where nothing is wrong. Report or store warnings; never drop them silently.
- **For mbox**, read one child per message in order. Leading whitespace or a UTF-8 byte order mark does not affect the first message.
- **Email attachments are in `doc.children`**, each a full document with its own Markdown, anchors and warnings, and `asset`, the id of its file in `doc.assets`. Reading only `doc.markdown` loses them. Recurse.
- **`assets: true` changes the return value** to `{ document, assets }`. Without it, `convert` returns the document itself.
- **Do not edit `doc.markdown` before using `doc.segments`.** Segments are offsets into that exact string, so trimming or rewriting it breaks every citation.
- **Do not fetch or guess for the user.** Links and images in HTML stay as links. HTML and Markdown headings use image alt text for section names and fallback titles. The first H1 with text supplies a missing title. If the first H1 contains only a logo without alt text, a later `# Real Title` can supply the title. `convert` takes no URLs; download the bytes first if the task calls for it. For a page that needs a browser, the `groveconvert-hosted` skill shows how to capture it with a service.

## Formats

These convert locally:

| Input                                | Anchor on each segment                          |
| ------------------------------------ | ----------------------------------------------- |
| PDF, scanned or with text            | `{ page, bbox }`                                |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | `{ page, bbox }`, text read by OCR              |
| HEIC, HEIF (needs `npm install libheif-js@1.23.7`) | `{ page, bbox }`, text read by OCR |
| DOC, DOCX, DOCM, ODT, RTF, EPUB      | `{ section }`, such as `Results > North`        |
| PPT, PPTX, PPTM, ODP                 | `{ slide }`; PPT adds `{ section }` for a title |
| XLS, XLSX, XLSM, XLSB, ODS, CSV, TSV | `{ sheet, range }`                              |
| HTML                                 | `{ section }` and `{ fragment }`                |
| Markdown                             | `{ section }`                                   |
| EML, MSG                             | `{ section }`, attachments in `children`        |
| WebVTT, SRT, podcast transcript JSON | `{ startS, endS }` in seconds                   |
| Plain text, code, JSON, XML, YAML    | None: cite the file alone                       |
| iCalendar                            | `{ section }`, one per event                    |
| ZIP, TAR, GZIP, mbox                 | None on the text: read `children`, one per file |

Plain text is escaped, so `# note` stays those characters. When you know the bytes are text, name the converter and its text type together. Use `convert(bytes, { converter: "text", hints: { mediaType: "text/plain" } })` to keep even a complete RTF example literal. For Markdown pass `{ converter: "markdown", hints: { mediaType: "text/markdown" } }`. Use the same options for `estimate`. A hint alone still lets content decide, and binary files stay binary.

Markdown keeps visible text inside inline `<pre>`, `<xmp>` and `<listing>` tags. Hidden elements are removed. Markup inside `<xmp>` is literal text.

These need a converter that you pass in code. Without one, audio, video and AVIF fail with `converter_missing`, and an image converts to its text alone:

| Input                                 | Converter                            | Anchor                        |
| ------------------------------------- | ------------------------------------ | ----------------------------- |
| Audio and video, in most types        | Local: `transcriptionConverter`, see [references/media.md](references/media.md) | `{ startS, endS }` in seconds |
| What a picture, chart or figure shows | Hosted: `visionConverter`            | `{ page }`                    |
| AVIF images                           | Hosted: `mistralOcrConverter`        | `{ page }`                    |

Do not answer "what is in this photo" or "what does this chart show" from local OCR output: it holds only the text found in the image. Tell the user that a description needs a hosted service, and use the `groveconvert-hosted` skill once they choose one.

HEIC and HEIF photos convert after `npm install libheif-js@1.23.7`; without it they fail with `unavailable`. A file with several pictures converts its main one, with `pictures_skipped`. Anything else, such as `.pages` or a HEIF sequence, fails with `unsupported_media`.

## Options worth knowing

| Need                            | Option                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| OCR in another language         | `ocr: { tessdataPath: "/path", language: "eng+deu" }`; every language's `.traineddata` file must be in that folder |
| Large or slow files             | `limits: { maxBytes, timeoutMs, maxMemoryMb }` for that call                                                       |
| Size, pages and OCR pages first | `await estimate(bytes, { name })`                                                                                  |
| Part of a long file             | `pages: "1-3,7,12-"` selects pages, slides or sheets from 1. Empty ODP slides count. PowerPoint sections don’t. Only selected pages count toward `limits.maxPages`. |
| Cancel a call                   | `signal: controller.signal`                                                                                        |
| Image and attachment bytes      | `assets: true`                                                                                                     |
| Text in a legacy encoding       | `hints: { encoding: "windows-1252" }`                                                                              |
| A web page's main text alone    | `converter: "article", hints: { url }`: no menus or footers, and links in full                                     |
| Plain text, without Markdown    | `chunk.plain`, or `markdownToText(doc.markdown)`; `htmlToText(html)` for a piece of HTML                                               |
| Which converter will run        | `await describe()`; `await available()` for what is missing on this machine                                        |

## Chunk, outline and cite

Use the exported functions; do not write your own splitter, which would lose the source of each piece.

- `chunk(doc, { maxChars })`, or `{ size, max }` to count tokens: pieces for search or RAG, with `headings`, `anchors` and offsets, attachments included.
- `outline(doc)`: the headings with their ranges. For a long file, read the outline first, then only `doc.markdown.slice(entry.start, entry.end)`.
- `cite(anchors)`: `page 4`, `Budget!A1:B3` or `00:01:05–00:02:10`. Captions and transcripts cite a time range; the anchors hold the exact seconds in `startS` and `endS`.

## Files that must not leave the machine

The defaults never open a network connection. GroveConvert also has converters for cloud transcription, OCR, layout and vision services, which upload the file. Never switch to one on your own because a local result is poor: say what the local result lacks and let the user decide. Once they choose one, use the `groveconvert-hosted` skill. `doc.producer.leavesMachine` records which kind ran.

## Read next

- [references/media.md](references/media.md): transcribe audio and video, make subtitles, decode audio, take frames. Read it for any recording.
- [references/citations.md](references/citations.md): chunk a document for search or RAG with its anchors, turn a hit into "page 4" or "Budget!A1:B3", and walk `children`. Read it before writing any chunking or citation code.
- [references/errors-and-limits.md](references/errors-and-limits.md): what to do for each error and warning code, limits, batches, and bundlers. Read it when something fails, or before converting many files or untrusted uploads.
- [references/document.md](references/document.md): every field of the document, saving assets, and validating stored documents. Read it before storing documents or defining a type or table for them.

To convert a format GroveConvert lacks, or to change one format's output, use the `groveconvert-custom-converter` skill.

For exact signatures, trust the installed version over memory: `node_modules/@clockgrove/groveconvert/dist/index.d.ts`. Full docs: https://github.com/clockgrove/groveconvert/tree/main/docs
