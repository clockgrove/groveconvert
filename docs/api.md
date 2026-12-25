# API

Every export here comes from `@clockgrove/groveconvert`. [media.md](media.md) covers `@clockgrove/groveconvert/media`, for audio and video. The package is ESM and needs Node 26 or later.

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

The keys are 64 lowercase hex characters, the `sha256` listed on each asset. The map covers the assets of the document and of its `children`, the converted email attachments. Each child's `asset` is the `id` of the file in its parent's `assets` it was converted from, so a hit in a child can show that file's name. Assets with the same hash share one entry. An asset with no `sha256`, or whose converter returned no bytes, has no entry. The pipeline checks each entry's SHA-256 against the listed `sha256` before returning it. The [recipe](recipes.md#save-a-documents-assets) saves them to disk.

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
  durationS?: number; // length of a recording in seconds, when the converter can tell
  durationExact?: boolean; // present with durationS: false when it is guessed
  calls?: number; // requests a hosted service would receive; absent for local converters
  price?: { usd: number; source: string; read: string } | "unknown"; // hosted converters only
}
```

`pagesExact` is true when the converter counted the pages: PDF, images (except TIFF on Azure), XLSX, XLSM, and the Office and OpenDocument formats whose package declares a count. Otherwise `pages` is an estimate (one for Office files sent to Context.dev or Jina Reader, usually based on size for local conversion), and `pagesExact` is false. `pagesNeedingOcr` is set by the LiteParse converters, from LiteParse's own page check; the `pdf` converter leaves it out. `calls` and `price` are set only by converters that leave the machine. `price` comes from a checked-in table that records the vendor page (`source`) and the date it was read (`read`); it is `"unknown"` when no such page was read.

## Options

`convert` and `estimate` take the same options. All are optional. `estimate` ignores `assets`.

| Option       | Type              | Meaning                                                                                                                                                                                                                           |
| ------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | `string`          | The file name. Its extension tells text formats apart. CSV and TSV use its stem as the sheet name.                                                                                                                                |
| `hints`      | `Hints`           | See below.                                                                                                                                                                                                                        |
| `limits`     | `Partial<Limits>` | Overrides of the [limits](#limits). Keys you leave out keep their defaults.                                                                                                                                                       |
| `converter`  | `string`          | The id of the one converter to use. Required for a converter that leaves the machine.                                                                                                                                             |
| `converters` | `Converter[]`     | Your own converters, registered after the built-ins. See [Converters](#converters-and-the-registry).                                                                                                                              |
| `ocr`        | `OcrOptions`      | Where OCR data may come from. See [OCR](#ocr).                                                                                                                                                                                    |
| `assets`     | `true`            | `convert` only. Returns the bytes of the assets with the document. See [convert](#convert).                                                                                                                                       |
| `cache`      | `ConversionCache` | Where results of non-deterministic converters are kept. Default: one in-memory cache per process. See [Hosted converters](hosted.md#caching).                                                                                     |
| `force`      | `boolean`         | Runs a non-deterministic converter again even when the cache holds a result, and replaces it.                                                                                                                                     |
| `pages`      | `string`          | The pages, slides or sheets to convert, such as `"1-3,7,12-"`, counted from 1. See [Part of a file](#part-of-a-file).                                                                                                             |
| `signal`     | `AbortSignal`     | Cancels the call, which rejects at once with the signal's reason, also while it waits for the input stream, which is told to stop. The worker is ended as at [`timeoutMs`](#isolation); a request to a hosted service is stopped. |

`Hints`:

| Hint        | Effect                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------ |
| `mediaType` | Picks among text formats when the name has no known extension. Ignored for binary formats. |
| `encoding`  | Text encoding of a text file, such as `windows-1252`. A byte order mark still wins.        |
| `language`  | A BCP 47 tag. Fills `metadata.language` when the file names no language.                   |
| `url`       | Address a web page came from. Its relative links and images are then written in full.      |

Without an `encoding` hint, text is read as UTF-16 when its zero bytes show it to be, as UTF-8 if it decodes cleanly, and otherwise in the legacy encoding that `chardet` (ICU's detector) ranks first, or windows-1252 when it names none the Encoding Standard decodes. HTML first follows a `<meta>` charset in its first 1024 bytes, unless it declares UTF-8 and the bytes are not UTF-8.

### Part of a file

`pages: "1-3,7,12-"` converts those pages of a PDF or a multi-page TIFF, those slides of a PPT, PPTX, PPTM or ODP, or those sheets of a workbook in workbook order. An open end, as in `"12-"`, runs to the last page. Anchors keep the numbers of the whole file, `metadata.pageCount` stays its full count, and a `pages_selected` warning records what was converted. `maxPages` counts only the selected pages.

A selection that is malformed or selects nothing, a format with no pages, slides or sheets, such as DOCX, and a hosted converter that can only send the whole file all fail with `invalid_input` and `details.option: "pages"`. Of the hosted converters, `vision` takes `pages`.

### OCR

OCR is on by default, in English, with no option, peer or network: `OcrOptions` applies only to the LiteParse converter (`liteparse`), which runs Tesseract. The English data ships in the install (`@tesseract.js-data/eng`, checked against a SHA-256 in the code) and is decompressed once, on first OCR use, into `<user cache>/groveconvert/tessdata/<sha256>/` (`XDG_CACHE_HOME`, else `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows, `~/.cache` elsewhere), or, when that cannot be written, into one fixed folder private to the user in the temporary directory (`groveconvert-tessdata-<uid>-<hash prefix>`), reused by every later conversion. Where neither can be written, conversion goes on with OCR off and a page with no text layer gets the warning `needs_ocr`. `estimate()` never prepares it. A page on which OCR ran and found no text gets the warning `no_text_found`.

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
| `timeoutMs`          | 60000               | Time for one call, in milliseconds, reading the input stream included.                    |
| `maxMemoryMb`        | 1024                | Memory for the call, in MiB.                                                              |

