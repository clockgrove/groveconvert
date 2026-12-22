# GroveConvert

Turn PDFs, Office files, spreadsheets, emails, web pages, captions and scans into Markdown that search and agents can cite back to the exact page, slide, cell range or timestamp. It runs locally: no API key, no network, OCR included.

## Use it

From a shell, with nothing to install first. It needs Node 26 or later:

```sh
npx -y @clockgrove/groveconvert report.pdf               # Markdown on stdout, warnings on stderr
npx -y @clockgrove/groveconvert report.pdf --outline     # headings, each with its offset and page
npx -y @clockgrove/groveconvert report.pdf --pages 1-2   # only these pages, slides or sheets
npx -y @clockgrove/groveconvert report.pdf --chunks      # one JSON object per chunk, each with a citation
npx -y @clockgrove/groveconvert report.pdf --json        # Markdown, metadata, anchors and warnings
```

From code, after `npm install @clockgrove/groveconvert`. Save this as `convert.mjs`:

```js
import { readFile } from "node:fs/promises";
import { chunk, cite, convert } from "@clockgrove/groveconvert";

const name = "report.pdf";
const doc = await convert(await readFile(name), { name });

console.log(doc.markdown); // the whole file as Markdown
console.log(doc.warnings); // what was skipped or guessed
for (const c of chunk(doc)) console.log(cite(c.anchors), c.text); // "page 1", then its text
```

