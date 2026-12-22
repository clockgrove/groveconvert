# GroveConvert

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Turn PDFs, Office files, spreadsheets, emails, web pages, captions and scans into clean Markdown that search and agents can cite back to the exact page, slide, cell range or timestamp.

GroveConvert reads 40 formats and returns the same JSON document for every one: the text as Markdown, the file's metadata, and anchors that tie each range of that Markdown to its place in the source. A search hit or an agent's answer can point to page 4, to cells B2:D9 of a sheet, or to 12 minutes 30 seconds into a recording, not only to a file. Scanned PDFs and photos of printed text work out of the box, with English OCR in the install. The format ships as TypeScript types and a JSON Schema, so anything that stores or passes on a document can check it.

- **Local by default.** Every built-in converter runs in your process with no network access, on JavaScript and WebAssembly engines plus LiteParse's prebuilt binary for OCR and layout.
- **Hosted only when named.** Azure Document Intelligence, Azure Content Understanding, Google Document AI, Amazon Textract, Context.dev, Jina Reader, Mistral OCR, Reducto and vision models run only when you pass and name them. Vision requests ask for zero data retention unless you opt out, and every result records whether the file left the machine.
- **Safe on untrusted files.** Each conversion runs in a worker thread with limits on size, pages, memory and time.

