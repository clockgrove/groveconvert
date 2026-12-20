# API

Every export comes from `@clockgrove/groveconvert`. The package is ESM and needs Node 26 or later.

- [convert](#convert)
- [estimate](#estimate)
- [Options](#options)
- [Limits](#limits)
- [Isolation](#isolation)
- [Detection](#detection)
- [Errors](#errors)
- [Converters and the registry](#converters-and-the-registry)
- [available and describe](#available-and-describe)
- [Other exports](#other-exports)

## convert

```ts
convert(input: ConvertInput, options?: ConvertOptions): Promise<CanonicalDocument>
```

Detects the file's type, picks a converter and returns a [canonical document](format.md).

`input` is one of:

- a `Uint8Array` or an `ArrayBuffer`;
- a web `ReadableStream<Uint8Array>`;
- any async iterable of `Uint8Array`, such as a Node `fs.createReadStream()`.

The whole input is read into memory first. A stream is cancelled as soon as it passes `maxBytes`, so an oversize input is never read in full.

The input is copied before conversion. Your buffer is never changed or detached.

With `assets: true` it resolves to the document and the bytes of its assets:

```ts
convert(input: ConvertInput, options: ConvertAssetsOptions): Promise<DocumentWithAssets>

interface DocumentWithAssets {
  document: CanonicalDocument;
  assets: Map<string, Uint8Array>; // sha256 -> bytes
}
```

`ConvertAssetsOptions` is `ConvertOptions` plus `assets: true`. Without `assets: true`, `convert` resolves to the bare `CanonicalDocument` and keeps no asset bytes.

The keys are 64 lowercase hex characters, the `sha256` listed on each asset. The map covers the assets of the document and of its `children`, the converted email attachments. Assets with the same hash share one entry. An asset with no `sha256`, or whose converter returned no bytes, has no entry. The pipeline checks each entry's SHA-256 against the listed `sha256` before returning it. The [recipe](recipes.md#save-a-documents-assets) saves them to disk.

The document format is unchanged: the bytes travel beside the document, not in it.

## estimate

```ts
estimate(input: ConvertInput, options?: ConvertOptions): Promise<Estimate>
```

Reports size and page count without converting. It takes the same input and options as `convert`, runs the same detection and zip checks, and runs in a worker the same way.

```ts
interface Estimate {
  mediaType: string; // the detected type
  bytes: number; // input size
  pages: number; // pages, slides or sheets
  pagesExact: boolean;
  pagesNeedingOcr?: number; // pages with no usable text layer, when the converter can tell
  calls?: number; // requests a hosted service would receive; absent for local converters
  price?: { usd: number; source: string; read: string } | "unknown"; // hosted converters only
}
```

`pagesExact` is true when the converter counted the pages: PDF, images, XLSX, XLSM, and the Office and OpenDocument formats whose package declares a count. Otherwise `pages` is a guess from the size, and `pagesExact` is false. `pagesNeedingOcr` is set by the LiteParse converters, from LiteParse's own page check; the `pdf` converter leaves it out. `calls` and `price` are set only by converters that leave the machine. `price` comes from a checked-in table that records the vendor page (`source`) and the date it was read (`read`); it is `"unknown"` when no such page was read.

## Options

`convert` and `estimate` take the same options. All are optional. `estimate` ignores `assets`.

| Option       | Type              | Meaning                                                                                              |
| ------------ | ----------------- | ---------------------------------------------------------------------------------------------------- |
| `name`       | `string`          | The file name. Its extension tells text formats apart. CSV and TSV use its stem as the sheet name.   |
| `hints`      | `Hints`           | See below.                                                                                           |
| `limits`     | `Partial<Limits>` | Overrides of the [limits](#limits). Keys you leave out keep their defaults.                          |
| `converter`  | `string`          | The id of the one converter to use. Required for a converter that leaves the machine.                |
| `converters` | `Converter[]`     | Your own converters, registered after the built-ins. See [Converters](#converters-and-the-registry). |
| `ocr`        | `OcrOptions`      | Where OCR data may come from. See [OCR](#ocr).                                                       |
| `assets`     | `true`            | `convert` only. Returns the bytes of the assets with the document. See [convert](#convert).          |

`Hints`:

| Hint        | Effect                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| `mediaType` | Picks among text formats when the name has no known extension. Ignored for binary formats. |
| `encoding`  | Text encoding of a text file, such as `windows-1252`. A byte order mark still wins.        |
| `language`  | A BCP 47 tag. Fills `metadata.language` when the file names no language.                   |

Without an `encoding` hint, text is read as UTF-8 if it decodes cleanly, and otherwise in the legacy encoding that `chardet` (ICU's detector) ranks first, or windows-1252 when it names none the Encoding Standard decodes. HTML first follows a `<meta>` charset in its first 1024 bytes, unless it declares UTF-8 and the bytes are not UTF-8.

### OCR

`OcrOptions` applies only to the native LiteParse converter (`liteparse`), which runs Tesseract. Without `ocr`, no OCR data is loaded or downloaded, and a page with no text layer gets the warning `needs_ocr`.

| Field            | Type       | Meaning                                                                                                                                             |
| ---------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessdataPath`   | `string`   | Directory with Tesseract `<language>.traineddata` files. Each language's file must exist there, else the call fails with `unavailable`.             |
| `language`       | `string`   | Tesseract language codes joined by `+`, such as `eng+deu`. Default `eng`.                                                                           |
| `allowDownloads` | `string[]` | Downloads you allow by name. `"tessdata"` lets LiteParse fetch the data for `language` when no `tessdataPath` is given. Nothing else is downloaded. |

```ts
await convert(scan, { ocr: { tessdataPath: "/opt/tessdata", language: "eng" } });
await convert(scan, { ocr: { allowDownloads: ["tessdata"] } }); // the one network access, named by you
```

## Limits

Input is untrusted, so every conversion is bounded. Pass `limits` to change a bound for one call.

| Limit                | Default             | Bounds                                                                            |
| -------------------- | ------------------- | --------------------------------------------------------------------------------- |
| `maxBytes`           | 104857600 (100 MiB) | Input size. Also each attachment's size.                                          |
| `maxZipEntries`      | 10000               | Entries in a zip container (Office Open XML, OpenDocument, EPUB).                 |
| `maxInflatedBytes`   | 536870912 (512 MiB) | Total size after inflating a container, and total size of an email's attachments. |
| `maxAttachmentDepth` | 3                   | Attachments inside attachments. The top-level file is depth 0.                    |
| `maxPages`           | 10000               | Counted pages, slides or sheets.                                                  |
| `timeoutMs`          | 60000               | Time for one call, in milliseconds.                                               |
| `maxMemoryMb`        | 1024                | Heap for the worker, in MiB.                                                      |

`defaultLimits` exports these values, frozen.

Each value must be a non-negative integer; `timeoutMs` and `maxMemoryMb` must be positive. Any other value fails the call with `input_refused`, `details.limit` naming the limit and `details.reason: "invalid_limit"`, before the input is read.

How each limit applies:

- `maxBytes` is checked while the input is read.
- `maxZipEntries` and `maxInflatedBytes` are checked by scanning the zip directory before any parser runs. The scan also refuses encrypted entries and entry paths that contain `..`. Inflated size is measured, not taken from the headers.
- `maxPages` is checked only when the page count is exact (`pagesExact`). A guess never refuses a file.
- `maxAttachmentDepth` is not an error. An email at the limit keeps its attachments in `assets` but does not convert them, and gets a `max_attachment_depth` warning.
- With `assets: true`, `maxBytes` also bounds each returned asset, and `maxInflatedBytes` bounds the bytes returned in total, document and children. An asset past either is not an error. It is left out of the map, stays listed in `document.assets`, and the document that lists it gets an `asset_over_limit` warning. The warning appears only when the caller asked for assets.

## Isolation

Each `convert` and `estimate` call runs in its own worker thread.

- The worker's heap is capped at `maxMemoryMb`. Running out of memory fails the call with `input_refused` and `details.limit: "maxMemoryMb"`.
- The worker is terminated at `timeoutMs`. The call fails with `input_refused` and `details.limit: "timeoutMs"`.
- A crash in a parser ends the worker, not your process. The call fails with `convert_failed`.

One case runs in the calling thread: when the selected converter is one you passed in `converters`. A function cannot cross a thread boundary. The timeout still applies, but the work is abandoned, not killed, and the memory cap does not apply.

No built-in converter opens a network connection, runs a macro or script, or fetches an external reference. The one exception is a Tesseract data download you allow with `ocr.allowDownloads`.

## Detection

The media type comes from the bytes. The file name and `hints.mediaType` matter only for text formats.

1. PDF, RTF, PNG, JPEG, TIFF, WebP, BMP and GIF by their signatures.
2. Compound binary files (the legacy Office container): Outlook `.msg` is accepted. Legacy Word, Excel and PowerPoint fail with `unsupported_media` and `details.mediaType` set to `application/msword`, `application/vnd.ms-excel` or `application/vnd.ms-powerpoint`.
3. Zip files by their entries: DOCX, DOCM, PPTX, PPTM, XLSX, XLSM, XLSB, ODT, ODS, ODP, EPUB. A macro-enabled file is told apart by its macro part. Any other zip fails with `unsupported_media`.
4. Text, by file extension first, then `hints.mediaType`, then the content (`WEBVTT`, an `<svg>` root after any XML prolog, comments or doctype, an HTML doctype, an SRT cue, email headers).

Anything else, including plain text and other image types, fails with `unsupported_media`. An image is detected even without a LiteParse peer; converting it then fails with `unavailable`, whose message and `details.reasons` name each peer and its install command. `details.mediaType` names the type that was found.

`detectMediaType(bytes, name?, hints?)` exports this step on its own.

## Errors

`convert` and `estimate` reject with `ConvertError` for every failure of the input or the converter:

```ts
class ConvertError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails; // { mediaType?, limit?, reason?, converter?, ... }
}
```

| Code                 | When                                                                                                                                                      | `details`                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported_media`  | The type is not supported, including legacy `.doc`, `.xls` and `.ppt`                                                                                     | `mediaType`                                                                                                                                               |
| `input_refused`      | The input is encrypted, holds a zip entry with a `..` path, is an SVG with an external reference, passes a limit, or a `limits` value is invalid          | `reason` (`"encrypted"`, `"path_traversal"`, `"external_reference"`) or `limit`; an invalid `limits` value has both `limit` and `reason: "invalid_limit"` |
| `convert_failed`     | The parser failed on malformed input, or every slide of a presentation failed                                                                             | `converter`, `mediaType`                                                                                                                                  |
| `converter_missing`  | No converter has the id in `converter`, or that converter does not accept the type                                                                        | `converter`, `mediaType`                                                                                                                                  |
| `unavailable`        | The chosen converter reports it cannot run here, such as a missing LiteParse peer, a peer that fails to load, or OCR data missing from `ocr.tessdataPath` | `converter` or `mediaType`; `reasons`, each converter's own explanation (a missing peer with its install command, or its load error)                      |
| `hosted_not_named`   | Only converters that leave the machine accept the type, and `converter` names none of them                                                                | `mediaType`, `hint` and `converters`: the hosted converters that accept the type, and how to name one                                                     |
| `credential_missing` | A hosted converter's key is not set in the environment variable named by its `keyEnv`; no request was made                                                | `converter`, `keyEnv` (the name, never the value)                                                                                                         |

`errorCodes` exports the codes as an array.

A failure inside one part of a file is a warning, not an error: a sheet that cannot be read, a slide that cannot be converted, an attachment that cannot be converted. [formats.md](formats.md) lists the warning codes.

## Converters and the registry

A `Converter` turns bytes of the media types it accepts into a Markdown tree with anchors:

| Member                | Meaning                                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | Stable name. Recorded in `producer.converter` as `id@revision`.                                                                              |
| `revision`            | Changes whenever the output for the same input may change.                                                                                   |
| `accepts`             | Media types it handles.                                                                                                                      |
| `leavesMachine`       | True when content is sent off this machine.                                                                                                  |
| `paid`                | True when using it costs money.                                                                                                              |
| `deterministic`       | True when the same input and revision always give the same output.                                                                           |
| `available()`         | Whether it can run here.                                                                                                                     |
| `unavailableReason()` | Optional. Why `available()` is false, such as a missing peer with its install command or a load error; it goes into the `unavailable` error. |
| `estimate(input)`     | Returns an `Estimate` without converting.                                                                                                    |
| `convert(input)`      | Returns a `ConverterResult`: an mdast tree, anchors, warnings, assets and optional metadata and children.                                    |

When `ConverterInput.keepAssets` is true, return the bytes of each listed asset in `ConverterResult.assetBytes`, a `Map<string, Uint8Array>` keyed by `sha256`. A converter that ignores `keepAssets` is allowed: its assets have no entry. The built-in `anydoc` (office and EPUB images) and `email` (attachments) converters return their bytes.

A converter returns a tree, not a string. Each top-level block carries its anchor ids in `data.anchors`. The package writes the Markdown with one serializer and fixed options (`-` bullets, `*` emphasis, fenced code, ATX headings) and computes the segments, so every converter's output has the same style and exact offsets. Adjacent blocks with the same anchors share one segment.

Selection, for the detected type:

1. With `converter` set, that converter is used. It must exist, accept the type and be available.
2. Otherwise the first available converter that stays on the machine is used, in registration order.
3. A converter that leaves the machine is never picked on its own. If only such converters accept the type, the call fails with `hosted_not_named`.

The built-in converters are all local, free and deterministic:

| Id               | Accepts                                                                                |
| ---------------- | -------------------------------------------------------------------------------------- |
| `markdown`       | Markdown                                                                               |
| `html`           | HTML                                                                                   |
| `csv`            | CSV, TSV                                                                               |
| `xlsx`           | XLSX, XLSM                                                                             |
| `captions`       | WebVTT, SRT                                                                            |
| `liteparse`      | PDF, PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, with `@llamaindex/liteparse` installed      |
| `liteparse-wasm` | PDF, PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, with `@llamaindex/liteparse-wasm` installed |
| `pdf`            | PDF                                                                                    |
| `anydoc`         | DOCX, DOCM, PPTX, PPTM, XLSB, ODT, ODS, ODP, RTF, EPUB                                 |
| `email`          | EML, MSG                                                                               |

The LiteParse converters are available only when their optional peer is installed at exactly `2.26.0`; see [formats.md](formats.md#pdf-and-images-with-liteparse). For PDF the order is `liteparse`, `liteparse-wasm`, `pdf`, so an installed peer is picked first; name `pdf` to keep the text-layer engine.

Your converters in `converters` come after the built-ins. So for a type a built-in accepts, yours runs only when you name it in `converter`. A converter can accept only types that [detection](#detection) returns. [recipes.md](recipes.md#add-your-own-converter) has a working example.

`defaultRegistry()` returns a `Registry` of the built-ins. `Registry` has `register(converter)`, `list()`, `get(id)` and `select(mediaType, named?)`, which applies the rules above.

## available and describe

```ts
available(): Promise<Availability>
describe(): Promise<MediaTypeRoute[]>
```

`available()` returns `{ converters, missing }`: the ids of the built-in converters that can run here, in registry order, and one `MissingPeer` per optional peer that cannot be used:

| Field       | Meaning                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `name`      | The package, such as `@llamaindex/liteparse`.                                                         |
| `version`   | The pinned version, `2.26.0`.                                                                         |
| `install`   | The command that installs it, such as `npm install --save-exact @llamaindex/liteparse@2.26.0`.        |
| `converter` | The converter it enables.                                                                             |
| `found`     | The installed version, when it is not the pinned one.                                                 |
| `error`     | Why the pinned version, though installed, failed to load (no prebuilt binary for this platform, say). |

`describe()` returns, for each media type a built-in converter accepts, `{ mediaType, converter, candidates }`: `converter` is what `convert()` picks without a named converter (absent when none can run), and `candidates` lists every converter that accepts the type, in order.

```ts
const { missing } = await available();
// [{ name: "@llamaindex/liteparse-wasm", version: "2.26.0", install: "npm install --save-exact @llamaindex/liteparse-wasm@2.26.0", converter: "liteparse-wasm" }]
const routes = await describe();
// [{ mediaType: "application/pdf", converter: "liteparse", candidates: ["liteparse", "liteparse-wasm", "pdf"] }, ...]
```

## Other exports

| Export                                                                                                                                                                                          | What it is                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canonicalDocumentSchema`                                                                                                                                                                       | The JSON Schema (draft 2020-12) of the output. See [format.md](format.md).                                                                                                                                                                                                                      |
| `serialize(tree)`                                                                                                                                                                               | Writes an mdast tree as Markdown and returns `{ markdown, segments }`.                                                                                                                                                                                                                          |
| `toMarkdownOptions`                                                                                                                                                                             | The fixed `mdast-util-to-markdown` options `serialize` uses.                                                                                                                                                                                                                                    |
| `AnchorBook`                                                                                                                                                                                    | Hands out anchor ids `a1`, `a2`, … and reuses the id of an identical anchor.                                                                                                                                                                                                                    |
| `markdownConverter`, `htmlConverter`, `csvConverter`, `xlsxConverter`, `captionsConverter`, `pdfConverter`, `anydocConverter`, `emailConverter`, `liteparseConverter`, `liteparseWasmConverter` | The built-in converters.                                                                                                                                                                                                                                                                        |
| Types                                                                                                                                                                                           | `CanonicalDocument` and its parts, `Converter`, `ConverterInput`, `ConverterResult`, `Estimate`, `Hints`, `OcrOptions`, `ConvertInput`, `ConvertOptions`, `ConvertAssetsOptions`, `DocumentWithAssets`, `Limits`, `ErrorCode`, `ErrorDetails`, `Availability`, `MissingPeer`, `MediaTypeRoute`. |