`defaultLimits` exports these values, frozen.

Each value must be a non-negative integer; `timeoutMs` and `maxMemoryMb` must be positive. Any other value fails the call with `input_refused`, `details.limit` naming the limit and `details.reason: "invalid_limit"`, before the input is read.

An input or option of the wrong type, such as a file path in place of its bytes, rejects with a `TypeError` that names it.

How each limit applies:

- `maxBytes` is checked while the input is read.
- `maxZipEntries` and `maxInflatedBytes` are checked by scanning the zip directory before any parser runs. The scan also refuses encrypted entries and entry paths that contain `..`. Inflated size is measured, not taken from the headers.
- `maxPages` is checked only when the page count is exact (`pagesExact`). A guess never refuses a file.
- `maxAttachmentDepth` is not an error. An email at the limit keeps its attachments in `assets` but does not convert them, and gets one `max_attachment_depth` warning for each, naming the file in `asset`.
- With `assets: true`, `maxBytes` also bounds each returned asset, and `maxInflatedBytes` bounds the bytes returned in total, document and children. An asset past either is not an error. It is left out of the map, stays listed in `document.assets`, and the document that lists it gets an `asset_over_limit` warning, whose `asset` is the id in that list. The warning appears only when the caller asked for assets.

## Isolation

Each `convert` and `estimate` call runs in a worker thread that no other call uses at the time. A worker takes another call only after a text file of up to 1 MiB (Markdown, HTML, CSV, plain text, captions or a calendar) that converted normally: those are read in plain JavaScript that keeps nothing of the file. After any other format, an error, a time limit or a cancelled call it is ended, so a harmful file cannot reach the next one. From the second call in a process on, a worker is started ahead, so that a run of files does not wait for one each time; an unused one stops after 10 seconds and never keeps the process alive.

- The worker's JavaScript heap is capped at `maxMemoryMb`. LiteParse draws and reads pages in native memory, which a cap cannot stop, so its size is worked out first: an image that would take more than half of `maxMemoryMb` once decoded (at the default, about 59 megapixels) is refused, and pages too large to draw in the other half are drawn at a lower resolution. Running out of memory fails the call with `input_refused` and `details.limit: "maxMemoryMb"`.
- At `timeoutMs` the call fails with `input_refused` and `details.limit: "timeoutMs"`, and the worker is ended. A worker in the middle of a LiteParse call ends when that call returns, since stopping native code from outside can crash the process; until then it may still use a core and memory. It does not keep the process alive, but a process that ends, also by `process.exit()`, first waits for such calls to return, for at most a minute. A process with a call that still has not returned then is killed (`SIGKILL`).
- A crash in a parser ends the worker, not your process. The call fails with `convert_failed`.