**Status** — Stable: the public API and canonical document format do not break within 1.x. See [Versioning](#versioning).

## Example

[`budget.xlsx`](test/fixtures/xlsx/budget.xlsx) is a workbook with two sheets. GroveConvert turns it into this Markdown:

```text
## Budget

| Item | Amount | Due | Paid |
| - | - | - | - |
| Rent | 1200.5 | 2024-01-01 | TRUE |
| Food | 300 | 2024-02-01 | FALSE |

## Notes

| Note |
| - |
| Reviewed |
```

The Markdown comes inside one JSON document. This is all of it:

```json
{
  "markdown": "## Budget\n\n| Item | Amount | Due | Paid |\n| - | - | - | - |\n| Rent | 1200.5 | 2024-01-01 | TRUE |\n| Food | 300 | 2024-02-01 | FALSE |\n\n## Notes\n\n| Note |\n| - |\n| Reviewed |\n",
  "metadata": {
    "mediaType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "title": "Budget & plan",
    "properties": { "sheets": ["Budget", "Notes"] }
  },
  "anchors": [
    { "id": "a1", "sheet": "Budget", "range": "B2:E4" },
    { "id": "a2", "sheet": "Notes", "range": "A1:A2" }
  ],
  "segments": [
    { "start": 0, "end": 133, "anchors": ["a1"] },
    { "start": 135, "end": 172, "anchors": ["a2"] }
  ],
  "assets": [],
  "warnings": [],
  "producer": {
    "name": "@clockgrove/groveconvert",
    "version": "1.3.0",
    "converter": "xlsx@3",
    "leavesMachine": false
  }
}
```

A search that finds “Rent” at offset 62 lands in the first segment, `[0, 133)`. Its anchor, `a1`, says where the text came from: sheet Budget, cells B2:E4.

## Quick start

```sh
npm install @clockgrove/groveconvert
```

No install scripts and no native build. The default install is about 116.9 MB in 137 packages; most of it is LiteParse's prebuilt binary for your platform and the English OCR data.

Save this as `notes.md`:

```markdown
---

title: Release notes
author: Ada Lovelace
---

# Install

Run `npm install`.

# Usage

Call `convert()` on the file's bytes.
```

Save this as `convert.mjs`:

```js
import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";

const name = process.argv[2];
const doc = await convert(await readFile(name), { name });

console.log(doc.metadata);
const byId = new Map(doc.anchors.map((a) => [a.id, a]));
for (const s of doc.segments) {
  const where = s.anchors.map((id) => byId.get(id));
  console.log(where, JSON.stringify(doc.markdown.slice(s.start, s.end)));
}
```

Run it:

```console
$ node convert.mjs notes.md
{
  mediaType: 'text/markdown',
  title: 'Release notes',
  authors: [ 'Ada Lovelace' ]
}
[ { id: 'a1', section: 'Install' } ] "# Install\n\nRun `npm install`."
[ { id: 'a2', section: 'Usage' } ] "# Usage\n\nCall `convert()` on the file's bytes."
```

The frontmatter became metadata. Each segment is a range of the Markdown with the anchors it came from. Point the same script at a PDF and the anchors are pages; at a slide deck, slides; at a spreadsheet, sheets and cell ranges; at a caption file, time ranges.

## What it reads

The type comes from the file's bytes. The file name only tells text formats apart.

| Format                               | Anchors                                                 |
| ------------------------------------ | ------------------------------------------------------- |
| PDF, text layer or scanned           | `{ page }`; `{ page, bbox }` per block                  |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | `{ page, bbox }`, text read by OCR                      |
| DOC, DOCX, DOCM, ODT, RTF, EPUB      | `{ section }`                                           |
| PPT, PPTX, PPTM, ODP                 | `{ slide }`; `{ section }` for PPT                      |
| XLS, XLSX, XLSM, XLSB, ODS, CSV, TSV | `{ sheet, range }`                                      |
| HTML                                 | `{ section }`, `{ fragment }`                           |
| Markdown                             | `{ section }`                                           |
| EML, MSG                             | `{ section }`; each attachment becomes a child document |
| WebVTT, SRT                          | `{ startS, endS }`                                      |
| Plain text, code, JSON, XML, YAML    | None                                                    |
| iCalendar                            | `{ section }`                                           |
| ZIP, TAR, GZIP, mbox                 | Each file inside becomes a child document               |

Other types fail with `unsupported_media`. Pass `pages: "1-3,7"` to convert only some pages, slides or sheets. [docs/formats.md](docs/formats.md) gives each format's engine, metadata, warnings, licence and install size.

**Scans and photos.** PDFs and images go to LiteParse, which runs Tesseract OCR in English with no option, no extra package and no download. For another language, pass a folder of Tesseract data: `ocr: { tessdataPath: "/path", language: "eng+deu" }`. A page that still has no text gets a `needs_ocr` warning. Page screenshots and embedded images come back as assets. [docs/api.md](docs/api.md#ocr) has the details.

## The document

`convert` returns one JSON object with seven fields:

| Field      | Holds                                                                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------- |
| `markdown` | The text, as CommonMark with GFM extensions.                                                               |
| `metadata` | `mediaType`, and when the file has them `title`, `authors`, `language`, dates and more.                    |
| `anchors`  | Places in the source: a page, section, time range, cell range, slide or HTML fragment. Each has an `id`.   |
| `segments` | Ranges `[start, end)` of `markdown`, each listing the anchor ids it came from.                             |
| `assets`   | Embedded files and page images, listed by byte length and sha256. The bytes come back with `assets: true`. |
| `warnings` | What was skipped or guessed, each with a `code` and a `message`.                                           |
| `producer` | The package, the converter and its revision, whether content left the machine, and any retention terms.    |

An email also carries `children`: one full document per attachment.

GroveConvert owns this format and exports it as TypeScript types (`CanonicalDocument`, `Anchor`, `Segment` and more) and as a JSON Schema, draft 2020-12, named `canonicalDocumentSchema`. Any validator can check a document that comes from a store, a queue or another tool. Install one with `date-time` support:

```sh
npm install ajv ajv-formats
```

Save this as `validate.mjs`:

```js
import { readFile } from "node:fs/promises";
import { canonicalDocumentSchema, convert } from "@clockgrove/groveconvert";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validate = ajv.compile(canonicalDocumentSchema);

const name = process.argv[2];
const doc = await convert(await readFile(name), { name });
console.log(validate(doc) ? "valid" : validate.errors);
```

```console
$ node validate.mjs notes.md
valid
```

The schema checks shape. [docs/format.md](docs/format.md) lists every field, a full example, and how to check what the schema cannot, such as a segment that ends past the Markdown.

## Chunk for search, and cite

`chunk(doc)` splits a document and its attachments into pieces for a search index. Each keeps its headings and its anchors, and never crosses a page, slide or sheet. `cite(chunk.anchors)` writes the place for a person, such as `page 4` or `Budget!B2:E4`, and `outline(doc)` lists the headings of a long file. [docs/recipes.md](docs/recipes.md#chunk-a-document-for-search) has an example.

## From a terminal, or an agent

`npx @clockgrove/groveconvert report.pdf` prints the Markdown, and its warnings to standard error. `--pages 3-5` converts part of a file, `--outline` lists its headings, and `--json` prints the whole document.

`npx @clockgrove/groveconvert mcp --root docs` serves the files in `docs` to an agent over the Model Context Protocol, with tools to read a file in parts, list its headings and search it. [docs/cli.md](docs/cli.md) covers both.

## Hosted OCR and vision models

Choose from nine hosted converters for document conversion, OCR, layout analysis or audio and video transcription. Match the service to your input and retention requirements.

| Converter                            | Sends                                                           | To                                                                | Retention                                                                                                 |
| ------------------------------------ | --------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `azureDocumentIntelligenceConverter` | The file (PDF, PNG, JPEG, BMP, TIFF)                            | Your Azure resource, using `prebuilt-layout`                      | Pass `retention: "provider-terms"` to accept your Azure terms.                                            |
| `azureContentUnderstandingConverter` | The file (PDF, PNG, JPEG, TIFF, WAV, MP3, MP4)                  | An analyzer on your Azure resource                                | Pass `retention: "provider-terms"` to accept your Azure terms.                                            |
| `googleDocumentAiConverter`          | The file (PDF, PNG, JPEG)                                       | Google Document AI Layout Parser                                  | Pass `retention: "provider-terms"` to accept your Google Cloud terms.                                     |
| `textractConverter`                  | The file (single-page PDF, PNG, JPEG)                           | Amazon Textract AnalyzeDocument with layout and tables            | Pass `retention: "provider-terms"` to accept your AWS terms.                                              |
| `contextDevConverter`                | PDF (OCR), DOCX, PPTX or XLSX bytes                             | Context.dev Parse                                                 | Defaults to `"provider-terms"`. Zero retention is unavailable.                                            |
| `jinaReaderConverter`                | Base64 PDF in JSON or multipart DOCX, PPTX or XLSX              | Jina Reader                                                       | Defaults to `"provider-terms"`. Zero retention is unavailable.                                            |
| `mistralOcrConverter`                | The file (PDF, PNG, JPEG, WebP, AVIF)                           | The Mistral API; model `mistral-ocr-latest` by default            | Your Mistral account's terms. The API has no per-request flag, so you pass `retention: "provider-terms"`. |
| `reductoConverter`                   | The PDF                                                         | Reducto Parse                                                     | Pass `retention: "provider-terms"` to accept your Reducto account's terms.                                |
| `visionConverter`                    | Each page as an image, or the image (PDF, PNG, JPEG, WebP, GIF) | The model you choose, through the Vercel AI Gateway or OpenRouter | Each request asks for zero data retention. `retention: "provider-terms"` opts out.                        |

For Azure, name the environment variables holding your resource endpoint and key with `endpointEnv` and `keyEnv`. See the [Azure examples](docs/recipes.md#convert-with-azure). Content Understanding and Jina Reader use the built-in `fetch`. For any other route, install its optional SDKs. These commands show the tested minimum versions. You can take updates within each peer’s caret range without upgrading GroveConvert.

```sh
npm install @aws-sdk/client-textract@3.1194.0   # for textractConverter
npm install @azure-rest/ai-document-intelligence@1.1.0   # for azureDocumentIntelligenceConverter
npm install @google-cloud/documentai@10.4.1   # for googleDocumentAiConverter
npm install context.dev@3.44.1                 # for contextDevConverter
npm install @mistralai/mistralai@4.2.0          # for mistralOcrConverter
npm install reductoai@0.22.0                    # for reductoConverter
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109   # for visionConverter
```

A hosted converter runs only when you pass it in `converters` and name it in `converter`. If only a hosted one accepts the type, the call fails with `hosted_not_named`. It reads credentials at conversion time from the environment variables you name. Use `keyEnv` for a single key or token. Textract takes separate variable names for AWS credentials. See the [layout examples](docs/api.md#google-document-ai-and-amazon-textract). The result records `producer.leavesMachine: true` and `producer.retention`. `estimate()` reports the requests and the price first, without making one. Save this as `hosted.mjs`, with `@mistralai/mistralai@4.2.0` installed, a one-page scanned PDF as `scan.pdf` and `MISTRAL_API_KEY` unset:

```js
import { readFile } from "node:fs/promises";
import { convert, estimate, mistralOcrConverter } from "@clockgrove/groveconvert";

const bytes = await readFile(process.argv[2]);
const mistral = mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention: "provider-terms" });
const options = { converters: [mistral], converter: "mistral-ocr" };

const plan = await estimate(bytes, options);
console.log(plan.calls, plan.price.usd);
try {
  await convert(bytes, options);
} catch (error) {
  console.log(error.code, error.details.keyEnv);
}
```

```console
$ node hosted.mjs scan.pdf
1 0.004
credential_missing MISTRAL_API_KEY
```

No request was made. [docs/api.md](docs/api.md#hosted-converters) covers the options, prices and caching.

## See what can run here

`available()` lists the converters that can run on this machine, and names each missing or broken peer with the command that installs it. `describe()` shows, for each media type, the converter `convert()` picks, every candidate, and which candidates would send the file away. Save this as `peers.mjs`:

```js
import { available, describe } from "@clockgrove/groveconvert";

const { converters, missing } = await available();
console.log(converters.join(", "));
for (const peer of missing) console.log(peer.install, peer.error);

const pdf = (await describe()).find((route) => route.mediaType === "application/pdf");
console.log(pdf);
```

After a plain install it prints no missing package:

```console
$ node peers.mjs
markdown, html, csv, xlsx, captions, liteparse, pdf, anydoc, email, text, calendar, archive
{
  mediaType: 'application/pdf',
  converter: 'liteparse',
  candidates: [ 'liteparse', 'pdf' ],
  hosted: []
}
```

## Untrusted input

Every conversion runs in its own worker thread. By default it is bounded to 100 MiB of input, 512 MiB after inflating a zip container, 10,000 pages, 60 seconds and a 1024 MiB heap; pass `limits` to change any bound for one call. Running out of memory or time ends the worker, not your process. Encrypted files, zip entries with `..` paths and SVGs that reference outside files are refused before any parser runs. Macros and scripts never run, and external references are never fetched. [docs/api.md](docs/api.md#limits) says how each limit applies.

## Errors

`convert` and `estimate` throw `ConvertError`, with a `code` and a `details` object:

| Code                 | When                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ |
| `unsupported_media`  | No converter handles the detected type.                                              |
| `input_refused`      | The input is encrypted or unsafe, passes a limit, or a `limits` value is invalid.    |
| `convert_failed`     | The parser failed on malformed input, or a hosted service failed or refused the key. |
| `converter_missing`  | The converter named in `converter` is not registered or does not accept the type.    |
| `unavailable`        | The converter cannot run here, such as a missing peer or OCR language.               |
| `hosted_not_named`   | Only a converter that leaves the machine handles the type, and you did not name it.  |
| `credential_missing` | A named credential or Azure endpoint variable is unset or empty.                     |
| `invalid_input`      | A converter option is invalid, such as its `retention`.                              |

A sheet, slide, page or attachment that fails becomes an entry in `warnings`; the rest of the file still converts.

## Add your own converter

A converter is a plain object with an `id`, the media types it `accepts`, and a `convert` function that returns a Markdown tree (mdast) with anchors. GroveConvert writes the Markdown, the segments and the `producer` for it. Pass it in `converters`. [docs/recipes.md](docs/recipes.md#add-your-own-converter) has a complete example, and [docs/api.md](docs/api.md#converters-and-the-registry) lists every member.

## Agent skills

Three skills teach a coding agent to use this package well. Each is a folder in [skills/](skills), in the open `SKILL.md` format.

| Skill                                                                          | Teaches an agent to                                                                         |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| [groveconvert](skills/groveconvert/SKILL.md)                                   | Convert files, act on warnings and errors, chunk for search and cite the source.            |
| [groveconvert-hosted](skills/groveconvert-hosted/SKILL.md)                     | Choose and call a hosted service, with the user's consent, retention terms, cost and cache. |
| [groveconvert-custom-converter](skills/groveconvert-custom-converter/SKILL.md) | Write and check a converter of your own.                                                    |

Install them from GitHub with `npx skills add clockgrove/groveconvert`. The npm package carries the same folder, so the skills in `node_modules/@clockgrove/groveconvert/skills` match the version you installed.

## Versioning

GroveConvert follows semantic versioning. A major release may change the public API or canonical document format. Minor and patch releases preserve both.

## Requirements

Node 26 or later. The package is ESM.

## Docs

| Doc                                | Read it to                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| [docs/api.md](docs/api.md)         | Look up `convert`, `estimate`, every option and limit with its default, errors and the worker. |
| [docs/formats.md](docs/formats.md) | See each format's engine, anchors, metadata, warnings, licence and install size.               |
| [docs/format.md](docs/format.md)   | Look up every field of the canonical document and what its JSON Schema checks.                 |
| [docs/cli.md](docs/cli.md)         | Use the `groveconvert` command and the MCP server.                                             |
| [docs/recipes.md](docs/recipes.md) | Handle errors, convert streams, validate output, cite a hit, add your own converter.           |

## Built on

GroveConvert picks an engine for each format and turns its output into one document with anchors. These projects do the reading:

- [LiteParse](https://github.com/run-llama/liteparse) by LlamaIndex: PDF layout and images, with [Tesseract](https://github.com/tesseract-ocr/tesseract) for OCR.
- [anydoc](https://github.com/firecrawl/anydoc) and [pdf-inspector](https://github.com/firecrawl/pdf-inspector) by Firecrawl: Office files, and the `pdf` converter.
- [read-excel-file](https://www.npmjs.com/package/read-excel-file) and [Papa Parse](https://www.papaparse.com): XLSX and CSV.
- [unified](https://unifiedjs.com)'s mdast and hast tools: Markdown and HTML.
- [postal-mime](https://github.com/postalsys/postal-mime) and [msgreader](https://github.com/HiraokaHyperTools/msgreader): email.
- [media-captions](https://github.com/vidstack/media-captions): captions.
- [exifr](https://www.npmjs.com/package/exifr): photo metadata.

[docs/formats.md](docs/formats.md) lists the engine and licence for each format.

## License

MIT. See [LICENSE](LICENSE).
