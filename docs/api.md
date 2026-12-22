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
- [Hosted converters](#hosted-converters)
- [Chunks, outlines and citations](#chunks-outlines-and-citations)
- [Other exports](#other-exports)
- [Public declarations](#public-declarations)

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

`ConvertAssetsOptions` is `ConvertOptions` plus `assets: true`. Without `assets: true`, `convert` resolves to the bare `CanonicalDocument`, keeps no asset bytes and, for a PDF, lists no page screenshots.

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

`pagesExact` is true when the converter counted the pages: PDF, images (except TIFF on Azure), XLSX, XLSM, and the Office and OpenDocument formats whose package declares a count. Otherwise `pages` is an estimate (one for Office files sent to Context.dev or Jina Reader, usually based on size for local conversion), and `pagesExact` is false. `pagesNeedingOcr` is set by the LiteParse converters, from LiteParse's own page check; the `pdf` converter leaves it out. `calls` and `price` are set only by converters that leave the machine. `price` comes from a checked-in table that records the vendor page (`source`) and the date it was read (`read`); it is `"unknown"` when no such page was read.

## Options

`convert` and `estimate` take the same options. All are optional. `estimate` ignores `assets`.

| Option       | Type              | Meaning                                                                                                                                                          |
| ------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | `string`          | The file name. Its extension tells text formats apart. CSV and TSV use its stem as the sheet name.                                                               |
| `hints`      | `Hints`           | See below.                                                                                                                                                       |
| `limits`     | `Partial<Limits>` | Overrides of the [limits](#limits). Keys you leave out keep their defaults.                                                                                      |
| `converter`  | `string`          | The id of the one converter to use. Required for a converter that leaves the machine.                                                                            |
| `converters` | `Converter[]`     | Your own converters, registered after the built-ins. See [Converters](#converters-and-the-registry).                                                             |
| `ocr`        | `OcrOptions`      | Where OCR data may come from. See [OCR](#ocr).                                                                                                                   |
| `assets`     | `true`            | `convert` only. Returns the bytes of the assets with the document. See [convert](#convert).                                                                      |
| `cache`      | `ConversionCache` | Where results of non-deterministic converters are kept. Default: one in-memory cache per process. See [Hosted converters](#caching).                             |
| `force`      | `boolean`         | Runs a non-deterministic converter again even when the cache holds a result, and replaces it.                                                                    |
| `pages`      | `string`          | The pages, slides or sheets to convert, such as `"1-3,7,12-"`, counted from 1. See [Part of a file](#part-of-a-file).                                            |
| `signal`     | `AbortSignal`     | Cancels the call, which rejects at once with the signal's reason. The worker is ended as at [`timeoutMs`](#isolation); a request to a hosted service is stopped. |

`Hints`:

| Hint        | Effect                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| `mediaType` | Picks among text formats when the name has no known extension. Ignored for binary formats. |
| `encoding`  | Text encoding of a text file, such as `windows-1252`. A byte order mark still wins.        |
| `language`  | A BCP 47 tag. Fills `metadata.language` when the file names no language.                   |

Without an `encoding` hint, text is read as UTF-16 when its zero bytes show it to be, as UTF-8 if it decodes cleanly, and otherwise in the legacy encoding that `chardet` (ICU's detector) ranks first, or windows-1252 when it names none the Encoding Standard decodes. HTML first follows a `<meta>` charset in its first 1024 bytes, unless it declares UTF-8 and the bytes are not UTF-8.

### Part of a file

`pages: "1-3,7,12-"` converts those pages of a PDF or a multi-page TIFF, those slides of a PPTX, PPTM or ODP, or those sheets of a workbook in workbook order. An open end, as in `"12-"`, runs to the last page. Anchors keep the numbers of the whole file, `metadata.pageCount` stays its full count, and a `pages_selected` warning records what was converted. `maxPages` counts only the selected pages.

A selection that is malformed or selects nothing, a format with no pages, slides or sheets, such as DOCX, and a hosted converter that can only send the whole file all fail with `invalid_input` and `details.option: "pages"`. Of the hosted converters, `vision` takes `pages`.

### OCR

OCR is on by default, in English, with no option, peer or network: `OcrOptions` applies only to the LiteParse converter (`liteparse`), which runs Tesseract. The English data ships in the install (`@tesseract.js-data/eng`, checked against a SHA-256 in the code) and is decompressed once, on first OCR use, into `<user cache>/groveconvert/tessdata/<sha256>/` (`XDG_CACHE_HOME`, else `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows, `~/.cache` elsewhere), or, when that cannot be written, into one fixed folder private to the user in the temporary directory (`groveconvert-tessdata-<uid>-<hash prefix>`), reused by every later conversion. Where neither can be written, conversion goes on with OCR off and a page with no text layer gets the warning `needs_ocr`. `estimate()` never prepares it. A page that still has no text gets the warning `needs_ocr`.

| Field          | Type     | Meaning                                                                                                                                                                                               |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tessdataPath` | `string` | Directory with Tesseract `<language>.traineddata` files, such as from tesseract-ocr's `tessdata_best` or `tessdata_fast`. Every language named must be there, else the call fails with `unavailable`. |
| `language`     | `string` | Tesseract language codes joined by `+`, such as `eng+deu`. Default `eng`. Without `tessdataPath` only `eng` is available; any other fails with `unavailable` before parsing.                          |

```ts
await convert(scan); // English, no option
await convert(scan, { ocr: { tessdataPath: "/opt/tessdata", language: "eng+deu" } }); // needs eng.traineddata and deu.traineddata there
```

## Limits

Input is untrusted, so every conversion is bounded. Pass `limits` to change a bound for one call.

| Limit                | Default             | Bounds                                                                                    |
| -------------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| `maxBytes`           | 104857600 (100 MiB) | Input size. Also each attachment's size.                                                  |
| `maxZipEntries`      | 10000               | Entries in a zip container (Office Open XML, OpenDocument, EPUB) or an archive.           |
| `maxInflatedBytes`   | 536870912 (512 MiB) | Total size after inflating a container, and total size of an email's attachments.         |
| `maxAttachmentDepth` | 3                   | Attachments inside attachments, and files inside archives. The top-level file is depth 0. |
| `maxPages`           | 10000               | Counted pages, slides or sheets.                                                          |
| `timeoutMs`          | 60000               | Time for one call, in milliseconds.                                                       |
| `maxMemoryMb`        | 1024                | Memory for the call, in MiB.                                                              |

`defaultLimits` exports these values, frozen.

Each value must be a non-negative integer; `timeoutMs` and `maxMemoryMb` must be positive. Any other value fails the call with `input_refused`, `details.limit` naming the limit and `details.reason: "invalid_limit"`, before the input is read.

An input or option of the wrong type, such as a file path in place of its bytes, rejects with a `TypeError` that names it.

How each limit applies:

- `maxBytes` is checked while the input is read.
- `maxZipEntries` and `maxInflatedBytes` are checked by scanning the zip directory before any parser runs. The scan also refuses encrypted entries and entry paths that contain `..`. Inflated size is measured, not taken from the headers.
- `maxPages` is checked only when the page count is exact (`pagesExact`). A guess never refuses a file.
- `maxAttachmentDepth` is not an error. An email at the limit keeps its attachments in `assets` but does not convert them, and gets a `max_attachment_depth` warning.
- With `assets: true`, `maxBytes` also bounds each returned asset, and `maxInflatedBytes` bounds the bytes returned in total, document and children. An asset past either is not an error. It is left out of the map, stays listed in `document.assets`, and the document that lists it gets an `asset_over_limit` warning. The warning appears only when the caller asked for assets.

## Isolation

Each `convert` and `estimate` call runs in its own worker thread, used once. From the second call in a process on, the next worker is started ahead, so that a run of files does not wait for one each time; an unused one stops after 10 seconds and never keeps the process alive.

- The worker's JavaScript heap is capped at `maxMemoryMb`. LiteParse draws and reads pages in native memory, which a cap cannot stop, so its size is worked out first: an image that would take more than half of `maxMemoryMb` once decoded (at the default, about 59 megapixels) is refused, and pages too large to draw in the other half are drawn at a lower resolution. Running out of memory fails the call with `input_refused` and `details.limit: "maxMemoryMb"`.
- At `timeoutMs` the call fails with `input_refused` and `details.limit: "timeoutMs"`, and the worker is ended. A worker in the middle of a LiteParse call ends when that call returns, since stopping native code from outside can crash the process; until then it may still use a core and memory. It never keeps the process alive.
- A crash in a parser ends the worker, not your process. The call fails with `convert_failed`.

One case runs in the calling thread: when the selected converter is one you passed in `converters`. A function cannot cross a thread boundary. The timeout still applies, but the work is abandoned, not killed, and the memory cap does not apply.

No built-in converter opens a network connection, runs a macro or script, or fetches an external reference. OCR data comes from the install or your `tessdataPath`, on local disk.

## Detection

The media type comes from the bytes. The file name and `hints.mediaType` matter only for text formats.

1. PDF, RTF, WAV, MP3, MP4, PNG, JPEG, TIFF, WebP, BMP, GIF and AVIF (the `avif` and `avis` brands) by their signatures.
2. Compound binary files (the legacy Office container): DOC, PPT, XLS and Outlook MSG. Any other, including Excel 95 and older, fails with `unsupported_media`.
3. Zip files by their entries: DOCX, DOCM, PPTX, PPTM, XLSX, XLSM, XLSB, ODT, ODS, ODP, EPUB. A macro-enabled file is told apart by its macro part. A zip that is none of these is an archive, except that Apple iWork files and Office packages of other kinds, such as Visio, fail with `unsupported_media`. Tar and gzip files are archives too.
4. Text, by file extension first (Markdown, CSV, TSV, HTML, EML, WebVTT, SRT, SVG, JSON, XML, YAML, iCalendar, mbox and close relatives such as `.jsonl` and `.rss`), then `hints.mediaType`, then the content (`WEBVTT`, an `<svg>` root after any XML prolog, comments or doctype, an HTML doctype, an SRT cue, `BEGIN:VCALENDAR`, an mbox `From ` line, email headers, an XML declaration). Any other text, such as a log or source code, is `text/plain`.

Anything else fails with `unsupported_media`: other image types, an empty file, text with control characters that no text holds, and text under the name of a binary format, such as `report.pdf`. An image is detected even when LiteParse cannot load here; converting it then fails with `unavailable`, whose message and `details.reasons` give the load error. `details.mediaType` names the type that was found. Only the hosted `mistral-ocr` converter accepts AVIF: with it in `converters` but not named the call fails with `hosted_not_named`, and with no converter that accepts AVIF it fails with `converter_missing`.

`detectMediaType(bytes, name?, hints?)` exports this step on its own.

## Errors

`convert` and `estimate` reject with `ConvertError` for every failure of the input or the converter:

```ts
class ConvertError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails; // { mediaType?, limit?, reason?, converter?, ... }
}
```

| Code                 | When                                                                                                                                                                                                                                                                                           | `details`                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported_media`  | No converter handles the type                                                                                                                                                                                                                                                                  | `mediaType`                                                                                                                                                                                                                                                                                                                         |
| `input_refused`      | The input is encrypted, holds a zip entry with a `..` path, is an SVG with an external reference, passes a limit, or a `limits` value is invalid                                                                                                                                               | `reason` (`"encrypted"`, `"path_traversal"`, `"external_reference"`) or `limit`; an invalid `limits` value has both `limit` and `reason: "invalid_limit"`                                                                                                                                                                           |
| `convert_failed`     | The parser failed on malformed input, every slide of a presentation failed, or a hosted service failed or refused the key (HTTP 401 or 403)                                                                                                                                                    | `converter`, `mediaType`; from a hosted service, `status`, and for a refused key `reason: "credential_rejected"` and `keyEnv`                                                                                                                                                                                                       |
| `converter_missing`  | No converter has the id in `converter`, or that converter does not accept the type                                                                                                                                                                                                             | `converter`, `mediaType`                                                                                                                                                                                                                                                                                                            |
| `unavailable`        | The chosen converter reports it cannot run here, such as LiteParse or a hosted SDK peer that is missing or fails to load, or an OCR language missing from `ocr.tessdataPath` or not `eng` without it; or a vision model has no zero-data-retention host (with the default `retention: "zero"`) | `converter` or `mediaType`; for a vision model `reason` (`"no_zdr_host"`), `route` and `model`; `reasons`, each converter's own explanation (a missing hosted peer with its install command, or a load error); with `mediaType`, when hosted converters also accept the type, `hint` (how to name one) and `converters` (their ids) |
| `hosted_not_named`   | Only converters that leave the machine accept the type, and `converter` names none of them                                                                                                                                                                                                     | `mediaType`, `hint` and `converters`: the hosted converters that accept the type, and how to name one                                                                                                                                                                                                                               |
| `invalid_input`      | A converter option is invalid, such as a `retention` value, or a Mistral OCR or Reducto converter built without `retention: "provider-terms"`                                                                                                                                                  | `converter`, `option`                                                                                                                                                                                                                                                                                                               |
| `credential_missing` | A credential variable or Azure’s `endpointEnv` is unset or empty. No request was made                                                                                                                                                                                                          | `converter`; `keyEnv` (the name, never the value) when it is a conventional name                                                                                                                                                                                                                                                    |

A hosted converter turns a request failure into `convert_failed` with the key removed from the message. When the service refuses the key (HTTP 401 or 403), the message names the variable in your `keyEnv`, not the service's own text. [Hosted converters](#hosted-converters) covers `hosted_not_named` and `credential_missing`.

`errorCodes` exports the codes as an array.

A failure inside one part of a file is a warning, not an error: a sheet that cannot be read, a slide that cannot be converted, an attachment that cannot be converted. [formats.md](formats.md) lists the warning codes.

## Converters and the registry

A `Converter` turns bytes of the media types it accepts into a Markdown tree with anchors:

| Member                | Meaning                                                                                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | Stable name. Recorded in `producer.converter` as `id@revision`.                                                                                                                                                                                                                                          |
| `revision`            | Changes whenever the output for the same input may change.                                                                                                                                                                                                                                               |
| `accepts`             | Media types it handles.                                                                                                                                                                                                                                                                                  |
| `leavesMachine`       | True when content is sent off this machine.                                                                                                                                                                                                                                                              |
| `retention`           | Optional. For a converter that leaves the machine, its retention terms (`"zero"` or `"provider-terms"`); recorded in `producer.retention`, as `"provider-terms"` when omitted.                                                                                                                           |
| `paid`                | True when using it costs money.                                                                                                                                                                                                                                                                          |
| `options`             | Optional. The settings that change the output (a model, say); they are part of the cache key of a non-deterministic converter.                                                                                                                                                                           |
| `selectsPages`        | Optional. True for a converter that leaves the machine and honours `input.pages`. Without it a call with `pages` fails with `invalid_input`, so that a whole file is never sent and paid for by mistake. A local converter may ignore `input.pages`: the pipeline drops the other pages from its result. |
| `deterministic`       | True when the same input and revision always give the same output.                                                                                                                                                                                                                                       |
| `available()`         | Whether it can run here.                                                                                                                                                                                                                                                                                 |
| `unavailableReason()` | Optional. Why `available()` is false, such as a missing peer with its install command or a load error; it goes into the `unavailable` error.                                                                                                                                                             |
| `estimate(input)`     | Returns an `Estimate` without converting.                                                                                                                                                                                                                                                                |
| `convert(input)`      | Returns a `ConverterResult`: an mdast tree, anchors, warnings, assets and optional metadata and children.                                                                                                                                                                                                |

When `ConverterInput.keepAssets` is true, return the bytes of each listed asset in `ConverterResult.assetBytes`, a `Map<string, Uint8Array>` keyed by `sha256`. A converter that ignores `keepAssets` is allowed: its assets have no entry. The built-in `anydoc` (office and EPUB images) `email` (attachments) and `archive` (files) converters return their bytes.

`ConverterInput.signal`, when the caller passed one, ends the call; hand it to any request or child process.

A converter returns a tree, not a string. Each top-level block carries its anchor ids in `data.anchors`. The package writes the Markdown with one serializer and fixed options (`-` bullets, `*` emphasis, fenced code, ATX headings) and computes the segments, so every converter's output has the same style and exact offsets. Adjacent blocks with the same anchors share one segment.

Selection, for the detected type:

1. With `converter` set, that converter is used. It must exist, accept the type and be available.
2. Otherwise the first available converter that stays on the machine is used, in registration order.
3. A converter that leaves the machine is never picked on its own. If only such converters accept the type, the call fails with `hosted_not_named`.

The built-in converters are all local, free and deterministic:

| Id          | Accepts                                                               |
| ----------- | --------------------------------------------------------------------- |
| `markdown`  | Markdown                                                              |
| `html`      | HTML                                                                  |
| `csv`       | CSV, TSV                                                              |
| `xlsx`      | XLSX, XLSM                                                            |
| `captions`  | WebVTT, SRT                                                           |
| `liteparse` | PDF, PNG, JPEG, TIFF, WebP, BMP, GIF, SVG,                            |
| `pdf`       | PDF                                                                   |
| `anydoc`    | DOC, DOCX, DOCM, PPT, PPTX, PPTM, XLS, XLSB, ODT, ODS, ODP, RTF, EPUB |
| `email`     | EML, MSG                                                              |
| `text`      | Plain text, logs, source code, JSON, XML, YAML                        |
| `calendar`  | iCalendar                                                             |
| `archive`   | ZIP, TAR, GZIP, mbox                                                  |

The LiteParse converter is a regular dependency, pinned to exactly `2.26.0`; it is unavailable only when it cannot load here, such as with no prebuilt binary for the platform. See [formats.md](formats.md#pdf-and-images-with-liteparse). For PDF the order is `liteparse`, `pdf`; name `pdf` to keep the text-layer engine.

Your converters in `converters` come after the built-ins. So for a type a built-in accepts, yours runs only when you name it in `converter`. A converter can accept only types that [detection](#detection) returns. [recipes.md](recipes.md#add-your-own-converter) has a working example.

`defaultRegistry()` returns a `Registry` of the built-ins. `Registry` has `register(converter)`, `list()`, `get(id)` and `select(mediaType, named?)`, which applies the rules above.

## available and describe

```ts
available(): Promise<Availability>
describe(options?: { converters?: Converter[] }): Promise<MediaTypeRoute[]>
```

`available()` returns `{ converters, missing }`: the ids of the built-in converters that can run here, in registry order, and one `MissingPeer` per package that cannot be used. After a plain install `liteparse` is in `converters` and `missing` is empty; `missing` names LiteParse only when it cannot load here, with its load error. The hosted SDK peers stay optional.

| Field       | Meaning                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `name`      | The package, such as `@llamaindex/liteparse`.                                                         |
| `version`   | The pinned version, `2.26.0`.                                                                         |
| `install`   | The command that installs the pinned version.                                                         |
| `converter` | The converter it enables.                                                                             |
| `found`     | The installed version, when it is not the pinned one.                                                 |
| `error`     | Why the pinned version, though installed, failed to load (no prebuilt binary for this platform, say). |

`describe()` returns, for each media type a built-in converter accepts, `{ mediaType, converter, candidates }`: `converter` is what `convert()` picks without a named converter (absent when none can run), and `candidates` lists every converter that accepts the type, in order. `describe({ converters })` adds your converters, such as hosted ones, after the built-ins, as `convert` does. Each route also has `hosted`, the ids of the candidates that leave the machine; `converter` is never one of them.

```ts
const { missing } = await available();
// [] after a plain install
const routes = await describe();
// [{ mediaType: "application/pdf", converter: "liteparse", candidates: ["liteparse", "pdf"], hosted: [] }, ...]
```

## Hosted converters

Nine converters send the file to a hosted service. They are not built in: you construct them and pass them in `converters`. They run only when `converter` names them. Otherwise the local converters run, and when only hosted ones accept the type the call fails with `hosted_not_named`, whose `details.hint` says how to name one and `details.converters` lists them. All set `leavesMachine`, `paid` and, because the reply varies, `deterministic: false`. A result's `producer.leavesMachine` is true when the content was sent off the machine, and `producer.retention` records the terms that applied (`"zero"` or `"provider-terms"`); local converters record none.

Each hosted factory `fooConverter` takes `FooOptions`, based on `HostedOptions`. Credential fields end in `Env` and hold environment variable names. Use `keyEnv` for a single key or token. Textract has separate `accessKeyIdEnv`, `secretAccessKeyEnv` and optional `sessionTokenEnv` fields. Both Azure services also take `endpointEnv`.

The SDK install examples use the tested minimum versions. Each optional SDK accepts compatible updates under its npm caret range. For example, `reductoai@^0.22.0` accepts patches in the 0.22 line, and `ai@^7.1.15` accepts stable releases from 7.1.15 up to but excluding 8.0.0.

| Option      | Meaning                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `keyEnv`    | Required. The name of the environment variable that holds the key. It is read when `convert` runs, not before.                             |
| `fetch`     | The `fetch` used for every request; default the global one. Inject it to route or fake requests.                                           |
| `retention` | `"zero"` or `"provider-terms"`. Defaults and support depend on the converter. An invalid value fails at construction with `invalid_input`. |

If any required credential variable is unset or empty, `convert` rejects with `credential_missing` (`details.converter`, `details.keyEnv`) before any request. A `keyEnv` that is not a valid variable name fails at construction. Errors name `keyEnv` only when it is a conventional name (`^[A-Z][A-Z0-9_]*$`), in case a key was passed as `keyEnv` by mistake; for any other value the message says that the given `keyEnv` is not a set environment variable and `details` has no `keyEnv`. The key's value never appears in an error, in `describe()` output or in a log; an SDK error becomes `convert_failed` with the key redacted and no `cause`. A key the service refuses (HTTP 401 or 403) gives `convert_failed` with `details.reason: "credential_rejected"`.

A service that is busy is asked again up to three times: after HTTP 429 for any request, and after 503 only for one that reads, since a submission may already have been accepted and charged. The wait is the reply's `Retry-After`, or half a second that doubles, and never passes `timeoutMs`.

When `vision` cannot read some of the pages, the rest are returned with a `page_failed` warning for each. After two failures in a row it stops sending. The call fails only when no page could be read or the key is refused. A result with `page_failed` is not cached.

`estimate()` runs no request. For a hosted converter it adds `calls`, the requests a conversion would make, and `price`, either `{ usd, source, read }` (the cost for the page count, the vendor page it came from and the date it was read) or `"unknown"`. Prices come from `priceTable`, a checked-in array of `PriceEntry` (`converter`, `model`, `usdPerPage`, `source`, `read`, `note`). A rate is entered only from a vendor page that was read:

| Row                           | Rate                                                                                                                                                                                                                                                       |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `azure-document-intelligence` | `"unknown"` for the layout model.                                                                                                                                                                                                                          |
| `azure-content-understanding` | `"unknown"` for every analyzer.                                                                                                                                                                                                                            |
| `google-document-ai`          | `"unknown"` ([Google Document AI pricing](https://cloud.google.com/document-ai/pricing)).                                                                                                                                                                  |
| `textract`                    | `"unknown"` ([Amazon Textract pricing](https://aws.amazon.com/textract/pricing/)).                                                                                                                                                                         |
| `context-dev`                 | `"unknown"` per page.                                                                                                                                                                                                                                      |
| `jina-reader`                 | `"unknown"` per page.                                                                                                                                                                                                                                      |
| `mistral-ocr`                 | By `model`, whatever the converter's `id`: $0.004 per page ($4 per 1,000 pages, OCR 4.1) for `mistral-ocr-latest`, `mistral-ocr-4-1` and `mistral-ocr-4`; from https://docs.mistral.ai/inference/pricing, read 2026-12-20. Any other model is `"unknown"`. |
| `reducto`                     | `"unknown"`                                                                                                                                                                                                                                                |
| `vision:vercel-ai-gateway`    | `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.                                                                                                                                                              |
| `vision:openrouter`           | `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.                                                                                                                                                              |

### Azure

Both [Azure converters](recipes.md#convert-with-azure) take `AzureOptions`, which extends `HostedOptions`. Set `retention: "provider-terms"` explicitly. Each request uses the key in `keyEnv` and the HTTPS resource origin in `endpointEnv`. Supply variable names only. The origin can end in a slash and must have no credentials, resource path, query or fragment.

- `azureDocumentIntelligenceConverter(options: AzureDocumentIntelligenceOptions)` has id `azure-document-intelligence`. Install `npm install @azure-rest/ai-document-intelligence@1.1.0`. The SDK sends the file to `prebuilt-layout` for Markdown and figures. Pass `assets: true` to `convert` to download figure bytes.
- `azureContentUnderstandingConverter(options: AzureContentUnderstandingOptions)` has id `azure-content-understanding` and uses REST with no optional peer. It selects `prebuilt-documentSearch` for PDFs and images, `prebuilt-audioSearch` for audio and `prebuilt-videoSearch` for video. Set `analyzerId` to use a different analyzer on the resource. Use 1–64 ASCII letters, digits, periods, underscores or hyphens. Audio and video transcripts have time anchors for individual WebVTT cues. Missing phrases appear in chronological order.

Use the optional `onOperationId(id)` callback to save the id after submission. To resume, construct the same converter with `operationId` and pass the original input. This polls the existing operation without uploading or invoking the callback again. Polling honors `Retry-After`, defaults to two seconds and stops at `limits.timeoutMs`. A cache hit skips submission, polling and the callback. Use `force: true` to bypass it. Cache keys include the environment variable names, analyzer or model and any operation id. Use a separate cache or force conversion if you change resources under the same variable names.

For Azure, `estimate` reports the minimum request count in `calls`. A new analysis takes two requests (submission and the first poll). Resuming takes one poll. Further polls and figure downloads can increase the total. TIFF, audio and video return `pages: 1` with `pagesExact: false`. A multipage TIFF can therefore be submitted before the converter checks `maxPages` against the result.

### Google Document AI and Amazon Textract

Install the SDK for the service you use.

```sh
npm install @google-cloud/documentai@10.4.1
npm install @aws-sdk/client-textract@3.1194.0
```

Both converters accept PDF, PNG and JPEG. Each sends the whole file in one synchronous request and requires `retention: "provider-terms"`. Provider size and page limits apply. Use a single-page PDF for Textract. Both support optional `fetch` and `id` overrides. Neither SDK searches for credentials.

`googleDocumentAiConverter(options: GoogleDocumentAiOptions)` defaults to the id `google-document-ai`. Set `processor` to the resource name of a Layout Parser processor, optionally ending in `/processorVersions/VERSION`. Its location selects the regional endpoint. Put a current OAuth access token in the variable named by `keyEnv`. The converter does not refresh it.

```ts
import { readFile } from "node:fs/promises";
import { convert, googleDocumentAiConverter } from "@clockgrove/groveconvert";

const google = googleDocumentAiConverter({
  processor: "projects/PROJECT/locations/us/processors/PROCESSOR",
  keyEnv: "DOCUMENT_AI_TOKEN",
  retention: "provider-terms",
});
const doc = await convert(await readFile("scan.pdf"), {
  converters: [google],
  converter: google.id,
});
```

`textractConverter(options: TextractOptions)` defaults to the id `textract`. It calls `AnalyzeDocument` with `LAYOUT` and `TABLES` in the specified AWS `region`. Name the access key ID and secret access key variables. Include `sessionTokenEnv` for temporary credentials and omit it for long-lived keys.

```ts
import { readFile } from "node:fs/promises";
import { convert, textractConverter } from "@clockgrove/groveconvert";

const aws = textractConverter({
  region: "us-west-2",
  accessKeyIdEnv: "TEXTRACT_ACCESS_KEY_ID",
  secretAccessKeyEnv: "TEXTRACT_SECRET_ACCESS_KEY",
  sessionTokenEnv: "TEXTRACT_SESSION_TOKEN",
  retention: "provider-terms",
});
const doc = await convert(await readFile("scan.pdf"), { converters: [aws], converter: aws.id });
```

Both return [anchored text and tables](formats.md#hosted-layout-analysis).

### Reducto Parse

```sh
npm install reductoai@0.22.0
```

```ts
reductoConverter(options: ReductoOptions): Converter
```

Pass `keyEnv` and `retention: "provider-terms"` to accept your Reducto account's retention terms. Any other retention value or omission fails at construction with `invalid_input`. The optional `fetch` lets you supply the HTTP transport, for example to replay responses in tests.

Name `converter: "reducto"` to send a PDF. The estimate counts two calls, one upload and one Parse request. Downloading a result or individual figure crops can require additional requests. See the [scan example](recipes.md#convert-a-scan-with-a-hosted-service).

### Context.dev and Jina Reader

```ts
contextDevConverter(options: ContextDevOptions): Converter
jinaReaderConverter(options: JinaReaderOptions): Converter
```

Both accept PDF, DOCX, PPTX and XLSX uploads and take `HostedOptions` plus an optional `id` (default `"context-dev"` or `"jina-reader"`, respectively). Only `keyEnv` is required. Both default to `retention: "provider-terms"` and reject `"zero"` at construction with `invalid_input`. Each estimates one request at an unknown price and counts PDF pages locally. For Office files, both report `pages: 1` and `pagesExact: false`. A cache miss uploads the entire file in one POST.

- Run `npm install context.dev@3.44.1` for [Context.dev Parse](https://docs.context.dev/parse/overview). The SDK sends raw bytes with the detected file extension and enables OCR only for PDFs. Its [ParseHandleResponse](https://unpkg.com/context.dev@3.44.1/resources/parse.d.ts) specifies GitHub Flavored Markdown in `markdown`. The response's `type` becomes `metadata.properties.type`.
- [Jina Reader](https://r.jina.ai/docs) uses the runtime's `fetch` without an SDK. It posts a base64 PDF in the JSON field `pdf` or Office bytes in the multipart field `file` to `https://r.jina.ai/`. It accepts no URL. [Reader’s upload guide](https://github.com/jina-ai/reader/blob/main/cookbooks.md#pdf-and-office-files) describes its server-side use of LibreOffice for Office files. GroveConvert reads Markdown from `data.content`. Nonempty `data.title` and `data.description` become `metadata.title` and `metadata.properties.description`.

See the [PDF example](recipes.md#choose-a-hosted-pdf-converter) for selecting one service.

### Mistral OCR

```sh
npm install @mistralai/mistralai@4.2.0
```

```ts
mistralOcrConverter(options: MistralOcrOptions): Converter
```

| Option            | Meaning                                       |
| ----------------- | --------------------------------------------- |
| `keyEnv`, `fetch` | As above.                                     |
| `retention`       | Required to be `"provider-terms"`; see below. |
| `model`           | OCR model; default `"mistral-ocr-latest"`.    |
| `id`              | Converter id; default `"mistral-ocr"`.        |
| `serverURL`       | API base URL; default the SDK's.              |

It accepts PDF, PNG, JPEG, WebP and AVIF, in one request (`calls: 1`). Each page's Markdown is one `{ page }` anchor, 1-based. Images the service finds become assets, anchored on their page with a `bbox` in PDF points when the service gives a position; the bytes come back with `assets: true`. An image that came without bytes gives `image_missing`, one over `maxBytes` gives `asset_over_limit`. Pages past `maxPages` are dropped.

The file goes to the Mistral API. How long Mistral keeps it follows the terms of your Mistral account; its API has no per-request retention flag, so the converter cannot ask for zero data retention. It therefore requires `retention: "provider-terms"`; without it, or with `"zero"`, construction fails with `invalid_input` naming the option.

### Vision models

```sh
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109
```

```ts
visionConverter(options: VisionOptions): Converter
```

| Option            | Meaning                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`, `fetch` | As above.                                                                                                               |
| `route`           | Required. `"vercel-ai-gateway"` (`https://ai-gateway.vercel.sh/v1`) or `"openrouter"` (`https://openrouter.ai/api/v1`). |
| `model`           | Required. The model id as the route names it. The model is yours to choose; none is built in.                           |
| `id`              | Converter id; default `"vision"`.                                                                                       |
| `dpi`             | Resolution of rendered pages; default 150.                                                                              |

It accepts PDF, PNG, JPEG, WebP and GIF. Each reply is Markdown, anchored by page. The prompt asks for an italic description line only for a figure on the page (a chart, diagram, photograph or drawing), and for no line when there is none.

Each PDF page is rendered to an image and sent alone, which uses LiteParse (`@llamaindex/liteparse`, see [formats.md](formats.md#pdf-and-images-with-liteparse)). Each reply is anchored by the page LiteParse rendered; a page it could not render is not sent and gets a `page_not_rendered` warning. An image is sent as it is. `estimate()` reports `calls: 1` for an image, else one per page. The prompt is exported as `visionPrompt`; a change to it comes with a new `revision`.

With `retention: "zero"` (the default) every request asks the route for zero data retention, with no provider pinned: on the Vercel AI Gateway `providerOptions.gateway.zeroDataRetention: true`, on OpenRouter `provider.zdr: true`. A model the route cannot serve with zero data retention fails with `unavailable` and `details.reason: "no_zdr_host"`; choose one that it can, or pass `retention: "provider-terms"`. With `"provider-terms"` requests carry no retention requirement, so a model served only by hosts that retain data converts, and the provider's and host's own retention terms apply. `openai/gpt-5-mini`, the model in these examples, has zero-data-retention hosts on both routes.

When the route reports what each reply cost (`usage.cost`, in US dollars; both routes do), the sum is recorded in the document's `metadata.properties.costUsd`, but only when every reply reported one. A cached result keeps the cost and the `producer` of the conversion that produced it.

```ts
import { readFile } from "node:fs/promises";
import { convert, estimate, mistralOcrConverter, visionConverter } from "@clockgrove/groveconvert";

const mistral = mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention: "provider-terms" });
const vision = visionConverter({
  route: "openrouter",
  model: "openai/gpt-5-mini", // has zero-data-retention hosts on both routes
  keyEnv: "OPENROUTER_API_KEY",
});

const bytes = await readFile("scan.pdf");
const { calls, price } = await estimate(bytes, { converters: [mistral], converter: "mistral-ocr" });
const doc = await convert(bytes, { converters: [mistral], converter: "mistral-ocr" });
```

### Caching

A converter that is not deterministic is cached, so the same input does not cost twice. The key is `cacheKey({ source, converter, revision, options })`: the sha256 of the input, the converter id, its `revision`, and a hash of the converter's own options (`model`, `retention`, and for vision `route`), the `hints`, the `ocr` options, the `limits` other than `timeoutMs` and `maxMemoryMb`, `pages`, and whether assets were asked for. A hit is returned without a request, so it needs no key. `force: true` converts again and replaces the entry. `estimate` is never cached.

The default is one in-memory cache per process, holding 64 entries. Pass `cache` to use another:

```ts
import { directoryCache, memoryCache } from "@clockgrove/groveconvert";

await convert(bytes, {
  converters: [mistral],
  converter: "mistral-ocr",
  cache: directoryCache("./ocr-cache"),
});
const small = memoryCache(8);
```

`directoryCache(dir)` keeps one `<key>.json` file per result in `dir`, created if missing; an unreadable file is a miss. A `ConversionCache` is `{ get(key), set(key, { document, assets? }) }`, both async.

## Chunks, outlines and citations

These work on any canonical document, just converted or read back from a store.

`chunk(document, { maxChars })` splits a document and its `children` into pieces for a search index. `maxChars` defaults to 2000 characters and is never passed. A chunk stays on one page, slide or sheet, starts at a heading when the one before it is at least half full, and is cut at a line or a space only when a block is longer than `maxChars`. No text is lost.

| Field          | Holds                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| `path`         | Which document it is in, as indexes into `children`: `[]` for the file itself, `[0]` for its first attachment.     |
| `start`, `end` | Offsets into that document's `markdown`. `text` is the slice between them.                                         |
| `headings`     | The titles above it, outermost first. Put them in front of the text you embed.                                     |
| `kinds`        | The kinds of block in it: `heading`, `paragraph`, `list`, `table`, `code`, `quote` or `other`.                     |
| `anchors`      | Where it came from. The range of a sheet is narrowed to the chunk's own rows when they match the range one to one. |
| `header`       | The header row, when the chunk continues a table that an earlier chunk began.                                      |

`outline(document)` lists the headings: `level`, `title`, `path` (the titles above it and its own), `anchors`, and the `start` and `end` of its section. Use it to show what is in a long file, then read one section with `markdown.slice(start, end)`.

`cite(anchors)` writes anchors for a person: `page 4`, `slide 2`, `Budget!A1:B3`, `00:01:05–00:02:10` or a section's name; it is empty for no anchors.

## Other exports

| Export                                                                                                                                                                                                                                                   | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canonicalDocumentSchema`                                                                                                                                                                                                                                | The JSON Schema (draft 2020-12) of the output. See [format.md](format.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `chunk`, `outline`, `cite`                                                                                                                                                                                                                               | See [Chunks, outlines and citations](#chunks-outlines-and-citations).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `serialize(tree)`                                                                                                                                                                                                                                        | Writes an mdast tree as Markdown and returns `{ markdown, segments }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `toMarkdownOptions`                                                                                                                                                                                                                                      | The fixed `mdast-util-to-markdown` options `serialize` uses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `azureDocumentIntelligenceConverter`, `azureContentUnderstandingConverter`, `googleDocumentAiConverter`, `textractConverter`, `contextDevConverter`, `jinaReaderConverter`, `mistralOcrConverter`, `reductoConverter`, `visionConverter`, `visionPrompt` | The [hosted converters](#hosted-converters) and the fixed prompts of the vision one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `memoryCache`, `directoryCache`, `cacheKey`, `priceTable`                                                                                                                                                                                                | The [cache](#caching) constructors and key, and the price table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `AnchorBook`                                                                                                                                                                                                                                             | Hands out anchor ids `a1`, `a2`, … and reuses the id of an identical anchor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `markdownConverter`, `htmlConverter`, `csvConverter`, `xlsxConverter`, `captionsConverter`, `pdfConverter`, `anydocConverter`, `emailConverter`, `liteparseConverter`, `textConverter`, `calendarConverter`, `archiveConverter`                          | The built-in converters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Types                                                                                                                                                                                                                                                    | `CanonicalDocument` and its parts, `Converter`, `ConverterInput`, `ConverterResult`, `Estimate`, `Hints`, `OcrOptions`, `ConvertInput`, `ConvertOptions`, `ConvertAssetsOptions`, `DocumentWithAssets`, `PageRanges`, `Chunk`, `ChunkOptions`, `OutlineEntry`, `BlockKind`, `Limits`, `ErrorCode`, `ErrorDetails`, `Availability`, `MissingPeer`, `MediaTypeRoute`, `HostedOptions`, `AzureOptions`, `AzureDocumentIntelligenceOptions`, `AzureContentUnderstandingOptions`, `GoogleDocumentAiOptions`, `TextractOptions`, `ContextDevOptions`, `JinaReaderOptions`, `MistralOcrOptions`, `ReductoOptions`, `VisionOptions`, `VisionRoute`, `ConversionCache`, `CachedConversion`, `CacheKeyParts`, `PriceEntry`, `PriceQuote`, `Retention`. |

## Public declarations

These TypeScript declarations cover the package root. The two `convert` overloads show how requesting assets changes the result. In the signatures, `Root` comes from `mdast` and `Options` from `mdast-util-to-markdown`. Three internal helpers occur in public types. `Exclusive<T>` disallows fields belonging to other anchor variants, `AnchorLocation` is an anchor without its id, and `LiteParseModule` is the [LiteParse adapter interface](../src/liteparse-types.ts) used by the optional vision loader.

### Conversion and detection

```ts
export interface ConvertAssetsOptions extends ConvertOptions {
  assets: true;
}

export type ConvertInput =
  Uint8Array | ArrayBuffer | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;

export interface ConvertOptions {
  name?: string;
  hints?: Hints;
  ocr?: OcrOptions;
  pages?: string;
  signal?: AbortSignal;
  limits?: Partial<Limits>;
  converter?: string;
  converters?: Converter[];
  cache?: ConversionCache;
  force?: boolean;
}

export interface DocumentWithAssets {
  document: CanonicalDocument;
  assets: Map<string, Uint8Array>;
}

export declare function convert(
  input: ConvertInput,
  options: ConvertAssetsOptions,
): Promise<DocumentWithAssets>;
export declare function convert(
  input: ConvertInput,
  options?: ConvertOptions,
): Promise<CanonicalDocument>;

export declare function detectMediaType(
  bytes: Uint8Array,
  name?: string,
  hints?: Hints,
): Promise<string>;

export declare function estimate(input: ConvertInput, options?: ConvertOptions): Promise<Estimate>;

export interface Limits {
  maxBytes: number;
  maxZipEntries: number;
  maxInflatedBytes: number;
  maxAttachmentDepth: number;
  maxPages: number;
  timeoutMs: number;
  maxMemoryMb: number;
}

export declare const defaultLimits: Readonly<Limits>;
```

### Converter interface and availability

```ts
export interface Converter {
  readonly id: string;
  readonly revision: string;
  readonly accepts: readonly string[];
  readonly leavesMachine: boolean;
  readonly retention?: Retention;
  readonly paid: boolean;
  readonly deterministic: boolean;
  readonly selectsPages?: boolean;
  readonly options?: Readonly<Record<string, unknown>>;
  available(): Promise<boolean>;
  unavailableReason?(): Promise<string | undefined>;
  estimate(input: ConverterInput): Promise<Estimate>;
  convert(input: ConverterInput): Promise<ConverterResult>;
}

export interface ConverterInput {
  bytes: Uint8Array;
  name?: string;
  mediaType: string;
  hints: Hints;
  limits: Limits;
  depth: number;
  ocr?: OcrOptions;
  pages?: PageRanges;
  signal?: AbortSignal;
  keepAssets?: boolean;
  convertChild?: (child: {
    bytes: Uint8Array;
    name?: string;
    hints?: Hints;
  }) => Promise<CanonicalDocument>;
}

export type PageRanges = readonly (readonly [from: number, to: number])[];

export interface ConverterResult {
  tree: Root;
  metadata?: Omit<DocumentMetadata, "mediaType">;
  anchors: Anchor[];
  warnings: Warning[];
  assets: Asset[];
  children?: CanonicalDocument[];
  assetBytes?: Map<string, Uint8Array>;
}

export interface Estimate {
  mediaType: string;
  bytes: number;
  pages: number;
  pagesExact: boolean;
  pagesNeedingOcr?: number;
  calls?: number;
  price?: PriceQuote | "unknown";
}

export interface Hints {
  mediaType?: string;
  encoding?: string;
  language?: string;
}

export interface OcrOptions {
  tessdataPath?: string;
  language?: string;
}

export interface PriceQuote {
  usd: number;
  source: string;
  read: string;
}

export interface Availability {
  converters: string[];
  missing: MissingPeer[];
}

export interface MediaTypeRoute {
  mediaType: string;
  converter?: string;
  candidates: string[];
  hosted: string[];
}

export interface MissingPeer {
  name: string;
  version: string;
  install: string;
  converter: string;
  found?: string;
  error?: string;
}

export declare function available(): Promise<Availability>;

export declare function describe(options?: { converters?: Converter[] }): Promise<MediaTypeRoute[]>;

export declare class Registry {
  #private;
  constructor(converters?: Iterable<Converter>);
  register(c: Converter): this;
  list(): Converter[];
  get(id: string): Converter | undefined;
  select(mediaType: string, named?: string): Promise<Converter>;
}
```

### Built-in converters

```ts
export declare const anydocConverter: Converter;

export declare const archiveConverter: Converter;

export declare const calendarConverter: Converter;

export declare const captionsConverter: Converter;

export declare const csvConverter: Converter;

export declare function defaultRegistry(): Registry;

export declare const emailConverter: Converter;

export declare const htmlConverter: Converter;

export declare const liteparseConverter: Converter;

export declare const markdownConverter: Converter;

export declare const pdfConverter: Converter;

export declare const textConverter: Converter;

export declare const xlsxConverter: Converter;
```

### Hosted factories and options

```ts
export interface HostedOptions {
  keyEnv: string;
  fetch?: typeof fetch;
  retention?: Retention;
}

export interface AzureOptions extends HostedOptions {
  endpointEnv: string;
  operationId?: string;
  onOperationId?: (id: string) => void;
}

export type AzureDocumentIntelligenceOptions = AzureOptions;

export declare function azureDocumentIntelligenceConverter(
  options: AzureDocumentIntelligenceOptions,
): Converter;

export interface AzureContentUnderstandingOptions extends AzureOptions {
  analyzerId?: string;
}

export declare function azureContentUnderstandingConverter(
  options: AzureContentUnderstandingOptions,
): Converter;

export interface GoogleDocumentAiOptions extends HostedOptions {
  processor: string;
  id?: string;
}

export declare function googleDocumentAiConverter(options: GoogleDocumentAiOptions): Converter;

export interface TextractOptions extends Omit<HostedOptions, "keyEnv"> {
  region: string;
  accessKeyIdEnv: string;
  secretAccessKeyEnv: string;
  sessionTokenEnv?: string;
  id?: string;
}

export declare function textractConverter(options: TextractOptions): Converter;

export interface ContextDevOptions extends HostedOptions {
  id?: string;
}

export declare function contextDevConverter(options: ContextDevOptions): Converter;

export interface JinaReaderOptions extends HostedOptions {
  id?: string;
}

export declare function jinaReaderConverter(options: JinaReaderOptions): Converter;

export interface MistralOcrOptions extends HostedOptions {
  model?: string;
  id?: string;
  serverURL?: string;
}

export declare function mistralOcrConverter(options: MistralOcrOptions): Converter;

export type ReductoOptions = HostedOptions;

export declare function reductoConverter(options: ReductoOptions): Converter;

export interface VisionOptions extends HostedOptions {
  route: VisionRoute;
  model: string;
  id?: string;
  dpi?: number;
  liteparse?: () => Promise<LiteParseModule | undefined>;
}

export type VisionRoute = "vercel-ai-gateway" | "openrouter";

export declare function visionConverter(options: VisionOptions): Converter;

export declare const visionPrompt: string;
```

### Caching and prices

```ts
export interface CacheKeyParts {
  source: string;
  converter: string;
  revision: string;
  options: string;
}

export interface CachedConversion {
  document: CanonicalDocument;
  assets?: Map<string, Uint8Array>;
}

export interface ConversionCache {
  get(key: string): Promise<CachedConversion | undefined>;
  set(key: string, value: CachedConversion): Promise<void>;
}

export declare function cacheKey(parts: CacheKeyParts): string;

export declare function directoryCache(dir: string): ConversionCache;

export declare function memoryCache(maxEntries?: number): ConversionCache;

export interface PriceEntry {
  converter: string;
  model: string;
  usdPerPage: number | "unknown";
  source: string;
  read?: string;
  note?: string;
}

export declare const priceTable: readonly PriceEntry[];
```

### Documents and anchors

```ts
export type Anchor =
  PageAnchor | SectionAnchor | TimeAnchor | SheetAnchor | SlideAnchor | FragmentAnchor;

export interface Asset {
  id: string;
  name: string;
  mediaType: string;
  byteLength?: number;
  sha256?: string;
  anchor?: string;
}

export type BoundingBox = [x0: number, y0: number, x1: number, y1: number];

export interface CanonicalDocument {
  markdown: string;
  metadata: DocumentMetadata;
  anchors: Anchor[];
  segments: Segment[];
  assets: Asset[];
  warnings: Warning[];
  producer: Producer;
  children?: CanonicalDocument[];
}

export interface DocumentMetadata {
  mediaType: string;
  title?: string;
  authors?: string[];
  language?: string;
  created?: string;
  modified?: string;
  pageCount?: number;
  properties?: Record<string, string | number | boolean | string[]>;
}

export type FragmentAnchor = Exclusive<{
  id: string;
  fragment: string;
}>;

export type PageAnchor = Exclusive<{
  id: string;
  page: number;
  bbox?: BoundingBox;
}>;

export interface Producer {
  name: string;
  version: string;
  converter: string;
  leavesMachine: boolean;
  retention?: Retention;
}

export type Retention = "zero" | "provider-terms";

export type SectionAnchor = Exclusive<{
  id: string;
  section: string;
}>;

export interface Segment {
  start: number;
  end: number;
  anchors: string[];
}

export type SheetAnchor = Exclusive<{
  id: string;
  sheet: string;
  range: string;
}>;

export type SlideAnchor = Exclusive<{
  id: string;
  slide: number;
}>;

export type TimeAnchor = Exclusive<{
  id: string;
  startS: number;
  endS: number;
}>;

export interface Warning {
  code: string;
  message: string;
  anchor?: string;
}

export declare class AnchorBook {
  #private;
  add(location: AnchorLocation): string;
  list(): Anchor[];
}

export declare function serialize(tree: Root): {
  markdown: string;
  segments: Segment[];
};

export declare const toMarkdownOptions: Options;
```

### Chunk, outline and citation types

```ts
export declare function chunk(document: CanonicalDocument, options?: ChunkOptions): Chunk[];

export declare function cite(anchors: readonly Anchor[]): string;

export declare function outline(document: CanonicalDocument): OutlineEntry[];

export interface Chunk {
  path: number[];
  start: number;
  end: number;
  text: string;
  headings: string[];
  kinds: BlockKind[];
  anchors: Anchor[];
  header?: string;
}

export interface ChunkOptions {
  maxChars?: number;
}

export interface OutlineEntry {
  level: number;
  title: string;
  path: string[];
  start: number;
  end: number;
  anchors: Anchor[];
}

export type BlockKind = "heading" | "paragraph" | "list" | "table" | "code" | "quote" | "other";
```

### Conversion errors

```ts
export type ErrorCode =
  | "unsupported_media"
  | "converter_missing"
  | "input_refused"
  | "hosted_not_named"
  | "credential_missing"
  | "convert_failed"
  | "unavailable"
  | "invalid_input";

export interface ErrorDetails {
  mediaType?: string;
  limit?: keyof Limits;
  reason?: string;
  converter?: string;
  [key: string]: unknown;
}

export declare class ConvertError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;
  constructor(code: ErrorCode, message: string, details?: ErrorDetails, options?: ErrorOptions);
}

export declare const errorCodes: readonly ErrorCode[];
```

### Canonical document schema

```ts
export type CanonicalDocumentSchema = typeof canonicalDocumentSchema;

export declare const canonicalDocumentSchema: {
  readonly $schema: "https://json-schema.org/draft/2020-12/schema";
  readonly title: "Canonical document";
  readonly description: "Markdown plus metadata, anchors, segments, assets, warnings and producer for a converted document.";
  readonly type: "object";
  readonly additionalProperties: false;
  readonly required: readonly [
    "markdown",
    "metadata",
    "anchors",
    "segments",
    "assets",
    "warnings",
    "producer",
  ];
  readonly properties: {
    readonly markdown: {
      readonly type: "string";
    };
    readonly metadata: {
      readonly $ref: "#/$defs/metadata";
    };
    readonly anchors: {
      readonly type: "array";
      readonly items: {
        readonly $ref: "#/$defs/anchor";
      };
    };
    readonly segments: {
      readonly type: "array";
      readonly items: {
        readonly $ref: "#/$defs/segment";
      };
    };
    readonly assets: {
      readonly type: "array";
      readonly items: {
        readonly $ref: "#/$defs/asset";
      };
    };
    readonly warnings: {
      readonly type: "array";
      readonly items: {
        readonly $ref: "#/$defs/warning";
      };
    };
    readonly producer: {
      readonly $ref: "#/$defs/producer";
    };
    readonly children: {
      readonly type: "array";
      readonly items: {
        readonly $ref: "#";
      };
    };
  };
  readonly $defs: {
    readonly metadata: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["mediaType"];
      readonly properties: {
        readonly mediaType: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly title: {
          readonly type: "string";
        };
        readonly authors: {
          readonly type: "array";
          readonly items: {
            readonly type: "string";
          };
        };
        readonly language: {
          readonly type: "string";
        };
        readonly created: {
          readonly type: "string";
          readonly format: "date-time";
        };
        readonly modified: {
          readonly type: "string";
          readonly format: "date-time";
        };
        readonly pageCount: {
          readonly type: "integer";
          readonly minimum: 1;
        };
        readonly properties: {
          readonly type: "object";
          readonly additionalProperties: {
            readonly anyOf: readonly [
              {
                readonly type: "string";
              },
              {
                readonly type: "number";
              },
              {
                readonly type: "boolean";
              },
              {
                readonly type: "array";
                readonly items: {
                  readonly type: "string";
                };
              },
            ];
          };
        };
      };
    };
    readonly boundingBox: {
      readonly type: "array";
      readonly prefixItems: readonly [
        {
          readonly type: "number";
        },
        {
          readonly type: "number";
        },
        {
          readonly type: "number";
        },
        {
          readonly type: "number";
        },
      ];
      readonly minItems: 4;
      readonly items: false;
    };
    readonly pageAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "page"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly page: {
          readonly type: "integer";
          readonly minimum: 1;
        };
        readonly bbox: {
          readonly $ref: "#/$defs/boundingBox";
        };
      };
    };
    readonly sectionAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "section"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly section: {
          readonly type: "string";
          readonly minLength: 1;
        };
      };
    };
    readonly timeAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "startS", "endS"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly startS: {
          readonly type: "number";
          readonly minimum: 0;
        };
        readonly endS: {
          readonly type: "number";
          readonly minimum: 0;
        };
      };
    };
    readonly sheetAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "sheet", "range"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly sheet: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly range: {
          readonly type: "string";
          readonly minLength: 1;
        };
      };
    };
    readonly slideAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "slide"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly slide: {
          readonly type: "integer";
          readonly minimum: 1;
        };
      };
    };
    readonly fragmentAnchor: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "fragment"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly fragment: {
          readonly type: "string";
          readonly minLength: 1;
        };
      };
    };
    readonly anchor: {
      readonly oneOf: readonly [
        {
          readonly $ref: "#/$defs/pageAnchor";
        },
        {
          readonly $ref: "#/$defs/sectionAnchor";
        },
        {
          readonly $ref: "#/$defs/timeAnchor";
        },
        {
          readonly $ref: "#/$defs/sheetAnchor";
        },
        {
          readonly $ref: "#/$defs/slideAnchor";
        },
        {
          readonly $ref: "#/$defs/fragmentAnchor";
        },
      ];
    };
    readonly segment: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["start", "end", "anchors"];
      readonly properties: {
        readonly start: {
          readonly type: "integer";
          readonly minimum: 0;
        };
        readonly end: {
          readonly type: "integer";
          readonly minimum: 0;
        };
        readonly anchors: {
          readonly type: "array";
          readonly items: {
            readonly type: "string";
            readonly minLength: 1;
          };
        };
      };
    };
    readonly asset: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["id", "name", "mediaType"];
      readonly properties: {
        readonly id: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly name: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly mediaType: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly byteLength: {
          readonly type: "integer";
          readonly minimum: 0;
        };
        readonly sha256: {
          readonly type: "string";
          readonly pattern: "^[0-9a-f]{64}$";
        };
        readonly anchor: {
          readonly type: "string";
          readonly minLength: 1;
        };
      };
    };
    readonly warning: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["code", "message"];
      readonly properties: {
        readonly code: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly message: {
          readonly type: "string";
        };
        readonly anchor: {
          readonly type: "string";
          readonly minLength: 1;
        };
      };
    };
    readonly producer: {
      readonly type: "object";
      readonly additionalProperties: false;
      readonly required: readonly ["name", "version", "converter", "leavesMachine"];
      readonly properties: {
        readonly name: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly version: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly converter: {
          readonly type: "string";
          readonly minLength: 1;
        };
        readonly leavesMachine: {
          readonly type: "boolean";
        };
        readonly retention: {
          readonly enum: readonly ["zero", "provider-terms"];
        };
      };
    };
  };
};
```
