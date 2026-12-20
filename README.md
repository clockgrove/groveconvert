# groveconvert

Turn any file into canonical markdown and metadata for search and agents: local converters first, tools on your PATH and hosted OCR only when you name them.

## Install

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

## Usage

```ts
import { convert, estimate } from "@clockgrove/groveconvert";

const size = await estimate(bytes, { name: "report.pdf" });
// { mediaType: "application/pdf", bytes: 48213, pages: 12, pagesExact: true }

const doc = await convert(bytes, { name: "report.pdf" });
console.log(doc.markdown, doc.anchors, doc.segments);
```

`convert(input, options)` returns a `CanonicalDocument`. `input` is a `Uint8Array`, an `ArrayBuffer`, a web `ReadableStream` or any async iterable of bytes, such as a Node stream.

| Option       | Meaning                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------- |
| `name`       | File name; its extension is a detection hint for text formats                                      |
| `hints`      | `{ mediaType, encoding, language }`; `language` fills `metadata.language` when the file names none |
| `limits`     | Partial override of the [limits](#limits)                                                          |
| `converter`  | Name one converter to use; required for a converter that leaves the machine                        |
| `converters` | Extra converters to register; one of these, when selected, runs in the calling thread              |
| `ocr`        | `{ tessdataPath, language, allowDownloads }`; see below                                            |

`ocr` applies only to the native LiteParse peer, with Tesseract. OCR data loads only from `tessdataPath`: each `<lang>.traineddata` must exist there, else the call fails with `unavailable`. With `allowDownloads: ["tessdata"]`, LiteParse downloads the data instead. Without `ocr`, no OCR data is loaded or fetched, and pages without text get the warning `needs_ocr`.

`estimate(input, options)` takes the same options, runs in a worker thread like `convert()` after the same zip pre-scan, and returns `{ mediaType, bytes, pages, pagesExact }`; `pagesExact` is false when the page count is a size-based guess. When the converter can tell (the LiteParse converters), it adds `pagesNeedingOcr`.

## Formats

| Format                               | Package                                                              | Anchors                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| PDF                                  | `@firecrawl/pdf-inspector-wasm`; LiteParse when a peer is installed  | `{ page }`; with LiteParse `{ page, bbox }` per block; warning `needs_ocr` for scanned pages |
| DOCX, DOCM, ODT, RTF, EPUB           | `@firecrawl/anydoc-wasm`                                             | `{ section }`                                                                                |
| PPTX, PPTM, ODP                      | `@firecrawl/anydoc-wasm`                                             | `{ slide }`                                                                                  |
| ODS, XLSB                            | `@firecrawl/anydoc-wasm`                                             | `{ sheet, range }`                                                                           |
| XLSX, XLSM                           | `read-excel-file`                                                    | `{ sheet, range }`                                                                           |
| CSV, TSV                             | `papaparse`                                                          | `{ sheet, range }`                                                                           |
| HTML                                 | `hast-util-from-html`, `hast-util-to-mdast`                          | `{ section }`, `{ fragment }`                                                                |
| Markdown                             | `mdast-util-from-markdown` with GFM, math, YAML frontmatter (`yaml`) | `{ section }`                                                                                |
| EML                                  | `postal-mime`                                                        | attachments become `children`                                                                |
| MSG                                  | `@kenjiuno/msgreader`, RTF bodies via `rtf-stream-parser`            | attachments become `children`                                                                |
| VTT, SRT                             | `media-captions`                                                     | `{ startS, endS }`                                                                           |
| PNG, JPEG, TIFF, WebP, BMP, GIF, SVG | LiteParse peers only                                                 | `{ page, bbox }`                                                                             |

**Detection.** The media type comes from the bytes: `file-type` first, then each format's own check. Images are detected from their bytes, SVG from its text or a `.svg` name. The file extension and `hints.mediaType` count only for text formats. Legacy `.doc`, `.xls` and `.ppt` and unknown types fail with `unsupported_media`.

**LiteParse.** For PDF the preference order is `liteparse`, `liteparse-wasm`, `pdf`; `converter: "pdf"` picks the text-layer engine. Images are converted by the LiteParse peers only. The native peer adds page screenshots (`page-<n>.png`, anchor `{ page }`) and embedded images (anchor `{ page, bbox }`) as assets, listed by byte length and sha256 like every asset. The wasm peer has no OCR and no assets. A page that fails becomes a `page_failed` warning.

**Markdown output.** One serializer, `mdast-util-to-markdown` with GFM and math, with fixed options: `-` bullets, `*` emphasis, fenced code, ATX headings. Each segment maps an anchored block to UTF-16 offsets in the markdown.

## Converters and registry

A `Converter` has `id`, `revision`, `accepts` (media types), `leavesMachine`, `paid`, `deterministic`, `available()`, `estimate()` and `convert()`. A `Registry` holds converters; `defaultRegistry()` returns the built-in ones. Local converters are tried first. A converter that leaves the machine runs only when you name it with `converter`; otherwise the call fails with `hosted_not_named`.

## Optional peers

`available()` returns `{ converters, missing }`: the ids of the default converters that can run here, and each peer that is absent or not at the pinned version, with `name`, `version`, `install`, `converter` and `found` (the installed version, when it differs). `describe()` returns each media type with `converter` (what `convert()` picks) and `candidates` (every converter that accepts it).

```ts
import { available, describe } from "@clockgrove/groveconvert";

const { missing } = await available();
// [{ name: "@llamaindex/liteparse", version: "2.26.0", install: "npm install --save-exact @llamaindex/liteparse@2.26.0", converter: "liteparse" }, ...]
const routes = await describe();
// [{ mediaType: "application/pdf", converter: "pdf", candidates: ["liteparse", "liteparse-wasm", "pdf"] }, ...]
```

## Errors

`convert` throws `ConvertError` with a `code` and `details`:

| Code                | When                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `unsupported_media` | No converter accepts the type; `details.mediaType`                                          |
| `converter_missing` | The named converter is not registered                                                       |
| `input_refused`     | Encrypted (`details.reason: "encrypted"`) or over a limit (`details.limit` names the limit) |
| `hosted_not_named`  | Only a converter that leaves the machine could convert, and it was not named                |
| `convert_failed`    | The parser failed on malformed input                                                        |
| `unavailable`       | The converter cannot run here                                                               |

A failure of one page, sheet or attachment is not an error: it becomes an entry in `warnings`.

## Limits

| Limit                | Default               | Bounds                                 |
| -------------------- | --------------------- | -------------------------------------- |
| `maxBytes`           | 104 857 600 (100 MiB) | Input size                             |
| `maxZipEntries`      | 10 000                | Entries in a zip container             |
| `maxInflatedBytes`   | 536 870 912 (512 MiB) | Total size after inflating a container |
| `maxAttachmentDepth` | 3                     | Attachments inside attachments         |
| `maxPages`           | 10 000                | Counted pages, slides or sheets        |
| `timeoutMs`          | 60 000                | Conversion time                        |
| `maxMemoryMb`        | 1 024                 | Memory for a conversion                |

Each conversion and estimate runs in a worker thread with these resource limits and is terminated at the timeout; only a converter of your own passed in `converters`, once selected, runs in the calling thread under the same timeout. An input whose counted pages exceed `maxPages` is refused before it is converted. Zip containers are scanned before parsing for entry count, really inflated size, path traversal and encryption.

## Safety

- No network connection on any default path. OCR data is fetched only when named in `allowDownloads`.
- Scripts and hidden HTML text are removed.
- Macros never run.
- External references are never fetched.
- PDF JavaScript never runs.

## Canonical document

The package exports the TypeScript types (`CanonicalDocument`, `Anchor`, ...) and `canonicalDocumentSchema`, a JSON Schema (draft 2020-12).

```ts
import { canonicalDocumentSchema, type CanonicalDocument } from "@clockgrove/groveconvert";
```

| Field        | Contents                                                                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `markdown`   | CommonMark + GFM string                                                                                                                        |
| `metadata`   | `mediaType` (required); optional `title`, `authors`, `language` (BCP 47), `created`/`modified` (RFC 3339 date-time), `pageCount`, `properties` |
| `children[]` | Embedded documents, such as email attachments, each a canonical document                                                                       |
| `anchors[]`  | Locations in the source, see below                                                                                                             |
| `segments[]` | `start`, `end`: UTF-16 code-unit offsets into `markdown`, end exclusive; `anchors`: anchor ids                                                 |
| `assets[]`   | `id`, `name`, `mediaType`, optional `byteLength`, `sha256` (lowercase hex), `anchor` (anchor id)                                               |
| `warnings[]` | `code`, `message`, optional `anchor` (anchor id)                                                                                               |
| `producer`   | `name`, `version`, `converter`                                                                                                                 |

`metadata.properties` holds source-specific metadata: frontmatter keys, email headers.

Every anchor has an `id` plus exactly one of:

- `{ page, bbox? }`: `page` is at least 1, `bbox` is `[x0, y0, x1, y1]` in PDF points, top-left origin
- `{ section }`
- `{ startS, endS }`: seconds
- `{ sheet, range }`: `range` in A1 notation
- `{ slide }`: at least 1
- `{ fragment }`

Every object is closed (no extra keys). The schema does not check cross-references: anchor ids, offsets within `markdown`, and `endS >= startS`.

## License

MIT. See [LICENSE](LICENSE).
