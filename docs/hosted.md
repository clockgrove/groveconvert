# Hosted converters

GroveConvert converts documents, images and captions on your machine, and [audio and video](media.md) once you add a speech model. A hosted converter sends the file to a service instead: for descriptions of pictures, charts and videos, which no local engine gives, for transcription in the cloud, and for a service's own OCR and layout analysis. Each returns the same [document format](format.md), so chunking, citing and search need no change.

To read a web page by its address, see [capture.md](capture.md).

A hosted converter runs only from code, when you pass it in `converters` and name it in `converter`. The `groveconvert` command and its MCP server never use one. Until you name one the local converters run, and a type that only a hosted one accepts, such as audio, fails with `hosted_not_named`, whose `details` list the converters and say how to name one. With no hosted converter passed at all, such a type fails with `converter_missing`.

- [Choose by the job](#choose-by-the-job)
- [Install](#install)
- [Check the cost first](#check-the-cost-first)
- [Keys, retention and failures](#keys-retention-and-failures)
- [Compare services on one scan](#compare-services-on-one-scan)
- [Caching](#caching)
- [Prices](#prices)

## Choose by the job

Start from the file you have and what you need from it.

- **A whole PDF or Office file as Markdown, with only a key.** [`contextDevConverter`, `jinaReaderConverter`](hosted/context-dev-and-jina-reader.md). No anchors.
- **Describe pictures, charts and figures** in an image or on PDF pages, or read a page with zero data retention asked for. [`visionConverter`](hosted/vision.md), with a model you choose. `{ page }`.
- **Positions of blocks, and figure crops, from a PDF.** [`reductoConverter`](hosted/reducto.md). `{ page, bbox }`.
- **Read a scan or a hard layout, and cite the page.** [`mistralOcrConverter`](hosted/mistral-ocr.md), with a known price per page. `{ page }`.
- **The same, in a cloud account you already have.** [Azure](hosted/azure.md), [Google Cloud or AWS](hosted/google-and-textract.md). `{ page }` or `{ page, bbox }`.
- **Say what a video shows,** with its on-screen text and speech. [`videoConverter`](hosted/video.md), with a model you choose. `{ startS, endS }`.
- **Transcribe a recording in the cloud,** with timestamps. [A transcriber for the service you use](hosted/transcription.md), or [Azure Content Understanding](hosted/azure.md#audio-and-video). `{ startS, endS }`.

Each page says what the service takes, where the file goes and under which retention terms, the SDK to install, the options and the price.

Text in a scan, a screenshot or a photo needs no service: local OCR reads it. Reach for a hosted converter when the local result is not good enough, or when the job is not reading text at all, as with a chart. A recording needs no service either: [a local speech model](media.md) transcribes it.

For documents, [Context.dev](hosted/context-dev-and-jina-reader.md) is a simple one to start with. It takes PDFs and Office files, needs only a key, and reads scans with columns and tables well. It returns no anchors, so choose another service, such as Mistral OCR, when answers must cite a page. [Sign up with our referral link](https://link.context.dev/kirk-marple) for 10% off for a year. We earn 10% of what you pay in that year.

## Install

A service that has an SDK needs it installed; the others use the built-in `fetch`. Each service's page has the command, with the tested minimum version. An SDK can be updated within its npm caret range without a new GroveConvert. Without it, `convert` fails with `unavailable` and names the command.

## Check the cost first

`estimate()` reports the requests and the price, and makes no request. To try it without an account, install `@mistralai/mistralai@4.2.0`, leave `MISTRAL_API_KEY` unset and download a one-page scan:

```sh
curl -fLO https://raw.githubusercontent.com/clockgrove/groveconvert/main/test/fixtures/pdf/scanned.pdf
```

Save this as `hosted.mjs`:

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
$ node hosted.mjs scanned.pdf
1 0.004
credential_missing MISTRAL_API_KEY
```

`plan.price` is `"unknown"` for a service with no price per page; see [Prices](#prices).

## Keys, retention and failures

A service with no converter here can be [wrapped in one of your own](recipes.md#wrap-a-hosted-service).

Each hosted factory `fooConverter` takes `FooOptions`, based on `HostedOptions`. Credential fields end in `Env` and hold environment variable names. Use `keyEnv` for a single key or token. Textract has separate `accessKeyIdEnv`, `secretAccessKeyEnv` and optional `sessionTokenEnv` fields. Both Azure services also take `endpointEnv`.

| Option      | Meaning                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `keyEnv`    | Required. The name of the environment variable that holds the key. It is read when `convert` runs, not before.                             |
| `fetch`     | The `fetch` used for every request; default the global one. Inject it to route or fake requests.                                           |
| `retention` | `"zero"` or `"provider-terms"`. Defaults and support depend on the converter. An invalid value fails at construction with `invalid_input`. |

If any required credential variable is unset or empty, `convert` rejects with `credential_missing` (`details.converter`, `details.keyEnv`) before any request. A `keyEnv` that is not a valid variable name fails at construction. Errors name `keyEnv` only when it is a conventional name (`^[A-Z][A-Z0-9_]*$`), in case a key was passed as `keyEnv` by mistake; for any other value the message says that the given `keyEnv` is not a set environment variable and `details` has no `keyEnv`. The key's value never appears in an error, in `describe()` output or in a log; an SDK error becomes `convert_failed` with the key redacted and no `cause`. A key the service refuses (HTTP 401 or 403) gives `convert_failed` with `details.reason: "credential_rejected"`.

The speech transcribers, [page capture](capture.md) and a [service you wrap yourself](recipes.md#wrap-a-hosted-service) give `service_failed` instead of `convert_failed` for a fault of the service, with a `details.reason` that tells a refused key, a spent quota, a timeout and an outage apart.

A service that is busy is asked again up to three times: after HTTP 429 for any request, and after 503 only for one that reads, since a submission may already have been accepted and charged. The wait is the reply's `Retry-After`, or half a second that doubles, and never passes `timeoutMs`.

When `vision` cannot read some of the pages, the rest are returned with a `page_failed` warning for each. After two failures in a row it stops sending. The call fails only when no page could be read or the key is refused. A result with `page_failed` is not cached.

## Compare services on one scan

By default, LiteParse reads scanned PDFs locally using the bundled English OCR data. You can convert a scan without uploading it.

For hosted OCR, you can choose Mistral OCR, Reducto Parse or a vision model. Pass the available converters in `converters`. Only the one you name in `converter` uploads the file. Each reads its key from the environment variable you name in `keyEnv`.

```js
import { readFile } from "node:fs/promises";
import {
  convert,
  estimate,
  mistralOcrConverter,
  reductoConverter,
  visionConverter,
} from "@clockgrove/groveconvert";

const bytes = await readFile("scan.pdf");

// Mistral OCR: MISTRAL_API_KEY must be set when convert runs.
const mistral = mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention: "provider-terms" });
const plan = await estimate(bytes, { converters: [mistral], converter: "mistral-ocr" });
console.log(plan.calls, plan.price); // 1, and { usd, source, read } or "unknown"
const doc = await convert(bytes, { converters: [mistral], converter: "mistral-ocr" });

// Reducto Parse returns block locations and figure assets for PDFs.
const reducto = reductoConverter({ keyEnv: "REDUCTO_API_KEY", retention: "provider-terms" });
const parsed = await convert(bytes, { converters: [reducto], converter: "reducto" });
console.log(parsed.anchors, parsed.assets);

// A vision model through OpenRouter; the model is your choice. Requests ask for zero data
// retention by default (retention: "zero"), so the model needs a host that offers it;
// openai/gpt-5-mini has one. Pass retention: "provider-terms" to accept the host's own terms.
const vision = visionConverter({
  route: "openrouter",
  model: "openai/gpt-5-mini",
  keyEnv: "OPENROUTER_API_KEY",
});
const viaVision = await convert(bytes, { converters: [vision], converter: "vision" });
console.log(doc.producer.leavesMachine, viaVision.markdown);
```

`estimate` makes no request. The same bytes and options converted again come from the cache; pass `force: true` to ask again. A missing key rejects with `credential_missing` before any request.

What Mistral OCR and the vision converter return:

- **Anchors:** `{ page }`, 1-based, one per page. The Mistral OCR converter adds `{ page, bbox }` to each image it finds, `bbox` being `[x0, y0, x1, y1]` in PDF points, top-left origin.
- **Assets:** Mistral OCR returns the images of each page (`page-<n>-<id>`). The vision converter has none.
- **Metadata:** `pageCount`. The vision converter adds `properties.costUsd`, the US dollars its replies cost, when the route reports a cost for every reply.
- **Warnings:** `image_missing` (for example, when Mistral returns an image without bytes). With `assets: true`, the `asset` field of an `asset_over_limit` warning identifies the listed asset whose bytes exceeded a limit. `page_not_rendered` (vision, for a page LiteParse could not render; it is not sent). `page_failed` (vision, for a page the model did not answer for, or one not sent after two failures in a row).
- **Output varies:** the converters are not deterministic, so results are cached; see [Caching](#caching).

## Caching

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

## Prices

`estimate()` runs no request. For a hosted converter it adds `calls`, the requests a conversion would make, and `price`, either `{ usd, source, read }` (the cost for the pages or the length of the recording, the vendor page it came from and the date it was read) or `"unknown"`. Prices come from `priceTable`, a checked-in array of `PriceEntry` (`converter`, `model`, `usdPerPage`, `usdPerHour` for a service that charges by time, `source`, `read`, `note`). A rate is entered only from a vendor page that was read, and is `"unknown"` without one. Each service's page has its price.
