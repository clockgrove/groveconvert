# GroveConvert

[![npm](https://img.shields.io/npm/v/@clockgrove/groveconvert)](https://www.npmjs.com/package/@clockgrove/groveconvert)
[![CI](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml/badge.svg)](https://github.com/clockgrove/groveconvert/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

GroveConvert turns a file into one JSON document: its text as Markdown, its metadata, and anchors that tie each range of that Markdown to a page, section, time range, cell range, slide or HTML fragment in the source. Search indexes, retrieval pipelines and agent tools read that one shape for every format, and can cite the exact place behind a hit.

- **Local.** Every built-in converter runs in this process, in pure JavaScript and WebAssembly. Nothing goes over the network, unless you allow OCR data downloads with `ocr.allowDownloads`.
- **Hosted only when named.** `mistralOcrConverter` and `visionConverter` send a file to a service. They run only when you pass them in `converters` and name them in `converter`; see [docs/api.md](docs/api.md#hosted-converters).
- **Bounded.** Each conversion runs in a worker thread with limits on bytes, pages, inflated size, memory and time.
- **Checkable.** The output has TypeScript types and a JSON Schema.

**Status:** 0.x, pre-1.0. The API and format may change in any 0.x release.

## Install

Requires Node 26 or later, because Node 24's V8 cannot compile the PDF engine. The package is ESM.

```sh
npm install @clockgrove/groveconvert
```

Pure JavaScript and WebAssembly: no native code and no install scripts. The default install is about 30.2 MB in 131 packages. A test measures this from the packed tarball.

Two optional peers add the LiteParse converters, both pinned to 2.26.0 exactly:

```sh
npm install --save-exact @llamaindex/liteparse-wasm@2.26.0   # WebAssembly, no OCR, no assets
npm install --save-exact @llamaindex/liteparse@2.26.0        # native Node-API, prebuilt binaries per platform
```

See [Optional peers](#optional-peers).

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

## Formats

The type comes from the file's bytes. The file name only tells text formats apart.

| Format                               | Anchors                                                |
| ------------------------------------ | ------------------------------------------------------ |
| PDF                                  | `{ page }`; with LiteParse, `{ page, bbox }` per block |
| DOCX, DOCM, ODT, RTF, EPUB           | `{ section }`                                          |
| PPTX, PPTM, ODP                      | `{ slide }`                                            |
| XLSX, XLSM, XLSB, ODS                | `{ sheet, range }`                                     |
| CSV, TSV                             | `{ sheet, range }`                                     |
| HTML                                 | `{ section }`, `{ fragment }`                          |
| Markdown                             | `{ section }`                                          |
| EML, MSG                             | `{ section }`; attachments become `children`           |
| WebVTT, SRT                          | `{ startS, endS }`                                     |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | `{ page, bbox }`; LiteParse peers only                 |

Legacy binary Office files (`.doc`, `.xls`, `.ppt`), plain text and every other type fail with `unsupported_media`. [docs/formats.md](docs/formats.md) lists each format's metadata and warnings.

## Optional peers

`available()` returns `{ converters, missing }`: the ids of the default converters that can run here, and each peer that is absent, not at the pinned version or failing to load, with `name`, `version`, `install`, `converter`, `found` (the installed version, when it differs) and `error` (why an installed peer failed to load). `describe()` returns each media type with `converter` (what `convert()` picks) and `candidates` (every converter that accepts it).

```ts
import { available, describe } from "@clockgrove/groveconvert";

const { missing } = await available();
// [{ name: "@llamaindex/liteparse", version: "2.26.0", install: "npm install --save-exact @llamaindex/liteparse@2.26.0", converter: "liteparse" }, ...]
const routes = await describe();
// [{ mediaType: "application/pdf", converter: "pdf", candidates: ["liteparse", "liteparse-wasm", "pdf"] }, ...]
```

**LiteParse.** For PDF the preference order is `liteparse`, `liteparse-wasm`, `pdf`; `converter: "pdf"` picks the text-layer engine. Images are converted by the LiteParse peers only; they are detected from their bytes, SVG from its text or a `.svg` name. An SVG with a reference that leaves the file (a path or URL in `href` or `url()`, `@import`, an entity) is refused with `input_refused`, `reason: "external_reference"`, before LiteParse sees it. A LiteParse `bbox` is `[x0, y0, x1, y1]` in PDF points, top-left origin. The native peer adds page screenshots (`page-<n>.png`, anchor `{ page }`) and embedded images (anchor `{ page, bbox }`) as assets, listed by byte length and sha256 like every asset, each with its `anchor` id. The wasm peer has no OCR and no assets. A page that fails becomes a `page_failed` warning. `estimate()` adds `pagesNeedingOcr` when the converter can tell (the LiteParse converters).

**OCR.** The `ocr` option, `{ tessdataPath, language, allowDownloads }`, applies only to the native LiteParse peer, with Tesseract. OCR data loads only from `tessdataPath`: each `<lang>.traineddata` must exist there, else the call fails with `unavailable`. With `allowDownloads: ["tessdata"]`, LiteParse downloads the data instead; this is the only network access, and only when named. Without `ocr`, no OCR data is loaded or fetched, and pages without text get the warning `needs_ocr`.

## Errors

`convert` and `estimate` throw `ConvertError`, with a `code` and a `details` object:

| Code                | When                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `unsupported_media` | No converter handles the detected type                                                                             |
| `input_refused`     | The input is encrypted, unsafe, or passes a limit, or a `limits` value is invalid; `details.limit` names the limit |
| `convert_failed`    | The parser failed on malformed input                                                                               |
| `converter_missing` | The converter named in `converter` is not registered or does not accept the type                                   |
| `unavailable`       | The converter cannot run here                                                                                      |
| `hosted_not_named`  | Only a converter that leaves the machine handles the type, and you did not name it                                 |

A sheet, slide or attachment that fails does not fail the call. It becomes an entry in `warnings`.

## Docs

| Doc                                | Read it to                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- |
| [docs/api.md](docs/api.md)         | Look up `convert`, `estimate`, every option and limit with its default, errors and the worker. |
| [docs/formats.md](docs/formats.md) | See how each format is detected, and the anchors, metadata and warnings it produces.           |
| [docs/format.md](docs/format.md)   | Look up every field of the canonical document and what its JSON Schema checks.                 |
| [docs/recipes.md](docs/recipes.md) | Handle errors, convert streams, validate output, cite a hit, add your own converter.           |

## Real-world corpus

`corpus/manifest.json` lists real files from open projects, each pinned to a commit with its open licence, sha256 and size, plus what converting it must produce. `pnpm corpus` downloads the files on demand into a cache outside the repository (`GROVECONVERT_CORPUS_CACHE`, else `$XDG_CACHE_HOME/groveconvert/corpus`, else `~/.cache/groveconvert/corpus`), verifies each sha256, converts each locally and checks it against its expectation: no crash or hang, valid against the JSON Schema, expected text and phrases, anchors inside the document, or the expected typed error. A file only LiteParse converts (an image) states both outcomes: `expect` without a LiteParse peer, `expectWithPeer` when either peer is installed, and the run checks the one that matches what `available()` finds, so it passes with or without the peers. It lists every file that misses with the reason. `--timeout <ms>` sets the default time limit (a file's own `timeoutMs` wins) and `--only <id>` (repeatable) runs chosen files. Exit code 0 means every file met its expectation, 1 that some missed, 2 a bad manifest, argument or cache directory. The release suite runs it; per-change CI does not.

```sh
corepack pnpm corpus
```

## License

MIT. See [LICENSE](LICENSE).
