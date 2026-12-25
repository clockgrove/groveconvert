# Hosted converters

GroveConvert converts documents, images and captions on your machine, and [audio and video](media.md) once you add a speech model. Ten converters send a file to a hosted service instead: for descriptions of pictures, charts and videos, which no local engine gives, for transcription in the cloud, and for a service's own OCR and layout analysis. Each returns the same [document format](format.md), so chunking, citing and search need no change.

To read a web page by its address, see [capture.md](capture.md).

A hosted converter runs only from code, when you pass it in `converters` and name it in `converter`. The `groveconvert` command and its MCP server never use one. Until you name one the local converters run, and a type that only a hosted one accepts, such as audio, fails with `hosted_not_named`, whose `details` list the converters and say how to name one. With no hosted converter passed at all, such a type fails with `converter_missing`.

- [Choose by the job](#choose-by-the-job)
- [Install](#install)
- [Check the cost first](#check-the-cost-first)
- [Keys, retention and failures](#keys-retention-and-failures)
- [Context.dev and Jina Reader](#contextdev-and-jina-reader)
- [Mistral OCR](#mistral-ocr)
- [Reducto Parse](#reducto-parse)
- [Vision models](#vision-models)
- [Audio and video](#audio-and-video)
- [Describe a video](#describe-a-video)
- [Azure](#azure)
- [Google Document AI and Amazon Textract](#google-document-ai-and-amazon-textract)
- [Compare services on one scan](#compare-services-on-one-scan)
- [Caching](#caching)
- [Prices](#prices)

## Choose by the job

Start from the file you have and what you need from it.

| Job                                                        | Input                           | Converter                                                                                                                                                                                                                                     | Anchors                        |
| ---------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Transcribe a recording in the cloud, with timestamps       | Audio and video                 | [`elevenLabsTranscriber`, `assemblyAiTranscriber`, `deepgramTranscriber`, `openRouterTranscriber`, `vercelAiGatewayTranscriber` or `cloudflareAiGatewayTranscriber`](#audio-and-video), with a key, and for the last three a model you choose | `{ startS, endS }`             |
| The same, on Azure                                         | WAV, MP3, MP4                   | [`azureContentUnderstandingConverter`](#audio-and-video)                                                                                                                                                                                      | `{ startS, endS }`             |
| Describe pictures, charts and figures                      | PNG, JPEG, WebP, GIF, PDF pages | [`visionConverter`](#vision-models), with a model you choose                                                                                                                                                                                  | `{ page }`                     |
| Say what a video shows, with its on-screen text and speech | Video                           | [`videoConverter`](#describe-a-video), with a model you choose                                                                                                                                                                                | `{ startS, endS }`             |
| Read a scan or a hard layout, and cite the page            | PDF, PNG, JPEG, WebP, AVIF      | [`mistralOcrConverter`](#mistral-ocr), which has a known price per page                                                                                                                                                                       | `{ page }`                     |
| The same, inside a cloud account you already have          | PDF and images                  | [Azure Document Intelligence](#azure), [Google Document AI or Amazon Textract](#google-document-ai-and-amazon-textract)                                                                                                                       | `{ page }` or `{ page, bbox }` |
| Block positions and figure crops                           | PDF                             | [`reductoConverter`](#reducto-parse)                                                                                                                                                                                                          | `{ page, bbox }`               |
| A whole PDF or Office file as Markdown, with only a key    | PDF, DOCX, PPTX, XLSX           | [`contextDevConverter` or `jinaReaderConverter`](#contextdev-and-jina-reader)                                                                                                                                                                 | None                           |
| Zero data retention asked for on every request             | PDF, PNG, JPEG, WebP, GIF       | [`visionConverter`](#vision-models)                                                                                                                                                                                                           | `{ page }`                     |

Text in a scan, a screenshot or a photo needs no service: local OCR reads it. Reach for a hosted converter when the local result is not good enough, or when the job is not reading text at all, as with a chart. A recording needs no service either: [a local speech model](media.md) transcribes it.

For documents, [Context.dev](#contextdev-and-jina-reader) is a simple one to start with. It takes PDFs and Office files, needs only a key, and reads scans with columns and tables well. It returns no anchors, so choose another service, such as Mistral OCR, when answers must cite a page. [Sign up with our referral link](https://link.context.dev/kirk-marple) for 10% off for a year. We earn 10% of what you pay in that year.

What each converter sends, where, and under which retention terms:

| Converter                            | Sends                                                           | To                                                                                                               | Retention                                                                                                                              |
| ------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `contextDevConverter`                | PDF (OCR), DOCX, PPTX or XLSX bytes                             | Context.dev Parse                                                                                                | Defaults to `"provider-terms"`. Zero retention is unavailable.                                                                         |
| `azureDocumentIntelligenceConverter` | The file (PDF, PNG, JPEG, BMP, TIFF)                            | Your Azure resource, using `prebuilt-layout`                                                                     | Pass `retention: "provider-terms"` to accept your Azure terms.                                                                         |
| `azureContentUnderstandingConverter` | The file (PDF, PNG, JPEG, TIFF, WAV, MP3, MP4)                  | An analyzer on your Azure resource                                                                               | Pass `retention: "provider-terms"` to accept your Azure terms.                                                                         |
| `elevenLabsTranscriber`              | The audio or video file                                         | ElevenLabs Speech to Text; model `scribe_v3` by default                                                          | Defaults to `"provider-terms"`. `"zero"` works only for an enterprise account; another gets `unavailable` with `no_zero_retention`.    |
| `assemblyAiTranscriber`              | The audio or video file                                         | AssemblyAI upload and transcript; model `assemblyai-stt-3-7`                                                     | Only `"provider-terms"`. AssemblyAI has no per-request way to keep nothing, so `"zero"` is `invalid_input`.                            |
| `deepgramTranscriber`                | The audio or video file                                         | Deepgram pre-recorded speech to text; model `nova-3` by default                                                  | Defaults to `"provider-terms"`: Deepgram may keep requests for its Model Improvement Program. `"zero"` sends `mip_opt_out=true`.       |
| `openRouterTranscriber`              | The audio or video file                                         | The model you choose, through OpenRouter                                                                         | Defaults to `"provider-terms"`. `"zero"` sends `provider.zdr: true`; a model with no such endpoint fails.                              |
| `vercelAiGatewayTranscriber`         | The audio or video file                                         | The model you choose, through the Vercel AI Gateway                                                              | Defaults to `"provider-terms"`. `"zero"` sends `providerOptions.gateway.zeroDataRetention: true`; a model with no such provider fails. |
| `cloudflareAiGatewayTranscriber`     | The audio or video file                                         | `elevenlabs/scribe-v3`, `xai/grok-stt` or `@cf/openai/whisper-large-v3-turbo`, through the Cloudflare AI Gateway | Defaults to `"provider-terms"`. `"zero"` only for `@cf/openai/whisper-large-v3-turbo`; the others fail at construction.                |
| `googleDocumentAiConverter`          | The file (PDF, PNG, JPEG)                                       | Google Document AI Layout Parser                                                                                 | Pass `retention: "provider-terms"` to accept your Google Cloud terms.                                                                  |
| `textractConverter`                  | The file (single-page PDF, PNG, JPEG)                           | Amazon Textract AnalyzeDocument with layout and tables                                                           | Pass `retention: "provider-terms"` to accept your AWS terms.                                                                           |
| `jinaReaderConverter`                | Base64 PDF in JSON or multipart DOCX, PPTX or XLSX              | Jina Reader                                                                                                      | Defaults to `"provider-terms"`. Zero retention is unavailable.                                                                         |
| `mistralOcrConverter`                | The file (PDF, PNG, JPEG, WebP, AVIF)                           | The Mistral API; model `mistral-ocr-latest` by default                                                           | Your Mistral account's terms. The API has no per-request flag, so you pass `retention: "provider-terms"`.                              |
| `reductoConverter`                   | The PDF                                                         | Reducto Parse                                                                                                    | Pass `retention: "provider-terms"` to accept your Reducto account's terms.                                                             |
| `visionConverter`                    | Each page as an image, or the image (PDF, PNG, JPEG, WebP, GIF) | The model you choose, through the Vercel AI Gateway, OpenRouter or Cloudflare AI Gateway                         | Each request asks for zero data retention; through Cloudflare, only `@cf/` models can have it. `retention: "provider-terms"` opts out. |
| `videoConverter`                     | The video, or parts of it as smaller MP4s                       | The model you choose, through the Vercel AI Gateway, OpenRouter or Cloudflare AI Gateway                         | As `visionConverter`. A `transcriber` that sends the file away under `"provider-terms"` makes the whole `"provider-terms"`.            |

## Install

Each service needs its SDK, except Content Understanding, the six speech transcribers (ElevenLabs, AssemblyAI, Deepgram, OpenRouter, the Vercel AI Gateway and the Cloudflare AI Gateway) and Jina Reader, which use the built-in `fetch`. These are the tested minimum versions. Each SDK accepts updates within its npm caret range without a new GroveConvert.

```sh
npm install @aws-sdk/client-textract@3.1194.0   # for textractConverter
npm install @azure-rest/ai-document-intelligence@1.1.0   # for azureDocumentIntelligenceConverter
npm install @google-cloud/documentai@10.4.1   # for googleDocumentAiConverter
npm install context.dev@3.44.1                 # for contextDevConverter
npm install @mistralai/mistralai@4.2.0          # for mistralOcrConverter
npm install reductoai@0.22.0                    # for reductoConverter
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109   # for visionConverter
```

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

## Context.dev and Jina Reader

Install `context.dev@3.44.1` for Context.dev. Jina Reader needs no extra package. Set the selected service's key in the named environment variable. Only the selected service receives the PDF. The same example works with DOCX, PPTX and XLSX files. Both services use their own retention terms.

```js
import { readFile } from "node:fs/promises";
import {
  contextDevConverter,
  jinaReaderConverter,
  convert,
  estimate,
} from "@clockgrove/groveconvert";

const bytes = await readFile("document.pdf");
const context = contextDevConverter({ keyEnv: "CONTEXT_API_KEY" });
const jina = jinaReaderConverter({ keyEnv: "JINA_API_KEY" });
const options = { converters: [context, jina], converter: "context-dev" }; // or "jina-reader"
const plan = await estimate(bytes, options);
console.log(plan.calls, plan.price); // 1, "unknown"
const doc = await convert(bytes, options);
console.log(doc.markdown, doc.metadata);
```

```ts
contextDevConverter(options: ContextDevOptions): Converter
jinaReaderConverter(options: JinaReaderOptions): Converter
```

Both accept PDF, DOCX, PPTX and XLSX uploads and take `HostedOptions` plus an optional `id` (default `"context-dev"` or `"jina-reader"`, respectively). Only `keyEnv` is required. Both default to `retention: "provider-terms"` and reject `"zero"` at construction with `invalid_input`. Each estimates one request at an unknown price and counts PDF pages locally. For Office files, both report `pages: 1` and `pagesExact: false`. A cache miss uploads the entire file in one POST.

- Run `npm install context.dev@3.44.1` for [Context.dev Parse](https://docs.context.dev/parse/overview). The SDK sends raw bytes with the detected file extension and enables OCR only for PDFs. Its [ParseHandleResponse](https://unpkg.com/context.dev@3.44.1/resources/parse.d.ts) specifies GitHub Flavored Markdown in `markdown`. The response's `type` becomes `metadata.properties.type`.
- [Jina Reader](https://r.jina.ai/docs) uses the runtime's `fetch` without an SDK. It posts a base64 PDF in the JSON field `pdf` or Office bytes in the multipart field `file` to `https://r.jina.ai/`. It accepts no URL. [Reader’s upload guide](https://github.com/jina-ai/reader/blob/main/cookbooks.md#pdf-and-office-files) describes its server-side use of LibreOffice for Office files. GroveConvert reads Markdown from `data.content`. Nonempty `data.title` and `data.description` become `metadata.title` and `metadata.properties.description`.

Both return whole-document Markdown without page anchors or extracted assets. Tables depend on the Markdown the service returns. Context.dev enables OCR only for PDFs and maps the response type to `metadata.properties.type`. Jina Reader supplies `metadata.title` and `metadata.properties.description` when present and nonempty. Both default to provider terms and cache non-deterministic results.

## Mistral OCR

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

## Reducto Parse

```sh
npm install reductoai@0.22.0
```

```ts
reductoConverter(options: ReductoOptions): Converter
```

Pass `keyEnv` and `retention: "provider-terms"` to accept your Reducto account's retention terms. Any other retention value or omission fails at construction with `invalid_input`. The optional `fetch` lets you supply the HTTP transport, for example to replay responses in tests.

Name `converter: "reducto"` to send a PDF. The estimate counts two calls, one upload and one Parse request. Downloading a result or individual figure crops can require additional requests.

Blocks appear in chunk order, including Markdown tables. A chunk without blocks contributes its own Markdown. Block anchors use 1-based `page` and normalized `bbox` coordinates `[left, top, right, bottom]`, measured from the top left as fractions of page width and height. Figure crops become assets.

Each crop download is capped at the larger of 100 MiB and `maxBytes`. A missing crop or one that exceeds this cap produces an `image_missing` warning. With `assets: true`, a downloaded crop that exceeds the [asset limits](api.md#limits) stays listed in `document.assets`. Its bytes are omitted from the map and the document gets an `asset_over_limit` warning.

## Vision models

```sh
npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109
```

```ts
visionConverter(options: VisionOptions): Converter
```

| Option            | Meaning                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`, `fetch` | As above.                                                                                                                                                                                                                                                                 |
| `route`           | Required. `"vercel-ai-gateway"` (`https://ai-gateway.vercel.sh/v1`), `"openrouter"` (`https://openrouter.ai/api/v1`) or `"cloudflare-ai-gateway"` (`https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1`).                                                    |
| `accountId`       | Required for `"cloudflare-ai-gateway"`: the 32-character hexadecimal Cloudflare account id. A missing or malformed one fails at construction with `invalid_input` and `details.option: "accountId"`, as does one given on another route. It is not part of the cache key. |
| `model`           | Required. The model id as the route names it. The model is yours to choose; none is built in.                                                                                                                                                                             |
| `id`              | Converter id; default `"vision"`.                                                                                                                                                                                                                                         |
| `dpi`             | Resolution of rendered pages; default 150.                                                                                                                                                                                                                                |

It accepts PDF, PNG, JPEG, WebP and GIF. Each reply is Markdown, anchored by page. The prompt asks for an italic description line only for a figure on the page (a chart, diagram, photograph or drawing), and for no line when there is none.

Each PDF page is rendered to an image and sent alone, which uses LiteParse (`@llamaindex/liteparse`, see [formats.md](formats.md#pdf-and-images-with-liteparse)). Each reply is anchored by the page LiteParse rendered; a page it could not render is not sent and gets a `page_not_rendered` warning. An image is sent as it is. `estimate()` reports `calls: 1` for an image, else one per page. The prompt is exported as `visionPrompt`; a change to it comes with a new `revision`.

On the Vercel AI Gateway and OpenRouter, with `retention: "zero"` (the default) every request asks the route for zero data retention, with no provider pinned: on the Vercel AI Gateway `providerOptions.gateway.zeroDataRetention: true`, on OpenRouter `provider.zdr: true`. A model the route cannot serve with zero data retention fails with `unavailable` and `details.reason: "no_zdr_host"`; choose one that it can, or pass `retention: "provider-terms"`. With `"provider-terms"` requests carry no retention requirement, so a model served only by hosts that retain data converts, and the provider's and host's own retention terms apply. `openai/gpt-5-mini`, the model in these examples, has zero-data-retention hosts on the Vercel AI Gateway and OpenRouter.

The Cloudflare AI Gateway route reads a Cloudflare API token from `keyEnv` (for example `CLOUDFLARE_API_TOKEN`; the account id may come from `CLOUDFLARE_ACCOUNT_ID`). The token needs the permission Workers AI: Read, for other makers' models too. The model is an id of the [Cloudflare model catalog](https://developers.cloudflare.com/ai/models/), spelled exactly as the catalog has it. An id that starts with `@cf/`, such as `@cf/google/gemma-4-26b-a4b-it`, is a model that Cloudflare hosts itself. Any other, such as `google/gemini-3.5-flash`, runs at its maker and needs prepaid Unified Billing credit on the account.

On this route `retention: "zero"` (the default) works only with `@cf/` models. Cloudflare has no setting for one request that makes another maker keep nothing, so any other model fails at construction with `invalid_input` and `details.option: "retention"`; pass `retention: "provider-terms"` to use it on its maker's terms. Every request carries `cf-aig-collect-log: false`, whatever the retention, so the gateway log keeps neither the request nor the response body. Cloudflare still logs every Unified Billing request, with its metadata and billing details, and the header does not change what Logpush exports. With `retention: "zero"` every request also carries `cf-aig-skip-cache: true`, because Cloudflare's cache would store the content. The route has been tried against the live service with two `@cf/` models, and not with models of other makers.

When the route reports what each reply cost (`usage.cost`, in US dollars; the Vercel AI Gateway and OpenRouter do, and Cloudflare's reply is not documented to), the sum is recorded in the document's `metadata.properties.costUsd`, but only when every reply reported one. A cached result keeps the cost and the `producer` of the conversion that produced it.

## Audio and video

Seven services transcribe: ElevenLabs, AssemblyAI, Deepgram, OpenRouter, the Vercel AI Gateway, the Cloudflare AI Gateway and Azure Content Understanding. To do it on your own machine, see [media.md](media.md).

|           | `elevenLabsTranscriber`                                                        | `azureContentUnderstandingConverter`               |
| --------- | ------------------------------------------------------------------------------ | -------------------------------------------------- |
| Import it | From `@clockgrove/groveconvert/media`, and pass it to `transcriptionConverter` | From `@clockgrove/groveconvert`                    |
| Needs     | A key                                                                          | A Microsoft Foundry resource                       |
| Takes     | Every audio and video type that GroveConvert detects                           | WAV, MP3, MP4                                      |
| Gives     | A paragraph for each sentence, with its speaker when there are several         | The same, with summaries, and key frames for video |
| Price     | $0.20 for each hour                                                            | `"unknown"`                                        |
| Retention | Defaults to `"provider-terms"`; `"zero"` works for an enterprise account       | Pass `retention: "provider-terms"`                 |

ElevenLabs sends the file as it is and needs only a key. AssemblyAI uploads the file as it is and needs only a key. Deepgram sends the file as it is in one `POST https://api.deepgram.com/v1/listen` and needs only a key. OpenRouter sends the file as a multipart form and needs a key and a model you choose. The Vercel AI Gateway sends the file as base64 in a JSON body to `POST https://ai-gateway.vercel.sh/v4/ai/transcription-model` and needs a key and a model you choose. The Cloudflare AI Gateway sends it to `POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run`, as base64 in JSON, and needs a token, an `accountId` and one of three models. ElevenLabs takes every audio and video type that GroveConvert detects; for the others, the types are the service's or the model's to say. All have been tried against the live service.

| Service               | Key variable           | Model                                                                         | Size limit                                                    | Price                                         | Zero retention                                                |
| --------------------- | ---------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| ElevenLabs            | `ELEVENLABS_API_KEY`   | `scribe_v3`                                                                   | 5 GB                                                          | $0.20 for each hour                           | Enterprise account only                                       |
| AssemblyAI            | `ASSEMBLYAI_API_KEY`   | `assemblyai-stt-3-7`                                                          | 2.2 GB                                                        | $0.21 for each hour, $0.23 with speakers      | Not available                                                 |
| Deepgram              | `DEEPGRAM_API_KEY`     | `nova-3`                                                                      | 2 GB                                                          | $0.258 for each hour, speakers included       | `mip_opt_out=true`                                            |
| OpenRouter            | `OPENROUTER_API_KEY`   | You choose                                                                    | 25 MB                                                         | `"unknown"`: priced per token                 | `provider.zdr`                                                |
| Vercel AI Gateway     | `AI_GATEWAY_API_KEY`   | You choose                                                                    | 400,000,000 bytes, set by this package                        | `"unknown"`: priced per second in the catalog | `providerOptions.gateway.zeroDataRetention`                   |
| Cloudflare AI Gateway | `CLOUDFLARE_API_TOKEN` | `elevenlabs/scribe-v3`, `xai/grok-stt` or `@cf/openai/whisper-large-v3-turbo` | 18,749,925 bytes for scribe and grok, 400,000,000 for whisper | $0.19998, $0.10002 or $0.03078 for each hour  | Whisper only; every request sends `cf-aig-collect-log: false` |

[media.md](media.md#transcribe-with-a-hosted-service) has the script and the options for each. For another speech service, [wrap it](media.md#use-your-own-transcriber): that takes about 40 lines.

`azureContentUnderstandingConverter` needs no extra package. It needs a Microsoft Foundry resource in a [region that has Content Understanding](https://learn.microsoft.com/en-us/azure/ai-services/content-understanding/language-region-support), with a small completion model such as `gpt-4.1-mini` deployed on it, and an embedding model for documents. Name them once in the resource's [defaults](https://learn.microsoft.com/en-us/azure/ai-services/content-understanding/concepts/models-deployments), as `prebuilt-analyzer-completion-mini` and `prebuilt-analyzer-embedding`; the error says so when one is missing. A new subscription may have no quota for a model in one region and some in another.

It picks the analyzer by type: `prebuilt-audioSearch` for audio, `prebuilt-videoSearch` for video and `prebuilt-documentSearch` for PDFs and images. Set `analyzerId` to use another, such as your own. `prebuilt-audio`, `prebuilt-video` and `prebuilt-layout` need no model and write no summary.

An analysis can take longer than the recording, so raise `limits.timeoutMs`.

Set `AZURE_CU_ENDPOINT` to the resource's HTTPS origin and `AZURE_CU_KEY` to its key. Save this as `video.mjs`:

```js
import { readFile } from "node:fs/promises";
import { azureContentUnderstandingConverter, convert } from "@clockgrove/groveconvert";

const azure = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
});
const name = process.argv[2];
const doc = await convert(await readFile(name), { name, converters: [azure], converter: azure.id });
console.log(doc.markdown);
console.log(doc.anchors);
```

This is what it gives for a video of 22 seconds with three slides and one voice:

```console
$ node video.mjs clip.mp4
*The video begins with a quarterly review presentation showing key metrics: revenue of \$4.2 million and 318 customers. This segment includes multiple frames displaying the same slide with these figures.*

*The video transitions to a new slide titled 'Sales by region' showing a bar chart with three colored bars representing sales in North (blue), South (red), and East (green) regions. The bars vary in height, indicating different sales volumes across these regions.*

Speaker 1: I don't wish to see it anymore, observed Phoebe, turning away her eyes.

Speaker 1: It is certainly very like the old portrait.

*The video shifts to a slide titled 'Next steps' with a dark blue background and white text listing two action items: hiring two engineers and opening a Lisbon office. This segment focuses on future plans or strategic initiatives following the review and sales data presentation.*

[
  { id: 'a1', startS: 0.8, endS: 5.6 },
  { id: 'a2', startS: 7.9, endS: 14.2 },
  { id: 'a3', startS: 8.78, endS: 12.54 },
  { id: 'a4', startS: 13.1, endS: 15.18 },
  { id: 'a5', startS: 15.8, endS: 20.6 }
]
```

What it returns:

- **Speech:** one paragraph for each cue of the transcript, with the speaker in front and its own `{ startS, endS }` anchor, in seconds. The [transcript recipe](recipes.md#transcribe-a-recording-with-timestamps) shows one.
- **Summary:** a paragraph in italics at the start of what it is about: a whole audio file or document, or one part of a video. A video's summaries say what its pictures and slides show. The anchor covers the whole range.
- **Fields of your own analyzer:** a `Name: value` paragraph for each. When they are about the whole file they are also in `metadata.properties` with their types, to filter on: a list as an array of strings, an object only as text.
- **What a model wrote:** the segment of a summary or a field has `source: "generated"`, so you can tell it from what was said or printed.
- **Key frames:** with `assets: true`, JPEG assets named by their time in milliseconds, such as `keyFrame.7900.jpg`, each with a time anchor. You get one after each cut, one at the start of each part and one every 10 seconds between. For the cuts, an analyzer of your own needs `returnDetails: true`. `keyFrames: "all"` gives every one, about one a second. Without `assets: true` none is listed. `image_missing` says when one could not be fetched.
- **Metadata:** `language` when every phrase of the transcript is in the same one, and `width` and `height` of a video in `properties`. `estimate()` reports `pages: 1` with `pagesExact: false` and an unknown price.

A recording takes longer than a page, so raise `limits: { timeoutMs }` above the default 60 seconds, and save the operation id so a timeout does not cost a second upload: see [Azure](#azure) and the [transcript recipe](recipes.md#transcribe-a-recording-with-timestamps). To search a transcript, pass the document to `chunk` like any other; `cite` writes a chunk's place as `00:01:05–00:02:10`. Other types, such as M4A and MOV, need the [local converter](media.md#transcribe).

## Describe a video

A transcript holds what is said. `videoConverter` sends the video to a model that watches it, and returns what each scene shows, the text on screen and what is said, so that search finds a slide or a scene that nobody describes aloud. It needs a key and no extra package. Save this as `watch.mjs`:

```js
import { readFile } from "node:fs/promises";
import { cite, convert } from "@clockgrove/groveconvert";
import { videoConverter } from "@clockgrove/groveconvert/media";

const video = videoConverter({
  route: "openrouter", // or "vercel-ai-gateway", or "cloudflare-ai-gateway" with an accountId
  model: "google/gemini-3.5-flash",
  keyEnv: "OPENROUTER_API_KEY",
  ffmpeg: process.env.FFMPEG, // cuts a long video; a short MP4 needs none
});
const doc = await convert(await readFile(process.argv[2]), {
  converters: [video],
  converter: "video",
  limits: { timeoutMs: 600_000 },
});
for (const { start, end, anchors } of doc.segments) {
  console.log(cite(doc.anchors.filter((a) => anchors.includes(a.id))));
  console.log(doc.markdown.slice(start, end));
}
```

For a video of 22 seconds that shows three slides:

```console
$ node watch.mjs review.mp4
00:00:00–00:00:07
*A slide with a white background shows the title "Quarterly review" and two bullet points: "Revenue: \$4.2M" and "Customers: 318".*
00:00:00–00:00:07
> Quarterly review\
> Revenue: \$4.2M\
> Customers: 318
00:00:07–00:00:15
*A slide with a white background shows a bar chart titled "Sales by region". The chart has three bars: a blue bar for "North", a red bar for "South", and a green bar for "East".*
00:00:07–00:00:15
> Sales by region\
> North\
> South\
> East
00:00:08–00:00:15
Well, I don't wish to see it anymore, observed Phoebe, turning away her eyes. It is certainly very like the old portrait.
00:00:15–00:00:22
*A slide with a dark blue background shows the title "Next steps" and a numbered list: "1. Hire two engineers" and "2. Open the Lisbon office".*
00:00:15–00:00:22
> Next steps\
> 1\. Hire two engineers\
> 2\. Open the Lisbon office
```

What is seen is in italics, with `source: "generated"` on its segment, text on screen is a quote, and speech is a plain paragraph, with the speaker in front when the video names one. Each has a `{ startS, endS }` anchor.

| Option                                     | Meaning                                                                                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route`, `model`, `accountId`, `retention` | As for [`visionConverter`](#vision-models). The model must take video.                                                                                        |
| `keyEnv`, `fetch`                          | As above.                                                                                                                                                     |
| `ffmpeg`                                   | FFmpeg's path. Needed for a video that is longer than `partS`, over 15 MB, or not MP4.                                                                        |
| `partS`                                    | The longest piece sent in one request, in seconds: 300 by default, and 60 through Cloudflare, which ends a request after 2 minutes.                           |
| `transcriber`                              | Any [transcriber](media.md#transcribe), local or hosted. It writes down the speech in place of the model: for a model that does not hear, or for exact times. |
| `id`                                       | Converter id; default `"video"`.                                                                                                                              |

**Models we tried**, on the same 22 seconds:

| Route      | Model                           | Speech | Scene times | Cost reported |
| ---------- | ------------------------------- | ------ | ----------- | ------------- |
| Vercel     | `google/gemini-3.5-flash`       | Yes    | Right       | $0.017        |
| OpenRouter | `google/gemini-3.5-flash`       | Yes    | Right       | $0.018        |
| Vercel     | `alibaba/qwen3.8-omni-flash`    | Yes    | Right       | $0.0008       |
| Cloudflare | `google/gemini-3.5-flash`       | Yes    | Within 1 s  | None          |
| Cloudflare | `@cf/qwen/qwen3.8-27b`          | No     | Right       | None          |
| Cloudflare | `@cf/google/gemma-4-26b-a4b-it` | No     | Often wrong | None          |

- **Cost.** 11 minutes through `google/gemini-3.5-flash` on Vercel cost $0.30, about $1.65 for each hour. `estimate` gives the length and the number of requests before anything is sent, and `price: "unknown"`, because the price is per token. `metadata.properties.costUsd` has the cost afterwards, when the gateway reports it and no paid `transcriber` ran.
- **Cloudflare.** Its own models do not hear, so pass a `transcriber`, such as `cloudflareAiGatewayTranscriber`. `google/gemini-3.5-flash` hears, and needs prepaid credit there and `retention: "provider-terms"`.
- **Times are the model's.** Take them as near, not exact. The warning `times_uncertain` marks a part whose times end before half of it.
- **Long videos** are cut into equal parts at two frames a second and at most 1280 pixels wide, four sent at a time. Times stay those of the whole video. A scene that a cut goes through appears in both parts.
- **Failures.** A part that could not be read gives the warning `part_failed` with its times, and the rest is returned and not cached. After two failures with nothing read, it stops. `reply_unreadable` means that the answer was not in the form asked for: try another model, or a smaller `partS`.
- **Limits.** `convert` stops after 60 seconds and takes 100 MiB unless you raise `timeoutMs` and `maxBytes`.

## Azure

Set the endpoint and key variables below to the HTTPS resource origins and keys for your Azure services. Install the Document Intelligence SDK for the PDF example.

```js
import { readFile } from "node:fs/promises";
import {
  azureContentUnderstandingConverter,
  azureDocumentIntelligenceConverter,
  convert,
} from "@clockgrove/groveconvert";

const layout = azureDocumentIntelligenceConverter({
  endpointEnv: "AZURE_DI_ENDPOINT",
  keyEnv: "AZURE_DI_KEY",
  retention: "provider-terms",
});
const scan = await convert(await readFile("scan.pdf"), {
  converters: [layout],
  converter: layout.id,
  assets: true,
});
console.log(scan.document.markdown, scan.assets.size);

const video = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
  onOperationId: (id) => console.log("Video operation", id),
});
const doc = await convert(await readFile("clip.mp4"), {
  converters: [video],
  converter: video.id,
});
console.log(doc.markdown, doc.segments, doc.anchors);
```

If conversion times out after submission, pass the saved id as `operationId` in the factory options and run the same example again for that file. Azure can return the result while the operation is still available.

Both Azure converters take `AzureOptions`, which extends `HostedOptions`. Set `retention: "provider-terms"` explicitly. Each request uses the key in `keyEnv` and the HTTPS resource origin in `endpointEnv`. Supply variable names only. The origin can end in a slash and must have no credentials, resource path, query or fragment.

- `azureDocumentIntelligenceConverter(options: AzureDocumentIntelligenceOptions)` has id `azure-document-intelligence`. Install `npm install @azure-rest/ai-document-intelligence@1.1.0`. The SDK sends the file to `prebuilt-layout` for Markdown and figures. Pass `assets: true` to `convert` to download figure bytes.
- `azureContentUnderstandingConverter(options: AzureContentUnderstandingOptions)` has id `azure-content-understanding` and uses REST with no optional peer. [Audio and video](#audio-and-video) says which analyzers it picks, the models they need and what it returns. `analyzerId` names another analyzer and `keyFrames` is `"scenes"` or `"all"`. For `analyzerId`, use 1–64 ASCII letters, digits, periods, underscores or hyphens. Audio and video transcripts have time anchors for individual WebVTT cues. Missing phrases appear in chronological order.

Use the optional `onOperationId(id)` callback to save the id after submission. To resume, construct the same converter with `operationId` and pass the original input. This polls the existing operation without uploading or invoking the callback again. Polling honors `Retry-After`, defaults to two seconds and stops at `limits.timeoutMs`. A cache hit skips submission, polling and the callback. Use `force: true` to bypass it. Cache keys include the environment variable names, analyzer or model and any operation id. Use a separate cache or force conversion if you change resources under the same variable names.

For Azure, `estimate` reports the minimum request count in `calls`. A new analysis takes two requests (submission and the first poll). Resuming takes one poll. Further polls and figure downloads can increase the total. TIFF, audio and video return `pages: 1` with `pagesExact: false`. A multipage TIFF can therefore be submitted before the converter checks `maxPages` against the result.

- Document Intelligence matches Markdown blocks to layout spans. Page anchors identify pages, and bounding boxes locate tables and figures in PDF points or image pixels. Figures are PNG assets. With `assets: true`, a figure over the byte limits produces an `asset_over_limit` warning.
- Content Understanding maps document Markdown to page anchors and records `pageCount`. For audio and video it links Markdown and transcript blocks to time anchors in seconds. A block can overlap several segments or phrases.

## Google Document AI and Amazon Textract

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

What they return:

- **Markdown** includes headings, paragraphs and GFM tables in layout order.
  - Google preserves heading levels 1–5, image OCR text and table captions. A `heading-3` block containing “Sales” becomes `### Sales`. Spanning cells leave covered positions blank, with column spans capped at 64.
  - Textract matches layout tables to structured tables by shared blocks, then by the greatest bounding box overlap on the same page. Unmatched layout tables retain their text. Each list item has its own anchor.
- **Anchors** identify each text block or table by its starting page and bounding box when available. See [coordinate units](format.md#anchors).
- **Metadata** includes `pageCount` when known. Neither converter returns assets or warnings.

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
- **Warnings:** `image_missing` and `asset_over_limit` (Mistral OCR, for an image that came without bytes or passes `maxBytes`). `page_not_rendered` (vision, for a page LiteParse could not render; it is not sent). `page_failed` (vision, for a page the model did not answer for, or one not sent after two failures in a row).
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

`estimate()` runs no request. For a hosted converter it adds `calls`, the requests a conversion would make, and `price`, either `{ usd, source, read }` (the cost for the pages or the length of the recording, the vendor page it came from and the date it was read) or `"unknown"`. Prices come from `priceTable`, a checked-in array of `PriceEntry` (`converter`, `model`, `usdPerPage`, `usdPerHour` for a service that charges by time, `source`, `read`, `note`). A rate is entered only from a vendor page that was read:

| Row                            | Rate                                                                                                                                                                                                                                                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `azure-document-intelligence`  | `"unknown"` for the layout model.                                                                                                                                                                                                                                                                            |
| `azure-content-understanding`  | `"unknown"` for every analyzer.                                                                                                                                                                                                                                                                              |
| `google-document-ai`           | `"unknown"` ([Google Document AI pricing](https://cloud.google.com/document-ai/pricing)).                                                                                                                                                                                                                    |
| `textract`                     | `"unknown"` ([Amazon Textract pricing](https://aws.amazon.com/textract/pricing/)).                                                                                                                                                                                                                           |
| `context-dev`                  | `"unknown"` per page.                                                                                                                                                                                                                                                                                        |
| `context-dev-capture`          | `"unknown"` per page; [capture.md](capture.md#what-it-costs) says what our tests used ([Context.dev pricing](https://www.context.dev/pricing)).                                                                                                                                                              |
| `jina-reader`                  | `"unknown"` per page.                                                                                                                                                                                                                                                                                        |
| `mistral-ocr`                  | By `model`, whatever the converter's `id`: $0.004 per page ($4 per 1,000 pages, OCR 4.1) for `mistral-ocr-latest`, `mistral-ocr-4-1` and `mistral-ocr-4`; from https://docs.mistral.ai/inference/pricing, read 2026-12-20. Any other model is `"unknown"`.                                                   |
| `elevenlabs`                   | $0.20 for each hour of a recording, for `scribe_v3` and `scribe_v2`; from https://elevenlabs.io/pricing/api, read 2026-12-22. Any other model is `"unknown"`.                                                                                                                                                |
| `assemblyai`                   | $0.21 for each hour of a recording for `assemblyai-stt-3-7`, and $0.23 with speaker labels; from https://www.assemblyai.com/pricing, read 2026-12-22. Any other model is `"unknown"`.                                                                                                                        |
| `deepgram`                     | $0.258 for each hour of a recording ($0.0043 a minute, Nova-3 Monolingual, pre-recorded, pay as you go; speaker diarization and smart formatting included), for `nova-3` and `nova-3-general`; from https://deepgram.com/pricing, read 2026-12-22. Any other model, and `retention: "zero"`, is `"unknown"`. |
| `vercel-ai-gateway`            | `"unknown"`: the gateway lists a price per second for each model, which changes with its catalog; from https://ai-gateway.vercel.sh/v1/models.                                                                                                                                                               |
| `cloudflare-ai-gateway`        | Charged by the length of the recording: $0.03078 for each hour for `@cf/openai/whisper-large-v3-turbo`, $0.19998 for `elevenlabs/scribe-v3` and $0.10002 for `xai/grok-stt`; from Cloudflare's model pages, read 2026-12-22.                                                                                 |
| `openrouter`                   | `"unknown"`: OpenRouter gives prices per token, not per hour.                                                                                                                                                                                                                                                |
| `reducto`                      | `"unknown"`                                                                                                                                                                                                                                                                                                  |
| `vision:vercel-ai-gateway`     | `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.                                                                                                                                                                                                                |
| `vision:openrouter`            | `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply.                                                                                                                                                                                                                |
| `vision:cloudflare-ai-gateway` | `"unknown"`: vision models are priced per token, not per page; the cost depends on the reply. See https://developers.cloudflare.com/ai/models/.                                                                                                                                                              |
| `video:vercel-ai-gateway`      | `"unknown"`: priced per token; the cost depends on the length of the video and the reply.                                                                                                                                                                                                                    |
| `video:openrouter`             | `"unknown"`: priced per token; the cost depends on the length of the video and the reply.                                                                                                                                                                                                                    |
| `video:cloudflare-ai-gateway`  | `"unknown"`: priced per token; the cost depends on the length of the video and the reply. See https://developers.cloudflare.com/ai/models/.                                                                                                                                                                  |
