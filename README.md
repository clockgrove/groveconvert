# GroveConvert

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![Node](https://img.shields.io/node/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

GroveConvert turns a file into one JSON document: its text as Markdown, its metadata, and anchors that tie each range of that Markdown to a page, section, time range, cell range, slide or HTML fragment in the source. Search indexes, retrieval pipelines and agent tools read that one shape for every format, and can cite the exact place behind a hit.

- **Local.** Every built-in converter runs in this process, with no network access. Scanned PDFs and photos of printed text convert out of the box: OCR is on, in English, with its data in the install.
- **Hosted only when named.** `mistralOcrConverter` and `visionConverter` send a file to a service. They run only when you pass them in `converters` and name them in `converter`; see [What leaves the machine](#what-leaves-the-machine).
- **Bounded.** Each conversion runs in a worker thread with limits on bytes, pages, inflated size, memory and time.
- **Checkable.** The output has TypeScript types and a JSON Schema.

**Status:** 0.x, pre-1.0. The API and format may change in any 0.x release.

## Install

Requires Node 26 or later, because Node 24's V8 cannot compile the PDF engine. The package is ESM.

```sh
npm install @clockgrove/groveconvert
```

No install scripts and no native build. The default install is about 115.6 MB in 136 packages; most of it is LiteParse's prebuilt binary for your platform and the English OCR data. A test measures this from the packed tarball.

A scanned PDF (no text layer) and an image of printed text convert to Markdown after this one command, with no option, no extra package and no network. Only the hosted converters need optional peers; see [Converters](#converters).

## Quick start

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

The frontmatter became metadata. Each segment is a range of the Markdown with the anchors it came from. Point the same script at a PDF and the anchors are pages; at a spreadsheet, sheets and cell ranges.

## The document format

`convert` returns one canonical document, a JSON object with seven fields:

| Field      | Holds                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `markdown` | The text, as CommonMark with GFM extensions.                                                                                                |
| `metadata` | `mediaType`, and when the file has them `title`, `authors`, `language`, dates and more.                                                     |
| `anchors`  | Places in the source: a page, section, time range, cell range, slide or HTML fragment. Each has an `id`.                                    |
| `segments` | Ranges `[start, end)` of `markdown`, each listing the anchor ids it came from.                                                              |
| `assets`   | Embedded files and page images, listed by byte length and sha256. The bytes come back only with `assets: true`.                             |
| `warnings` | What was skipped or guessed, each with a `code` and a `message`.                                                                            |
| `producer` | The package and version, the converter and its revision, whether content left the machine and, for a hosted converter, the retention terms. |

An email also carries `children`: one full document per attachment. Save this as `dump.mjs`:

```js
import { readFile } from "node:fs/promises";
import { convert } from "@clockgrove/groveconvert";

const name = process.argv[2];
const doc = await convert(await readFile(name), { name });
console.log(JSON.stringify(doc, null, 2));
```

For `notes.md` it prints:

```console
$ node dump.mjs notes.md
{
  "markdown": "# Install\n\nRun `npm install`.\n\n# Usage\n\nCall `convert()` on the file's bytes.\n",
  "metadata": {
    "mediaType": "text/markdown",
    "title": "Release notes",
    "authors": [
      "Ada Lovelace"
    ]
  },
  "anchors": [
    {
      "id": "a1",
      "section": "Install"
    },
    {
      "id": "a2",
      "section": "Usage"
    }
  ],
  "segments": [
    {
      "start": 0,
      "end": 29,
      "anchors": [
        "a1"
      ]
    },
    {
      "start": 31,
      "end": 77,
      "anchors": [
        "a2"
      ]
    }
  ],
  "assets": [],
  "warnings": [],
  "producer": {
    "name": "@clockgrove/groveconvert",
    "version": "0.3.0",
    "converter": "markdown@1",
    "leavesMachine": false
  }
}
```

The package exports the format as TypeScript types (`CanonicalDocument`, `Anchor`, `Segment` and more) and as a JSON Schema, draft 2020-12, named `canonicalDocumentSchema`. Any validator can check a document that comes from a store, a queue or another tool. Install one with `date-time` support:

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

The schema checks shape, not meaning: it cannot tell that a segment ends inside the Markdown or that an anchor id exists. [docs/format.md](docs/format.md) lists every field, what the schema does not check and how to check it.

## Formats

The type comes from the file's bytes. The file name only tells text formats apart.

| Format                               | Anchors                                                 |
| ------------------------------------ | ------------------------------------------------------- |
| PDF                                  | `{ page }`; `{ page, bbox }` per block with `liteparse` |
| DOCX, DOCM, ODT, RTF, EPUB           | `{ section }`                                           |
| PPTX, PPTM, ODP                      | `{ slide }`                                             |
| XLSX, XLSM, XLSB, ODS                | `{ sheet, range }`                                      |
| CSV, TSV                             | `{ sheet, range }`                                      |
| HTML                                 | `{ section }`, `{ fragment }`                           |
| Markdown                             | `{ section }`                                           |
| EML, MSG                             | `{ section }`; attachments become `children`            |
| WebVTT, SRT                          | `{ startS, endS }`                                      |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | `{ page, bbox }`                                        |

Legacy binary Office files (`.doc`, `.xls`, `.ppt`), plain text and every other type fail with `unsupported_media`. [docs/formats.md](docs/formats.md) lists each format's metadata and warnings.

## Converters

One row per converter id. Every default converter is in the default install. A hosted converter needs the optional peer named in Built on, installed at the pinned version.

| Converter     | Kind    | Formats                                                | Built on                                                       | Licence                | Install size                                                                   |
| ------------- | ------- | ------------------------------------------------------ | -------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------ |
| `pdf`         | default | PDF                                                    | `@firecrawl/pdf-inspector-wasm`                                | MIT                    | 6.0 MB                                                                         |
| `anydoc`      | default | DOCX, DOCM, ODT, RTF, EPUB, PPTX, PPTM, ODP, XLSB, ODS | `@firecrawl/anydoc-wasm`                                       | MIT                    | 6.7 MB                                                                         |
| `xlsx`        | default | XLSX, XLSM                                             | `read-excel-file`                                              | MIT                    | 2.9 MB                                                                         |
| `csv`         | default | CSV, TSV                                               | `papaparse`, `chardet`                                         | MIT                    | 0.7 MB                                                                         |
| `html`        | default | HTML                                                   | `hast-util-from-html`, `hast-util-to-mdast`                    | MIT                    | 0.2 MB                                                                         |
| `markdown`    | default | Markdown                                               | `mdast-util-*`, `micromark-extension-*`, `yaml`                | MIT; ISC for `yaml`    | 1.2 MB                                                                         |
| `email`       | default | EML, MSG                                               | `postal-mime`, `@kenjiuno/msgreader`, `rtf-stream-parser`      | MIT-0; Apache-2.0; MIT | 1.8 MB                                                                         |
| `captions`    | default | WebVTT, SRT                                            | `media-captions`                                               | MIT                    | 0.2 MB                                                                         |
| `liteparse`   | default | PDF, images                                            | `@llamaindex/liteparse@2.26.0`, `@tesseract.js-data/eng@1.0.0` | Apache-2.0             | 85.1 MB: 71.2 MB LiteParse with the linux-x64 binary, 13.9 MB English OCR data |
| `mistral-ocr` | hosted  | PDF, PNG, JPEG, WebP, AVIF                             | `@mistralai/mistralai@4.2.0`                                   | Apache-2.0             | 44.0 MB                                                                        |
| `vision`      | hosted  | PDF, PNG, JPEG, WebP, GIF                              | `ai@7.1.15`, `@ai-sdk/openai-compatible@3.0.109`               | Apache-2.0             | 21.0 MB                                                                        |

Licence is the `license` field of each package. GroveConvert itself is MIT.

Install sizes are the bytes of the package files on disk. For a default converter that is its own packages, a part of the default install above: shared dependencies are counted once there. For a hosted SDK it is the whole `node_modules` of a fresh `npm install --ignore-scripts` of the pinned versions, measured on linux-x64, 2026-12-20. `liteparse` carries a prebuilt binary per platform, so its size depends on the platform.

### Optional peers

Only the hosted converters need a peer. Install it to add its converter. Each is pinned to the exact version:

```sh
npm install --save-exact @mistralai/mistralai@4.2.0          # for mistralOcrConverter
npm install --save-exact ai@7.1.15 @ai-sdk/openai-compatible@3.0.109   # for visionConverter
```

`available()` returns `{ converters, missing }`: the ids of the converters that can run here, and each peer or dependency that is absent, not at the pinned version or failing to load, with `name`, `version`, `install`, `converter`, `found` (the installed version, when it differs) and `error` (why an installed peer failed to load). `describe()` returns each media type with `converter` (what `convert()` picks), `candidates` (every converter that accepts it) and `hosted` (the ones that would send it away). Save this as `peers.mjs`:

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
markdown, html, csv, xlsx, captions, liteparse, pdf, anydoc, email
{
  mediaType: 'application/pdf',
  converter: 'liteparse',
  candidates: [ 'liteparse', 'pdf' ],
  hosted: []
}
```

**LiteParse.** It is a regular dependency, pinned exactly, with a prebuilt binary for the platform. If it cannot load here (no binary for the platform, say), `available().missing` names it with the load error, and PDF falls back to `pdf`. For PDF the preference order is `liteparse`, `pdf`; `converter: "pdf"` picks the text-layer engine. Images are converted by LiteParse only; they are detected from their bytes, SVG from its text or a `.svg` name. A LiteParse `bbox` is `[x0, y0, x1, y1]` in PDF points, top-left origin. It adds page screenshots (`page-<n>.png`, anchor `{ page }`) and embedded images (anchor `{ page, bbox }`) as assets. A page that fails becomes a `page_failed` warning. `estimate()` adds `pagesNeedingOcr` when the converter can tell (the LiteParse converter).

**OCR.** On by default, in English, with Tesseract inside LiteParse. The English data (`@tesseract.js-data/eng`, checked against a SHA-256 in the code) is decompressed once on first use into `<user cache>/groveconvert/tessdata/<sha256>/` (`XDG_CACHE_HOME`, else `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows, `~/.cache` elsewhere), or, when that cannot be written, into one fixed folder private to the user in the temporary directory (`groveconvert-tessdata-<uid>-<hash prefix>`), reused by every later conversion. Where neither can be written, conversion goes on with OCR off and a page with no text layer gets the warning `needs_ocr`. `estimate()` never prepares it. To read another language, put its `<code>.traineddata` files (from tesseract-ocr's `tessdata_best` or `tessdata_fast`) in a folder and pass `ocr: { tessdataPath: "/path", language: "deu" }`, or `"eng+deu"`. With `tessdataPath` every named language must be in that folder, else the call fails with `unavailable`; without it only `eng` is available and any other language fails with `unavailable` before parsing. A page that still has no text gets the warning `needs_ocr`.

## What leaves the machine

Built-in converters never open a connection, and LiteParse runs in this process. OCR data is read from local disk; nothing is downloaded at run time.

| What                                                     | When                                                                                   | Where it goes                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The file, for `mistral-ocr`                              | Only when `mistralOcrConverter(...)` is in `converters` and `converter: "mistral-ocr"` | The Mistral API, at the SDK's default URL or your `serverURL`. How long Mistral keeps it follows the terms of your Mistral account; its API has no per-request retention flag, so the converter needs `retention: "provider-terms"`.                                                   |
| Each page as an image, or the image itself, for `vision` | Only when `visionConverter(...)` is in `converters` and `converter: "vision"`          | `https://ai-gateway.vercel.sh/v1` for `route: "vercel-ai-gateway"`, `https://openrouter.ai/api/v1` for `route: "openrouter"`. With the default `retention: "zero"` each request asks for zero data retention; with `"provider-terms"` it does not, and the provider's own terms apply. |

A hosted converter is never picked for you. If only a hosted one accepts the type, the call fails with `hosted_not_named`. Its key is read at convert time from the environment variable you name in `keyEnv`; if that is unset or empty the call fails with `credential_missing` before any request, and the key never appears in an error. `retention` is `"zero"` or `"provider-terms"`, default `"zero"`; an invalid value fails at construction with `invalid_input`. A result converted this way has `producer.leavesMachine: true` and `producer.retention`, the terms that applied. Both are paid, so `estimate()` makes no request and reports `calls` and `price` first. Pass `fetch` to route or fake the requests. Save this as `hosted.mjs`, with `@mistralai/mistralai@4.2.0` installed (`npm install --save-exact @mistralai/mistralai@4.2.0`; without it `estimate()` fails with `unavailable`), a one-page scanned PDF as `scan.pdf` and `MISTRAL_API_KEY` unset:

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

No request was made. [docs/api.md](docs/api.md#hosted-converters) covers the options, the price table and caching.

## Limits and untrusted input

Input is untrusted, so every conversion is bounded. Pass `limits` to change a bound for one call:

| Limit                | Default             | Bounds                                                                            |
| -------------------- | ------------------- | --------------------------------------------------------------------------------- |
| `maxBytes`           | 104857600 (100 MiB) | Input size. Also each attachment's size.                                          |
| `maxZipEntries`      | 10000               | Entries in a zip container (Office Open XML, OpenDocument, EPUB).                 |
| `maxInflatedBytes`   | 536870912 (512 MiB) | Total size after inflating a container, and total size of an email's attachments. |
| `maxAttachmentDepth` | 3                   | Attachments inside attachments. The top-level file is depth 0.                    |
| `maxPages`           | 10000               | Counted pages, slides or sheets.                                                  |
| `timeoutMs`          | 60000               | Time for one call, in milliseconds.                                               |
| `maxMemoryMb`        | 1024                | Heap for the worker, in MiB.                                                      |

A call that passes a limit fails with `input_refused`, and `details.limit` names it. Each call runs in its own worker thread: running out of memory or time ends the worker, not your process, and a crash in a parser fails the call with `convert_failed`. A converter you pass in `converters` runs in the calling thread instead, under the timeout but without the memory cap.

Also refused with `input_refused`, before any parser runs: encrypted files and encrypted zip entries, entry paths that contain `..`, and a zip whose inflated size passes the limit (inflated size is measured, not read from the headers). Macros and scripts are never run. External references are never fetched, and an SVG with a reference that leaves the file (a path or URL in `href` or `url()`, `@import`, an entity) is refused with `reason: "external_reference"`. [docs/api.md](docs/api.md#limits) says how each limit applies.

## Errors

`convert` and `estimate` throw `ConvertError`, with a `code` and a `details` object:

| Code                 | When                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `unsupported_media`  | No converter handles the detected type                                                                             |
| `input_refused`      | The input is encrypted, unsafe, or passes a limit, or a `limits` value is invalid; `details.limit` names the limit |
| `convert_failed`     | The parser failed on malformed input                                                                               |
| `converter_missing`  | The converter named in `converter` is not registered or does not accept the type                                   |
| `unavailable`        | The converter cannot run here                                                                                      |
| `hosted_not_named`   | Only a converter that leaves the machine handles the type, and you did not name it                                 |
| `credential_missing` | A hosted converter's `keyEnv` variable is unset or empty                                                           |

A sheet, slide or attachment that fails does not fail the call. It becomes an entry in `warnings`.

## Write your own converter

A `Converter` is an object. Pass it in `converters`, and name it in `converter` when a built-in also accepts the type. It runs in the calling thread.

| Member                | Meaning                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `id`                  | Stable name, recorded in `producer.converter`.                                                        |
| `revision`            | Changes whenever the output for the same input may change.                                            |
| `accepts`             | The media types it handles.                                                                           |
| `leavesMachine`       | True when content leaves the machine.                                                                 |
| `paid`                | True when using it costs money.                                                                       |
| `deterministic`       | True when the same input and revision always give the same output. A converter that is not is cached. |
| `options`             | Optional. Settings that shape the output; never a credential.                                         |
| `available()`         | Whether it can run here.                                                                              |
| `unavailableReason()` | Optional. Why `available()` is false.                                                                 |
| `estimate(input)`     | Forecasts bytes and pages without converting.                                                         |
| `convert(input)`      | Returns `{ tree, anchors, warnings, assets }`, or throws `ConvertError`.                              |

`convert` returns an mdast tree whose top-level blocks carry anchor ids in `data.anchors`. The package writes the Markdown and the segments. This converter keeps a CSV file verbatim in a code block instead of a table. Save the input as `prices.csv`:

```csv
item,price
apple,1.20
pear,0.95
```

Save this as `mine.mts`:

```ts
import { readFile } from "node:fs/promises";
import { type Converter, convert } from "@clockgrove/groveconvert";

const csvVerbatim: Converter = {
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
    const code = { type: "code" as const, lang: "csv", value, data: { anchors: [anchor.id] } };
    return {
      tree: { type: "root", children: [code] },
      anchors: [anchor],
      warnings: [],
      assets: [],
    };
  },
};

const doc = await convert(await readFile("prices.csv"), {
  name: "prices.csv",
  converters: [csvVerbatim],
  converter: "csv-verbatim",
});
console.log(JSON.stringify(doc.markdown));
console.log(doc.segments, doc.producer.converter);
```

````console
$ node mine.mts
"```csv\nitem,price\napple,1.20\npear,0.95\n```\n"
[ { start: 0, end: 42, anchors: [ 'a1' ] } ] csv-verbatim@1
````

Add `@types/mdast` to type the tree. [docs/recipes.md](docs/recipes.md#add-your-own-converter) has more.

## Docs

| Doc                                | Read it to                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| [docs/api.md](docs/api.md)         | Look up `convert`, `estimate`, every option and limit with its default, errors and the worker. |
| [docs/formats.md](docs/formats.md) | See how each format is detected, and the anchors, metadata and warnings it produces.           |
| [docs/format.md](docs/format.md)   | Look up every field of the canonical document and what its JSON Schema checks.                 |
| [docs/recipes.md](docs/recipes.md) | Handle errors, convert streams, validate output, cite a hit, add your own converter.           |

## Real-world corpus

`corpus/manifest.json` lists real files from open projects, each pinned to a commit with its open licence, sha256 and size, plus what converting it must produce. `corepack pnpm corpus` downloads the files on demand into a cache outside the repository (`GROVECONVERT_CORPUS_CACHE`, else `$XDG_CACHE_HOME/groveconvert/corpus`, else `~/.cache/groveconvert/corpus`), verifies each sha256, converts each locally and checks it against its expectation: no crash or hang, valid against the JSON Schema, expected text and phrases, anchors inside the document, or the expected typed error. Scanned PDFs and images of printed text expect the words OCR reads from them. It lists every file that misses with the reason. `--timeout <ms>` sets the default time limit (a file's own `timeoutMs` wins) and `--only <id>` (repeatable) runs chosen files. Exit code 0 means every file met its expectation, 1 that some missed, 2 a bad manifest, argument or cache directory. The release suite runs it; per-change CI does not.

## License

MIT. See [LICENSE](LICENSE).