As tools for an agent, over the [Model Context Protocol](https://modelcontextprotocol.io). Set the folder it may read:

```json
{
  "mcpServers": {
    "groveconvert": {
      "command": "npx",
      "args": ["-y", "@clockgrove/groveconvert", "mcp", "--root", "/path/to/documents"]
    }
  }
}
```

The tools are `convert_file`, `outline_file` and `search_file`. [docs/cli.md](docs/cli.md#groveconvert-mcp) lists their arguments.

What to know before you call it:

- **Pass bytes, not a path,** and pass `name` too. Text formats such as CSV and Markdown are told apart only by the file extension.
- **Read `warnings`.** A page or attachment that fails does not throw. It is reported there, and the rest of the file still converts.
- **Failures throw a `ConvertError`** with a [`code`](docs/api.md#errors). The command exits 1 and prints the code to standard error.
- **A conversion stops after 60 seconds.** For a very large file, pass `limits: { timeoutMs: 300_000 }`, or `--timeout 300` to the command.
- **Nothing leaves the machine** unless you pass a [hosted converter](#local-or-hosted) and name it.
- **Writing code with it?** `npx skills add clockgrove/groveconvert` installs its [agent skills](#agent-skills).

## Example, start to finish

Install the package, and download a small workbook with two sheets:

```sh
npm install @clockgrove/groveconvert
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/test/fixtures/xlsx/budget.xlsx
```

No install scripts and no native build. The default install is about 116.9 MB in 137 packages; most of it is LiteParse's prebuilt binary for your platform and the English OCR data.

### From a terminal

Give the command a file, and it prints the Markdown:

```console
$ npx groveconvert budget.xlsx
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

`--outline` prints each heading with its offset in the Markdown and its place in the file:

```console
$ npx groveconvert budget.xlsx --outline
0	## Budget	Budget!B2:E4
135	## Notes	Notes!A1:A2
```

It works the same on a PDF, a slide deck, an email or a photo. Warnings go to standard error. `--pages 3-5` converts part of a file, and [docs/cli.md](docs/cli.md) lists every option.

### From code

Save this as `find.mjs`. It converts a file, finds a word in the Markdown, and says where in the file that word came from:

```js
import { readFile } from "node:fs/promises";
import { cite, convert } from "@clockgrove/groveconvert";

const [name, word] = process.argv.slice(2);
const doc = await convert(await readFile(name), { name });

const at = doc.markdown.indexOf(word);
const segment = doc.segments.find((s) => s.start <= at && at < s.end);
const anchors = doc.anchors.filter((a) => segment?.anchors.includes(a.id));

console.log(`"${word}" is at offset ${at} of the Markdown`);
console.log("anchors:", anchors);
console.log("cite as:", cite(anchors));
```

```console
$ node find.mjs budget.xlsx Rent
"Rent" is at offset 62 of the Markdown
anchors: [ { id: 'a1', sheet: 'Budget', range: 'B2:E4' } ]
cite as: Budget!B2:E4
```

For a PDF the anchors are pages; for a slide deck, slides; for a caption file, time ranges.

### What `convert` returns

`--json` prints the same document that `convert` returns:

```sh
npx groveconvert budget.xlsx --json
```

This is all of it, with line breaks added for reading:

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
    "version": "1.4.0",
    "converter": "xlsx@3",
    "leavesMachine": false
  }
}
```

Each entry in `segments` ties a range of `markdown` to the `anchors` it came from. `assets` lists embedded images and files, and an email also has `children`, one document per attachment. The package exports this format as TypeScript types and as a JSON Schema, `canonicalDocumentSchema`. [docs/format.md](docs/format.md) explains every field, and [docs/recipes.md](docs/recipes.md#validate-a-document) shows how to validate a document.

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

**Scans and photos.** PDFs and images go to LiteParse, which runs Tesseract OCR in English with no option, no extra package and no download. For another language, pass a folder of Tesseract data: `ocr: { tessdataPath: "/path", language: "eng+deu" }`. A page that still has no text gets a `needs_ocr` warning. Embedded images are listed as assets; `assets: true` returns their bytes and a picture of each PDF page. [docs/api.md](docs/api.md#ocr) has the details.

## Chunk for search, and cite

`chunk(doc, { maxChars: 2000 })` splits a document and its attachments into pieces for a search index. Each piece keeps its `headings` and `anchors`, and never crosses a page, slide or sheet. `cite(chunk.anchors)` writes its place for a person, such as `page 4` or `Budget!B2:E4`, and `outline(doc)` lists the headings of a long file. [docs/recipes.md](docs/recipes.md#chunk-a-document-for-search) has examples.

## Local or hosted

Everything above runs on your machine. When a file needs more, nine hosted services plug into the same call and return the same document format. [Context.dev](https://docs.context.dev/parse/overview), for example, takes PDFs and Office files, needs only a key, and reads scans with columns and tables well. [Sign up with our referral link](https://link.context.dev/kirk-marple) for 10% off for a year. We earn 10% of what you pay in that year.

```sh
npm install context.dev@3.44.1
export CONTEXT_API_KEY=your-key
```

Save this as `compare.mjs`. It converts one file both ways:

```js
import { readFile } from "node:fs/promises";
import { contextDevConverter, convert } from "@clockgrove/groveconvert";

const bytes = await readFile("report.pdf");
const context = contextDevConverter({ keyEnv: "CONTEXT_API_KEY" });

const local = await convert(bytes);
const hosted = await convert(bytes, { converters: [context], converter: "context-dev" });

for (const doc of [local, hosted]) {
  console.log(doc.producer.converter, "left the machine:", doc.producer.leavesMachine);
  console.log(doc.markdown);
}
```

|                | Local (default)                      | Context.dev                   |
| -------------- | ------------------------------------ | ----------------------------- |
| File goes to   | Nowhere                              | Context.dev, under its terms  |
| Needs          | Nothing more                         | An account, a key and its SDK |
| Reads          | Every type in the table above        | PDF, DOCX, PPTX, XLSX         |
| OCR            | Tesseract, English by default        | The service's own, for PDFs   |
| Source anchors | Page and position, slide, cells      | None                          |
| Better at      | Digital files, and citing the source | Scans with columns or tables  |

A hosted converter runs only when you name it. The others are Azure Document Intelligence, Azure Content Understanding, Google Document AI, Amazon Textract, Jina Reader, Mistral OCR, Reducto and vision models. [docs/hosted.md](docs/hosted.md) compares them and covers keys, retention, prices and caching.

## Untrusted input

Every conversion runs in its own worker thread. By default it is bounded to 100 MiB of input, 512 MiB after inflating a zip container, 10,000 pages, 60 seconds and a 1024 MiB heap; pass `limits` to change any bound for one call. Running out of memory or time ends the worker, not your process. Encrypted files, zip entries with `..` paths and SVGs that reference outside files are refused before any parser runs. Macros and scripts never run, and external references are never fetched. [docs/api.md](docs/api.md#limits) says how each limit applies.

## Go further

- **Handle errors:** [docs/api.md](docs/api.md#errors) lists each `ConvertError` code and its details.
- **See what can run here:** `available()` and `describe()` list the converters on this machine and which one each type gets. See [docs/api.md](docs/api.md#available-and-describe).
- **Add your own converter:** pass an object with an `id`, the types it `accepts` and a `convert` function. See [docs/recipes.md](docs/recipes.md#add-your-own-converter).

## Agent skills

`npx skills add clockgrove/groveconvert` installs three skills, in the open `SKILL.md` format, for an agent that writes code with this package:

- [groveconvert](skills/groveconvert/SKILL.md): convert files, act on warnings and errors, chunk and cite.
- [groveconvert-hosted](skills/groveconvert-hosted/SKILL.md): choose and call a hosted service, with consent, retention, cost and cache.
- [groveconvert-custom-converter](skills/groveconvert-custom-converter/SKILL.md): write and check your own converter.

The npm package carries the same folder, so the skills in `node_modules/@clockgrove/groveconvert/skills` match your version.

## Docs

- [docs/cli.md](docs/cli.md): the command and the MCP server.
- [docs/api.md](docs/api.md): `convert`, `estimate`, every option, limit and error.
- [docs/formats.md](docs/formats.md): each format's engine, anchors, metadata, warnings, licence and size.
- [docs/format.md](docs/format.md): every field of the document, and its JSON Schema.
- [docs/hosted.md](docs/hosted.md): the hosted converters.
- [docs/recipes.md](docs/recipes.md): streams, validation, search, assets, your own converter.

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

## Version and license

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Stable: the public API and the document format change only in a major version. Node 26 or later, ESM. [MIT](LICENSE).
