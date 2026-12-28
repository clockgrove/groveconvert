# Hosted services

Each entry assumes the pattern in the skill: construct, pass in `converters`, name in `converter`. All factories also accept `fetch`. Every `...Env` option takes the name of an environment variable, never its value. Install commands show the tested minimum version.

- [Vision model](#vision-model)
- [Mistral OCR](#mistral-ocr)
- [Reducto Parse](#reducto-parse)
- [Azure Document Intelligence](#azure-document-intelligence)
- [ElevenLabs](#elevenlabs)
- [AssemblyAI](#assemblyai)
- [Deepgram](#deepgram)
- [OpenRouter transcription](#openrouter-transcription)
- [Vercel AI Gateway transcription](#vercel-ai-gateway-transcription)
- [Cloudflare AI Gateway transcription](#cloudflare-ai-gateway-transcription)
- [Video description](#video-description)
- [Azure Content Understanding](#azure-content-understanding)
- [Google Document AI](#google-document-ai)
- [Amazon Textract](#amazon-textract)
- [Context.dev and Jina Reader](#contextdev-and-jina-reader)

## Vision model

`npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109`

```js
// vision.mjs
import { visionConverter } from "@clockgrove/groveconvert";

export const hosted = visionConverter({
  route: "openrouter", // or "vercel-ai-gateway" or "cloudflare-ai-gateway"
  model: "openai/gpt-5-mini", // any vision model, by the id the route uses
  keyEnv: "OPENROUTER_API_KEY",
});
```

- Route `"cloudflare-ai-gateway"` also needs `accountId` (the 32-character hex Cloudflare account id), a Cloudflare API token with the permission Workers AI: Read in `keyEnv`, and the model's exact Cloudflare catalog id. By default it takes only models that Cloudflare hosts, whose id starts with `@cf/`, such as `@cf/google/gemma-4-26b-a4b-it`: Cloudflare cannot promise zero retention for another maker's model, which fails with `invalid_input` unless `retention: "provider-terms"` is passed, and needs prepaid credit on the account. Request logging is turned off, so the gateway log keeps no request or response body; Cloudflare still keeps a metadata and billing entry for each request.
- Reads PDF, PNG, JPEG, WebP, GIF. Anchors: `{ page }`.
- Returns the text of each page plus one short italic line for each chart, diagram, photo or drawing on it. It is the only converter that describes a picture.
- One request per PDF page, so a long file is slow: raise `timeoutMs`.
- Asks for zero data retention unless given `retention: "provider-terms"`.
- Priced per token, so `estimate` says `"unknown"`. The actual cost is in `doc.metadata.properties.costUsd` when the route reports it.
- `dpi` (default 150) sets the resolution of rendered pages.

## Mistral OCR

`npm install @mistralai/mistralai@4.2.0`

```js
// mistral.mjs
import { mistralOcrConverter } from "@clockgrove/groveconvert";

export const hosted = mistralOcrConverter({
  keyEnv: "MISTRAL_API_KEY",
  retention: "provider-terms",
});
```

- Reads PDF, PNG, JPEG, WebP, AVIF. Anchors: `{ page }`, and `{ page, bbox }` in PDF points for images.
- One request per file. `estimate` gives a price for the default model.
- Images over the byte limits stay listed and linked. With `assets: true`, `asset_over_limit` names each omitted image by its asset id.
- Pages past `maxPages` are dropped.

## Reducto Parse

`npm install reductoai@0.22.0`

```js
// reducto.mjs
import { reductoConverter } from "@clockgrove/groveconvert";

export const hosted = reductoConverter({
  keyEnv: "REDUCTO_API_KEY",
  retention: "provider-terms",
});
```

- Reads PDF only. Anchors: `{ page, bbox }`, with `bbox` as fractions of the page's width and height.
- Figure crops become assets; pass `assets: true` for the bytes.

## Azure Document Intelligence

`npm install @azure-rest/ai-document-intelligence@1.1.0`

```js
// azure-layout.mjs
import { azureDocumentIntelligenceConverter } from "@clockgrove/groveconvert";

export const hosted = azureDocumentIntelligenceConverter({
  endpointEnv: "AZURE_DI_ENDPOINT", // holds https://NAME.cognitiveservices.azure.com, no path
  keyEnv: "AZURE_DI_KEY",
  retention: "provider-terms",
});
```

- Reads PDF, PNG, JPEG, BMP, TIFF with the `prebuilt-layout` model.
- Anchors: `{ page }`, and a `bbox` for tables and figures in PDF points or image pixels.
- With `assets: true`, oversized figures stay listed without bytes. Match `warning.asset` to the figure id for `asset_over_limit`.
- To survive a timeout, save the id given to `onOperationId`, then construct the converter again with `operationId` and pass the same bytes. That resumes the job without a second upload.

## ElevenLabs

No package to install. For audio and video.

```js
// elevenlabs.mjs
import { elevenLabsTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = elevenLabsTranscriber({ keyEnv: "ELEVENLABS_API_KEY" });
// FFmpeg only measures the length, for the price in `estimate`. Leave it out if it is not installed.
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- The key needs the Speech to Text permission.
- For Brazilian Portuguese, `transcriptionConverter({ transcriber, language: "pt_BR" })` sends `pt` to ElevenLabs, just as `"pt-BR"` does through a gateway. Both routes send `ro` for `"Romanian"` and `bn` for `"Bengali"`.
- Anchors: `{ startS, endS }`, one paragraph for each sentence. With several voices each starts with `Speaker 1: `, `Speaker 2: `; `speakers: false` turns that off.
- Costs $0.20 for each hour of a recording, read 2026-12-22. `estimate` gives `durationS` and the price.
- `retention` defaults to `"provider-terms"`. `"zero"` works only for an enterprise account; another gets `unavailable` with `reason: "no_zero_retention"`. Do not switch the terms without asking.
- Raise `limits.timeoutMs` for a long recording: the default 60 seconds covers upload and transcription.
- For words and times without a document: `transcribe({ path }, { transcriber })`.

## AssemblyAI

No package to install. For audio and video. Tried against the live service.

```js
// assemblyai.mjs
import { assemblyAiTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = assemblyAiTranscriber({ keyEnv: "ASSEMBLYAI_API_KEY" });
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- It uploads the file, then checks every 3 seconds. Raise `limits.timeoutMs` for a long recording: the wait ends with `service_failed` and `reason: "timeout"` at the limit.
- Takes a file of up to 2.2 GB. Costs $0.21 for each hour, $0.23 with speakers, read 2026-12-22.
- Only `retention: "provider-terms"`. It has no way to keep nothing, so `"zero"` fails at construction with `invalid_input`.
- A balance below zero is `over_quota`; a file the service finds too large is `input_refused` with `reason: "too_large"`.

## Deepgram

No package to install. For audio and video. Tried against the live service.

```js
// deepgram.mjs
import { deepgramTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = deepgramTranscriber({ keyEnv: "DEEPGRAM_API_KEY" });
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- Sends the file as it is in one request. With no language passed it sends `detect_language=true`, since Deepgram otherwise takes every recording for English.
- Takes a file of up to 2 GB; a larger one is `input_refused` with `reason: "too_large"` before anything is sent. After 10 minutes of processing Deepgram answers 504, which is `service_failed` with `reason: "timeout"`.
- Costs $0.258 for each hour for `nova-3` and `nova-3-general`, read 2026-12-22; any other model, and `retention: "zero"`, is `"unknown"`.
- `retention` defaults to `"provider-terms"`: Deepgram may keep requests for its Model Improvement Program. `"zero"` sends `mip_opt_out=true` and Deepgram keeps nothing. Any other value fails at construction with `invalid_input`. Do not switch the terms without asking.
- A bad key is `credential_rejected`; no credits is `over_quota`; a model the project may not use, or corrupt audio, is `convert_failed` with `reason: "request_refused"`. Deepgram's `err_code` is in `details.serviceCode`.

## OpenRouter transcription

No package to install. For audio and video.

```js
// openrouter-media.mjs
import { openRouterTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = openRouterTranscriber({ keyEnv: "OPENROUTER_API_KEY", model: "openai/whisper-1" });
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- `model` is required: ask the user which one. `speakers` is false by default, and a model that cannot tell voices apart refuses the request when it is true.
- Takes a file of up to 25 MB. The price is `"unknown"`, since OpenRouter prices per token.
- `retention` defaults to `"provider-terms"`. `"zero"` routes only to endpoints that keep nothing (`provider.zdr`).
- A model that refuses times is asked once more without them, unless `speakers` is set. A reply with no times becomes one segment with the warning `no_timestamps`; for citations, choose a model that gives times. A 403 is `request_refused`, not a bad key.

## Vercel AI Gateway transcription

No package to install. For audio and video.

```js
// vercel-media.mjs
import { transcriptionConverter, vercelAiGatewayTranscriber } from "@clockgrove/groveconvert/media";

const transcriber = vercelAiGatewayTranscriber({
  keyEnv: "AI_GATEWAY_API_KEY",
  model: "elevenlabs/scribe-v2",
});
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- `model` is required: ask the user which one. The key is in `AI_GATEWAY_API_KEY`.
- No size limit is documented, so a file over 400,000,000 bytes is refused. The price is `"unknown"`: the catalog prices per second.
- `retention` defaults to `"provider-terms"`. `"zero"` sends `providerOptions.gateway.zeroDataRetention: true`; a model with no such provider fails with `unavailable` and `no_zdr_host`, and a 403 on a plan without zero data retention is `request_refused`.
- `speakers: true` is taken only for ElevenLabs and Microsoft models; any other model fails at construction. A reply with no times becomes one segment with the warning `no_timestamps`.
- The language passed to `transcribe` goes in the provider's own options (ElevenLabs, OpenAI, Groq, Deepgram); for another provider it is not sent, with the warning `language_unsupported`. Pass it for Deepgram when it is known: a short recording detected wrongly can come back empty.

## Cloudflare AI Gateway transcription

No package to install. For audio and video. Tried against the live service with its three models.

```js
// cloudflare-media.mjs
import {
  cloudflareAiGatewayTranscriber,
  transcriptionConverter,
} from "@clockgrove/groveconvert/media";

const transcriber = cloudflareAiGatewayTranscriber({
  keyEnv: "CLOUDFLARE_API_TOKEN",
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID ?? "youraccountid",
  model: "elevenlabs/scribe-v3",
});
export const hosted = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });
```

- Its id is `transcription`: pass `converter: "transcription"` with it.
- `accountId` is required, letters and digits only. `gateway` defaults to `"default"` (`cf-aig-gateway-id`). The token is in `CLOUDFLARE_API_TOKEN`, with the permission Workers AI: Read.
- Every request sends `cf-aig-collect-log: false`, so AI Gateway logs neither audio nor transcript; with Unified Billing, billing metadata is still logged.
- `model` is one of `elevenlabs/scribe-v3`, `xai/grok-stt` or `@cf/openai/whisper-large-v3-turbo`. Others fail at construction with `invalid_input` naming the model, since their reply is not known to give times.
- Scribe and grok take a file of up to 18,749,925 bytes (a 25 MB data URI); whisper up to 400,000,000 bytes. Scribe and grok need prepaid Unified Billing credit on the account. Whisper sometimes gives one lower-case segment with no punctuation.
- `speakers` is false by default and fails with whisper. `retention: "zero"` is accepted only for `@cf/openai/whisper-large-v3-turbo`, else `invalid_input` at construction.
- Price per hour: $0.19998 for scribe, $0.10002 for grok, $0.03078 for whisper, read 2026-12-22.

## Video description

No package to install. For video only: what each scene shows, its on-screen text and the speech.

```js
// watch.mjs
import { videoConverter } from "@clockgrove/groveconvert/media";

export const hosted = videoConverter({
  route: "openrouter",
  model: "google/gemini-3.5-flash",
  keyEnv: "OPENROUTER_API_KEY",
  ffmpeg: process.env.FFMPEG,
});
```

- Its id is `video`: pass `converter: "video"` with it, and `limits: { timeoutMs: 600_000 }`.
- `route` is `"openrouter"`, `"vercel-ai-gateway"` or `"cloudflare-ai-gateway"` with `accountId`. The model must take video; ask the user which one. `google/gemini-3.5-flash` hears speech too and cost about $1.65 for an hour of video.
- Through Cloudflare, `google/gemini-3.5-flash` needs prepaid credit and `retention: "provider-terms"`. Cloudflare's own models see and do not hear: use `@cf/qwen/qwen3.8-27b` and pass a `transcriber`, such as `cloudflareAiGatewayTranscriber`. `@cf/google/gemma-4-26b-a4b-it` often gives wrong times.
- FFmpeg is needed for a video longer than `partS` (300 seconds; 60 through Cloudflare), over 15 MB, or not MP4.
- What is seen is in italics, with `source: "generated"` on its segment; on-screen text is a quote, speech is a plain paragraph. Anchors: `{ startS, endS }`; the times are the model's, so near and not exact. `times_uncertain` marks a part whose times look wrong.
- Zero data retention is asked for by default, with the rules of the vision models.

## Azure Content Understanding

No package to install.

```js
// azure-media.mjs
import { azureContentUnderstandingConverter } from "@clockgrove/groveconvert";

export const hosted = azureContentUnderstandingConverter({
  endpointEnv: "AZURE_CU_ENDPOINT",
  keyEnv: "AZURE_CU_KEY",
  retention: "provider-terms",
  onOperationId: (id) => console.error("operation", id),
});
```

- Takes WAV, MP3 and MP4, and no other audio or video. Also reads PDF, PNG, JPEG, TIFF. Transcribe M4A, MOV and other recordings with ElevenLabs or another transcriber, above, or the local converter in the `groveconvert` skill, or convert them to MP3 or MP4 first.
- Anchors: `{ startS, endS }` in seconds for audio and video, `{ page }` for documents.
- Gives a paragraph for each cue of speech, starting with the speaker, and a summary in italics: one for an audio file or a document, one for each part of a video that says what its pictures show. Fields of the user's own analyzer become `Name: value` paragraphs, and `metadata.properties` when they are about the whole file. The segments of summaries and fields have `source: "generated"`: do not quote them as something said.
- With `assets: true`, a video's key frames are JPEG assets with a time anchor, one after each cut and one every 10 seconds between; `keyFrames: "all"` gives every one.
- The resource needs a completion model, and an embedding model for documents, named in its Content Understanding defaults. Without them the error says so: ask the user to deploy them, or use `analyzerId` `prebuilt-audio`, `prebuilt-video` or `prebuilt-layout`, which need none and write no summary.
- The call works only from code. The `groveconvert` command and MCP server do not take audio or video.
- Picks a prebuilt analyzer by type. Set `analyzerId` for the user's own.
- Transcription is slow: raise `timeoutMs` and keep the operation id, as above.

## Google Document AI

`npm install @google-cloud/documentai@10.4.1`

```js
// google.mjs
import { googleDocumentAiConverter } from "@clockgrove/groveconvert";

export const hosted = googleDocumentAiConverter({
  processor: "projects/PROJECT/locations/us/processors/PROCESSOR",
  keyEnv: "DOCUMENT_AI_TOKEN",
  retention: "provider-terms",
});
```

- Reads PDF, PNG, JPEG. The processor must be a Layout Parser.
- `keyEnv` names a current OAuth access token, not an API key or a service-account file. The converter does not refresh it, so a long batch needs a new token.
- Anchors: `{ page, bbox }`, usually as fractions of the page. No assets.

## Amazon Textract

`npm install @aws-sdk/client-textract@3.1194.0`

```js
// textract.mjs
import { textractConverter } from "@clockgrove/groveconvert";

export const hosted = textractConverter({
  region: "us-west-2",
  accessKeyIdEnv: "TEXTRACT_ACCESS_KEY_ID",
  secretAccessKeyEnv: "TEXTRACT_SECRET_ACCESS_KEY",
  sessionTokenEnv: "TEXTRACT_SESSION_TOKEN", // only for temporary credentials
  retention: "provider-terms",
});
```

- Reads PNG, JPEG and **single-page** PDF. For longer PDFs choose another service.
- Takes no `keyEnv`, and does not search for AWS profiles or roles.
- Anchors: `{ page, bbox }` as fractions of the page. No assets.

## Context.dev and Jina Reader

`npm install context.dev@3.44.1` for Context.dev. Jina Reader needs no package.

```js
// whole-document.mjs
import { contextDevConverter, jinaReaderConverter } from "@clockgrove/groveconvert";

export const context = contextDevConverter({ keyEnv: "CONTEXT_API_KEY" });
export const jina = jinaReaderConverter({ keyEnv: "JINA_API_KEY" });
```

- Both read PDF, DOCX, PPTX, XLSX and return Markdown for the whole file: no page anchors, no assets.
- Both use provider terms by default and refuse `retention: "zero"`.
- Only the one named in `converter` receives the file, even when both are passed.