One case runs in the calling thread: when the selected converter is one you passed in `converters`. A function cannot cross a thread boundary. The timeout still applies, but the work is abandoned, not killed, and the memory cap does not apply.

No built-in converter opens a network connection, runs a macro or script, or fetches an external reference. OCR data comes from the install or your `tessdataPath`, on local disk.

## Detection

The media type comes from the bytes. The file name and `hints.mediaType` matter only for text formats.

1. PDF, RTF, PNG, JPEG, TIFF, WebP, BMP, GIF, HEIC (`image/heic`, brands `heic` and `heix`), HEIF (`image/heif`, brand `mif1`), AVIF (the `avif` and `avis` brands), and [audio and video](formats.md#audio-and-video) by their signatures.
2. Compound binary files (the legacy Office container): DOC, PPT, XLS and Outlook MSG. Any other, including Excel 95 and older, fails with `unsupported_media`.
3. Zip files by their entries: DOCX, DOCM, PPTX, PPTM, XLSX, XLSM, XLSB, ODT, ODS, ODP, EPUB. A macro-enabled file is told apart by its macro part. A zip that is none of these is an archive, except that Apple iWork files and Office packages of other kinds, such as Visio, fail with `unsupported_media`. Tar and gzip files are archives too.
4. Text, by file extension first (Markdown, CSV, TSV, HTML, EML, WebVTT, SRT, SVG, JSON, XML, YAML, iCalendar, mbox and close relatives such as `.jsonl` and `.rss`), then `hints.mediaType`, then the content (`WEBVTT`, an `<svg>` root after any XML prolog, comments or doctype, an HTML doctype, an SRT cue, `BEGIN:VCALENDAR`, an mbox `From ` line, email headers, an XML declaration). Any other text, such as a log or source code, is `text/plain`.

A blank file is an empty document. Anything else fails with `unsupported_media`: other image types, data that is neither text nor a type above, and text or nothing under the name of a binary format, such as `report.pdf`. An image is detected even when LiteParse cannot load here; converting it then fails with `unavailable`, whose message and `details.reasons` give the load error. A HEIC or HEIF image also needs the optional `libheif-js`; without it, converting fails with `unavailable`, and the message and `details.reasons` give `npm install libheif-js@1.23.7`. `details.mediaType` names the type that was found. Only the hosted `mistral-ocr` converter accepts AVIF, and audio and video need [`transcriptionConverter`](media.md#transcribe) or the hosted `azure-content-understanding` converter: with only a hosted one in `converters`, not named, the call fails with `hosted_not_named`, and with no converter that accepts the type it fails with `converter_missing`.

`detectMediaType(bytes, name?, hints?)` exports this step on its own.

## Errors

`convert` and `estimate` reject with `ConvertError` for every failure of the input or the converter:

```ts
class ConvertError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails; // { mediaType?, limit?, reason?, converter?, ... }
}
```

| Code                 | When                                                                                                                                                                                                                                                                                           | `details`                                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unsupported_media`  | No converter handles the type                                                                                                                                                                                                                                                                  | `mediaType`                                                                                                                                                                                                                                                                                                                                                           |
| `input_refused`      | The input is encrypted, holds a zip entry with a `..` path, is an SVG with an external reference, passes a limit, or a `limits` value is invalid                                                                                                                                               | `reason` (`"encrypted"`, `"path_traversal"`, `"external_reference"`) or `limit`; an invalid `limits` value has both `limit` and `reason: "invalid_limit"`                                                                                                                                                                                                             |
| `convert_failed`     | The parser failed on malformed input, every slide of a presentation failed, or a hosted service failed or refused the key (HTTP 401 or 403)                                                                                                                                                    | `converter`, `mediaType`; from a hosted service, `status`, and for a refused key `reason: "credential_rejected"` and `keyEnv`                                                                                                                                                                                                                                         |
| `converter_missing`  | No converter has the id in `converter`, or that converter does not accept the type                                                                                                                                                                                                             | `converter`, `mediaType`                                                                                                                                                                                                                                                                                                                                              |
| `unavailable`        | The chosen converter reports it cannot run here, such as LiteParse or a hosted SDK peer that is missing or fails to load, or an OCR language missing from `ocr.tessdataPath` or not `eng` without it; or a vision model has no zero-data-retention host (with the default `retention: "zero"`) | `converter` or `mediaType`; for a vision model `reason` (`"no_zdr_host"`), `route` and `model`; `reasons`, each converter's own explanation (a missing hosted peer or the HEIC decoder `libheif-js`, with its install command, or a load error); with `mediaType`, when hosted converters also accept the type, `hint` (how to name one) and `converters` (their ids) |
| `hosted_not_named`   | Only converters that leave the machine or cost money accept the type, and `converter` names none of them                                                                                                                                                                                       | `mediaType`, `hint` and `converters`: the hosted converters that accept the type, and how to name one                                                                                                                                                                                                                                                                 |
| `invalid_input`      | A converter option is invalid, such as a `retention` value, or a Mistral OCR or Reducto converter built without `retention: "provider-terms"`                                                                                                                                                  | `converter`, `option`                                                                                                                                                                                                                                                                                                                                                 |
| `credential_missing` | A credential variable or Azure’s `endpointEnv` is unset or empty. No request was made                                                                                                                                                                                                          | `converter`; `keyEnv` (the name, never the value) when it is a conventional name                                                                                                                                                                                                                                                                                      |
| `page_failed`        | [Capturing a page](capture.md#errors-and-warnings) failed for a reason of its own, such as a 404                                                                                                                                                                                               | `service`, `reason`; when known, `status`, `serviceCode` and `credits`                                                                                                                                                                                                                                                                                                |
| `service_failed`     | A service failed, was too slow or refused the key: one that [captures pages](capture.md#errors-and-warnings), [transcribes](media.md#transcribe-with-a-hosted-service) or that you [wrapped yourself](recipes.md#what-goes-wrong)                                                              | The same                                                                                                                                                                                                                                                                                                                                                              |

A hosted converter turns a request failure into `convert_failed` with the key removed from the message. When the service refuses the key (HTTP 401 or 403), the message names the variable in your `keyEnv`, not the service's own text. [hosted.md](hosted.md) covers `hosted_not_named` and `credential_missing`.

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
| `paid`                | True when using it costs money; it then runs only when named.                                                                                                                                                                                                                                            |
| `options`             | Optional. The settings that change the output (a model, say); they are part of the cache key of a non-deterministic converter.                                                                                                                                                                           |
| `selectsPages`        | Optional. True for a converter that leaves the machine and honours `input.pages`. Without it a call with `pages` fails with `invalid_input`, so that a whole file is never sent and paid for by mistake. A local converter may ignore `input.pages`: the pipeline drops the other pages from its result. |
| `deterministic`       | True when the same input and revision always give the same output.                                                                                                                                                                                                                                       |
| `available()`         | Whether it can run here.                                                                                                                                                                                                                                                                                 |
| `unavailableReason()` | Optional. Why `available()` is false, such as a missing peer with its install command or a load error; it goes into the `unavailable` error.                                                                                                                                                             |
| `estimate(input)`     | Returns an `Estimate` without converting.                                                                                                                                                                                                                                                                |
| `convert(input)`      | Returns a `ConverterResult`: an mdast tree, anchors, warnings, assets and optional metadata and children.                                                                                                                                                                                                |

When `ConverterInput.keepAssets` is true, return the bytes of each listed asset in `ConverterResult.assetBytes`, a `Map<string, Uint8Array>` keyed by `sha256`. A converter that ignores `keepAssets` is allowed: its assets have no entry. The built-in `anydoc` (office and EPUB images) `email` (attachments) and `archive` (files) converters return their bytes.

`ConverterInput.signal` aborts when the caller cancels or the time limit passes; hand it to any request or child process.

A converter returns a tree, not a string. Each top-level block carries its anchor ids in `data.anchors`. The package writes the Markdown with one serializer and fixed options (`-` bullets, `*` emphasis, fenced code, ATX headings) and computes the segments, so every converter's output has the same style and exact offsets. Adjacent blocks with the same anchors share one segment. Set `data.generated` on a block that a model wrote about the source, such as a summary: its segment then has `source: "generated"`.

Selection, for the detected type:

1. With `converter` set, that converter is used. It must exist, accept the type and be available.
2. Otherwise the first available converter that stays on the machine and is free is used, in registration order.
3. A converter that leaves the machine or is `paid` is never picked on its own. If only such converters accept the type, the call fails with `hosted_not_named`.

The built-in converters are all local, free and deterministic:

| Id          | Accepts                                                               |
| ----------- | --------------------------------------------------------------------- |
| `markdown`  | Markdown                                                              |
| `html`      | HTML                                                                  |
| `csv`       | CSV, TSV                                                              |
| `xlsx`      | XLSX, XLSM                                                            |
| `captions`  | WebVTT, SRT                                                           |
| `liteparse` | PDF, PNG, JPEG, TIFF, WebP, BMP, GIF, SVG, HEIC, HEIF                 |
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

`available()` returns `{ converters, missing }`: the ids of the built-in converters that can run here, in registry order, and one `MissingPeer` per package that cannot be used. After a plain install `liteparse` is in `converters` and `missing` is empty; `missing` names LiteParse only when it cannot load here, with its load error. The hosted SDK peers stay optional, and so does `libheif-js`, the HEIC decoder: `missing` does not list it. Without it, converting a HEIC fails with `unavailable`.

| Field       | Meaning                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------- |
| `name`      | The package, such as `@llamaindex/liteparse`.                                                         |
| `version`   | The pinned version, `2.26.0`.                                                                         |
| `install`   | The command that installs the pinned version.                                                         |
| `converter` | The converter it enables.                                                                             |
| `found`     | The installed version, when it is not the pinned one.                                                 |
| `error`     | Why the pinned version, though installed, failed to load (no prebuilt binary for this platform, say). |

`describe()` returns, for each media type a built-in converter accepts, `{ mediaType, converter, candidates }`: `converter` is what `convert()` picks without a named converter (absent when none can run), and `candidates` lists every converter that accepts the type, in order. `describe({ converters })` adds your converters, such as hosted ones, after the built-ins, as `convert` does. Each route also has `hosted`, the ids of the candidates that leave the machine; `converter` is never one of them.

Save this as `peers.mjs`:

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
markdown, html, article, csv, xlsx, captions, liteparse, pdf, anydoc, email, text, calendar, archive
{
  mediaType: 'application/pdf',
  converter: 'liteparse',
  candidates: [ 'liteparse', 'pdf' ],
  hosted: []
}
```

## Hosted converters

Ten converters send the file to a hosted service. One transcribes audio and video in the cloud, with ElevenLabs, AssemblyAI, Deepgram, OpenRouter, the Vercel AI Gateway or the Cloudflare AI Gateway, one asks a vision model to describe pictures and charts, one asks a model what a video shows, and the others are OCR and layout services. They run only when you pass them in `converters` and name one in `converter`. [hosted.md](hosted.md) helps you choose one and covers each service, its options, keys, retention, prices and caching.

## Chunks, outlines and citations

These work on any canonical document, just converted or read back from a store.

`chunk(document, options)` splits a document and its `children` into pieces for a search index. A chunk stays on one page, slide or sheet and in one section, so its `headings` are true of all its text. A heading with no text of its own goes with the section after it. A run of headings too long for one chunk is cut between headings. To make fuller chunks from short sections, join neighbours whose `headings` begin alike. A block that does not fit is cut at a sentence, else at a space, and inside a word only when nothing else fits; rows, list items and lines of code stay whole while they fit. No text is lost.

| Option     | Effect                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `maxChars` | Most characters of Markdown in a chunk. Default 2000.                                                                                      |
| `size`     | Instead of `maxChars`: a function that gives the size of a piece in your own unit, such as a model's tokens. It must not return a promise. |
| `max`      | Largest `size` of a chunk. Goes with `size`.                                                                                               |
| `overlap`  | Most that a chunk may repeat of the one before it when a long paragraph is cut, in the same unit. Default 0.                               |

`size` gets the fields `text`, `plain`, `headings`, `header` and `path` as the finished chunk will have them, so count exactly what you will use, including what you put in front of it. Every chunk returned has a `size` of at most `max`. Only pieces near that size are measured, about five for each chunk. When not even one character fits beside the headings, `chunk` throws `invalid_input`. [recipes.md](recipes.md#chunk-by-tokens) has an example.

Each chunk holds:

| Field          | Holds                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `path`         | Which document it is in, as indexes into `children`: `[]` for the file itself, `[0]` for its first attachment.          |
| `start`, `end` | Offsets into that document's `markdown`. `text` is the slice between them.                                              |
| `plain`        | The same as plain text: no escapes or marks, and each row of a table as `column: value` pairs, so it needs no `header`. |
| `headings`     | The titles its text stands under, outermost first. Put them in front of the text you embed.                             |
| `kinds`        | The kinds of block in it: `heading`, `paragraph`, `list`, `table`, `code`, `quote` or `other`.                          |
| `anchors`      | Where it came from. The range of a sheet is narrowed to the chunk's own rows when they match the range one to one.      |
| `header`       | The header row, when the chunk continues a table that an earlier chunk began.                                           |

`outline(document)` lists the headings: `level`, `title`, `path` (the titles above it and its own), `anchors`, and the `start` and `end` of its section. Use it to show what is in a long file, then read one section with `markdown.slice(start, end)`.

`markdownToText(markdown)` gives the plain text of a whole document, of a segment's `markdown.slice(start, end)` or of a chunk's `header`. A chunk has its own in `plain`. Use it for a search index or a snippet, where `R\&D` should read `R&D`. Escapes and marks are gone, a link is its label, an image its alternative text. In Markdown that `convert` made, no text a reader sees is dropped. What is not text is: a tag outside code, so `<kbd>K</kbd>` reads `K`, a comment, a footnote's mark and a task's box. In Markdown from elsewhere, a block of raw HTML is left out with its text; `convert` turns such a block into Markdown, so convert that file first. A table's row is one line that names its columns, such as `city: Oslo; ferries: 12`, without its empty cells. When a column has no values, a line with the names of all the columns comes first. A first row that is data, with a number above numbers, or a title above wider rows names nothing, and the rows are then bare values. Without a header, as in the `text` of a later chunk of a table, the row is its values with a tab between them. Keep the Markdown and its offsets beside it: they are what citations point into.

`htmlToText(html)` does the same for a piece of HTML that is not a file, such as a feed's description. It leaves out scripts, styles and hidden parts, never throws, and treats a line break in the source as a space, as a browser does.

`chunk`, `outline`, `markdownToText` and `htmlToText` run in the calling thread, with no time limit. The time they take grows in step with the length of the text, whatever is in it, so a hostile file cannot stop a server with a small input. For that, a paragraph or cell with over 4,000 marks such as `*` and `[` is read as plain characters, and so are quotes and lists more than 100 deep. For a very large file, call them in a worker. `chunk` also calls your `size`, whose time is yours.

`cite(anchors)` writes anchors for a person: `page 4`, `slide 2`, `Budget!A1:B3`, `00:01:05–00:02:10` or a section's name; it is empty for no anchors.

## Other exports

| Export                                                                                                                                                                                                                                                   | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `canonicalDocumentSchema`                                                                                                                                                                                                                                | The JSON Schema (draft 2020-12) of the output. See [format.md](format.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `chunk`, `outline`, `cite`, `markdownToText`, `htmlToText`                                                                                                                                                                                               | See [Chunks, outlines and citations](#chunks-outlines-and-citations).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `serialize(tree)`                                                                                                                                                                                                                                        | Writes an mdast tree as Markdown and returns `{ markdown, segments }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `toMarkdownOptions`                                                                                                                                                                                                                                      | The fixed `mdast-util-to-markdown` options `serialize` uses.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `azureDocumentIntelligenceConverter`, `azureContentUnderstandingConverter`, `googleDocumentAiConverter`, `textractConverter`, `contextDevConverter`, `jinaReaderConverter`, `mistralOcrConverter`, `reductoConverter`, `visionConverter`, `visionPrompt` | The [hosted converters](#hosted-converters) and the fixed prompts of the vision one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `memoryCache`, `directoryCache`, `cacheKey`, `priceTable`                                                                                                                                                                                                | The [cache](hosted.md#caching) constructors and key, and the price table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `AnchorBook`                                                                                                                                                                                                                                             | Hands out anchor ids `a1`, `a2`, … and reuses the id of an identical anchor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `markdownConverter`, `htmlConverter`, `articleConverter`, `csvConverter`, `xlsxConverter`, `captionsConverter`, `pdfConverter`, `anydocConverter`, `emailConverter`, `liteparseConverter`, `textConverter`, `calendarConverter`, `archiveConverter`      | The built-in converters.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Types                                                                                                                                                                                                                                                    | `CanonicalDocument` and its parts, `Converter`, `ConverterInput`, `ConverterResult`, `Estimate`, `Hints`, `OcrOptions`, `ConvertInput`, `ConvertOptions`, `ConvertAssetsOptions`, `DocumentWithAssets`, `PageRanges`, `Chunk`, `ChunkPiece`, `ChunkOptions`, `OutlineEntry`, `BlockKind`, `Limits`, `ErrorCode`, `ErrorDetails`, `Availability`, `MissingPeer`, `MediaTypeRoute`, `HostedOptions`, `HostedService`, `HostedServiceOptions`, `ServiceRequest`, `ServiceReply`, `ServiceFault`, `AzureOptions`, `AzureDocumentIntelligenceOptions`, `AzureContentUnderstandingOptions`, `GoogleDocumentAiOptions`, `TextractOptions`, `ContextDevOptions`, `JinaReaderOptions`, `MistralOcrOptions`, `ReductoOptions`, `VisionOptions`, `VisionRoute`, `ConversionCache`, `CachedConversion`, `CacheKeyParts`, `PriceEntry`, `PriceQuote`, `Retention`. |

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
  durationS?: number;
  durationExact?: boolean;
  calls?: number;
  price?: PriceQuote | "unknown";
}

export interface Hints {
  mediaType?: string;
  encoding?: string;
  language?: string;
  url?: string;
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

export declare const articleConverter: Converter;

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

export interface HostedServiceOptions {
  id: string;
  keyEnv: string;
  auth?: (key: string) => Record<string, string>;
  explain?: (reply: ServiceReply) => ServiceFault | undefined;
  fetch?: typeof fetch;
}

export interface ServiceReply {
  status: number;
  body: unknown;
}

export interface ServiceFault {
  code?: ErrorCode;
  reason?: string;
  message?: string;
  details?: ErrorDetails;
}

export interface ServiceRequest {
  method?: string;
  headers?: Record<string, string>;
  body?: string | FormData | Blob | Uint8Array<ArrayBuffer>;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxReplyBytes?: number;
}

export interface HostedService {
  readonly id: string;
  available(): boolean;
  request(url: string, request?: ServiceRequest): Promise<unknown>;
}

export declare function hostedService(options: HostedServiceOptions): HostedService;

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
  keyFrames?: "scenes" | "all";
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
  accountId?: string;
  id?: string;
  dpi?: number;
  liteparse?: () => Promise<LiteParseModule | undefined>;
}

export type VisionRoute = "vercel-ai-gateway" | "openrouter" | "cloudflare-ai-gateway";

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
  usdPerHour?: number;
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
  asset?: string;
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
  source?: "generated";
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
  asset?: string;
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
export declare function htmlToText(html: string): string;

export declare function markdownToText(markdown: string): string;

export declare function chunk(document: CanonicalDocument, options?: ChunkOptions): Chunk[];

export declare function cite(anchors: readonly Anchor[]): string;

export declare function outline(document: CanonicalDocument): OutlineEntry[];

export interface Chunk extends ChunkPiece {
  start: number;
  end: number;
  kinds: BlockKind[];
  anchors: Anchor[];
}

export interface ChunkOptions {
  maxChars?: number;
  size?: (piece: ChunkPiece) => number;
  max?: number;
  overlap?: number;
}

export interface ChunkPiece {
  path: number[];
  text: string;
  plain: string;
  headings: string[];
  header?: string;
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
  | "page_failed"
  | "service_failed"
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
    readonly asset: {
      readonly type: "string";
      readonly minLength: 1;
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
        readonly source: {
          readonly enum: readonly ["generated"];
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
        readonly asset: {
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
