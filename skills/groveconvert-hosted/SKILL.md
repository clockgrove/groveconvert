---
name: groveconvert-hosted
description: Sends files to cloud services through @clockgrove/groveconvert - audio and video for a transcript with timestamps, video, images and PDF pages for a model to describe what they show, scans for cloud OCR and layout, and web addresses for a browser to open and capture. Covers ElevenLabs, AssemblyAI, Deepgram, OpenRouter, Vercel AI Gateway and Cloudflare AI Gateway transcription, Azure Content Understanding, Azure Document Intelligence, Google Document AI, Amazon Textract, Mistral OCR, Reducto, Context.dev, Jina Reader, and vision models on OpenRouter, Vercel AI Gateway or Cloudflare AI Gateway. Use when the user wants audio or video transcribed in the cloud, wants a picture, chart or video described, names one of these services with GroveConvert, wants better OCR or tables than the local result, wants a web page converted from its URL or a screenshot of it, or hits hosted_not_named, credential_missing, credential_rejected or no_zdr_host.
license: MIT
compatibility: Node.js 26 or later, ESM, network access and an account with the chosen service
---

# GroveConvert hosted converters

A hosted converter uploads the user's file to a third party and usually costs money. GroveConvert therefore never picks one by itself, and neither should you.

## Before writing code

1. **Try local first**, unless the user already chose a service. `convert(bytes, { name })` reads scans and photos of text with OCR at no cost, and the `groveconvert` skill shows how to transcribe audio and video on this machine. Look at the actual result and warnings. One job has no local converter, so it starts here: describing what a picture or chart shows.
2. **Get the user's decision on the service.** Tell them the file is uploaded, to whom, and under which retention terms. A key already in the environment is not permission.
3. **Never handle the key's value.** Converters take the *name* of an environment variable. Do not print it, write it to a file or ask for it in chat.

## Choose a service

| Need                                           | Factory                              | Default id                    |
| ---------------------------------------------- | ------------------------------------ | ----------------------------- |
| Cloud transcripts of audio and video           | `elevenLabsTranscriber`, `assemblyAiTranscriber`, `deepgramTranscriber`, `openRouterTranscriber`, `vercelAiGatewayTranscriber` or `cloudflareAiGatewayTranscriber`, inside `transcriptionConverter` | `transcription` |
| The same on Azure: WAV, MP3, MP4               | `azureContentUnderstandingConverter` | `azure-content-understanding` |
| What a video shows: scenes, on-screen text, speech | `videoConverter`, from `@clockgrove/groveconvert/media` | `video` |
| Describe pictures, charts and figures          | `visionConverter`                    | `vision`                      |
| Zero data retention requested on every call    | `visionConverter`                    | `vision`                      |
| Scans to Markdown with a known price           | `mistralOcrConverter`                | `mistral-ocr`                 |
| Block positions and figure crops from PDFs     | `reductoConverter`                   | `reducto`                     |
| Layout, tables and figures on Azure            | `azureDocumentIntelligenceConverter` | `azure-document-intelligence` |
| Layout and tables on Google Cloud              | `googleDocumentAiConverter`          | `google-document-ai`          |
| Layout and tables on AWS, one-page PDFs, images | `textractConverter`                 | `textract`                    |
| Whole PDF, DOCX, PPTX or XLSX, no page anchors | `contextDevConverter`, `jinaReaderConverter` | `context-dev`, `jina-reader` |

For audio and video, ElevenLabs needs only a key, takes every type and tells the speakers apart; AssemblyAI needs only a key and tells the speakers apart; Deepgram needs only a key, tells the speakers apart and can ask for zero data retention; OpenRouter and the Vercel AI Gateway need a key and a model the user chooses; the Cloudflare AI Gateway needs a token, an account id and one of three models; Azure needs a resource. AssemblyAI, Deepgram, and `elevenlabs/scribe-v3` and `xai/grok-stt` through Cloudflare, were built from their documentation and not tried against the live service; the others have been. The local converter needs no account. For a service that is not listed, wrap it: see the `groveconvert-custom-converter` skill. For documents, if the user has no preference, Context.dev is a simple one to start with: it takes PDFs and Office files, needs only a key, and reads scans with columns and tables well. Suggest another when the user already has an account elsewhere, needs zero data retention, or must cite a page: Context.dev and Jina Reader return no page anchors.

[references/services.md](references/services.md) has each one's install command, options, accepted types, anchor units and limits. Read the entry for the chosen service before writing its code.

## Use it

Construct the converter, pass it in `converters`, **and** name it in `converter`. With only the first, a type GroveConvert can read locally still converts locally, with no error.

```js
// hosted.mjs
import { readFile } from "node:fs/promises";
import {
  ConvertError,
  convert,
  directoryCache,
  estimate,
  mistralOcrConverter,
} from "@clockgrove/groveconvert";

const file = process.argv[2] ?? "scan.pdf";
const bytes = await readFile(file);
const hosted = mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention: "provider-terms" });
const options = {
  name: file,
  converters: [hosted],
  converter: hosted.id,
  cache: directoryCache(".groveconvert-cache"),
  limits: { timeoutMs: 300_000 },
};

const plan = await estimate(bytes, options); // makes no request
const cost = plan.price === "unknown" ? "unknown" : `$${plan.price.usd}`;
console.error(`${plan.pages} pages, ${plan.calls} requests, cost ${cost}`);

try {
  const doc = await convert(bytes, options);
  console.error(doc.producer); // leavesMachine: true, and the retention terms
  console.log(doc.markdown);
} catch (error) {
  if (!(error instanceof ConvertError)) throw error;
  console.error(error.code, error.details);
}
```

- **Cost:** show the user the estimate before a paid batch. When `price` is `"unknown"`, say so; do not make up a number.
- **Cache:** results are cached so a repeated file is not billed twice, but the default cache is in memory and ends with the process. Pass `directoryCache(dir)` for scripts and batches, and add the folder to `.gitignore`, because it holds document text. `force: true` pays again.
- **Keep `limits` the same between runs.** They are part of the cache key, so changing one makes a new paid request.
- **Timeout:** `timeoutMs` (default 60 seconds) covers the whole call, polling included. After a timeout the service may still finish and bill the work.
- **Mixed folders:** a named converter fails with `converter_missing` on types it does not accept. Name it only for those types and let the rest convert locally. Email attachments always convert locally: to send a scanned one, convert the email with `assets: true`, take the attachment's bytes from `assets` by its `sha256`, and convert those on their own.

## Capture a web page

`convert` takes no address. `contextDevCapture` has Context.dev open the page in a browser, and returns bytes that `convert` reads. The address goes to the service and a call can cost money, so the same consent applies; never send a private or signed link without asking.

```js
// capture.mjs
import { ConvertError, convert } from "@clockgrove/groveconvert";
import { contextDevCapture } from "@clockgrove/groveconvert/capture";

const pages = contextDevCapture({ keyEnv: "CONTEXT_API_KEY" });
try {
  // Add { picture: "page" } for a PNG of the whole page in page.picture.
  const page = await pages.capture(process.argv[2] ?? "https://example.com");
  const doc = await convert(page.bytes, { hints: page.hints });
  console.error(page.url, `${page.credits} credits`, page.warnings);
  console.log(doc.markdown);
} catch (error) {
  if (!(error instanceof ConvertError)) throw error;
  console.error(error.code, error.details);
}
```

- **Pass `page.hints`.** Without them links stay incomplete and accents can break.
- **A PDF or image at the address** comes back as the original file, in the same `bytes`.
- **Check that it is the page.** A sign-in or error page that answers 200 looks like any other.
- **`page_failed`** concerns one page (`details.reason`: `not_found`, `blocked`, `no_such_host`, `unreachable`, `unsupported_content`, `too_large`): report it and go on. **`service_failed`** with `credential_rejected`, `over_quota` or `unavailable` stops the batch; `timeout` does not.
- **`picture_failed`** is a warning: the page is there and its picture is not.

## Retention

`retention: "provider-terms"` states that the user accepts the service's own terms. Most factories refuse to construct without it. Add it only for a service the user chose, and tell them what it means.

Only `visionConverter` and `videoConverter`, by default, `openRouterTranscriber`, `vercelAiGatewayTranscriber`, `cloudflareAiGatewayTranscriber` with `@cf/openai/whisper-large-v3-turbo` only, `deepgramTranscriber` with `retention: "zero"`, and `elevenLabsTranscriber`, for an enterprise account, can ask for zero data retention. `assemblyAiTranscriber` cannot: `retention: "zero"` fails at construction. If `visionConverter` fails with `unavailable` and `details.reason: "no_zdr_host"`, the model has no such host: choose another model. On its `"cloudflare-ai-gateway"` route only models whose id starts with `@cf/` can have zero retention; any other fails at construction with `invalid_input` and `details.option: "retention"`. Do not switch to `"provider-terms"` to get past the error unless the user agrees.

## When it fails

| Error                                                    | Do                                                                                  |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `hosted_not_named`                                       | Set `converter` to an id in `details.converters`, once the user has agreed          |
| `credential_missing`                                     | Ask the user to set the variable in `details.keyEnv`. Nothing was sent              |
| `convert_failed`, `reason: "credential_rejected"`        | The service refused the key. Ask the user to check it; do not retry                 |
| `service_failed` (the transcribers, page capture, a wrapped service) | By `details.reason`. `credential_rejected`: as above; the message says when the key only lacks a permission. `over_quota`: wait `details.retryAfterS`, or the user buys more. `timeout`: raise `timeoutMs`. `unavailable`: try later |
| `input_refused`, `reason: "too_large"`                   | The service does not take a file this large. Split it, or use another service       |
| `convert_failed` with `details.status`                   | The service failed. 429 was already retried within `timeoutMs`; wait longer, or raise `timeoutMs`. After a 5xx ask before sending again: the first request may have been charged |
| `unavailable` with `details.reasons`                     | Run the install command it gives                                                    |
| Warning `page_failed` (`vision`)                         | Those pages are missing. Convert them alone with `pages: "4,7"`; the result was not cached |
| Warning `part_failed` (`video`)                          | That stretch of the video is missing; its anchor has the times. Try again: the result was not cached |
| `service_failed`, `reason: "reply_unreadable"` (`video`) | The model did not answer in the form asked for. Use another model, or a smaller `partS` |
| `invalid_input`                                          | Fix `details.option`; often a missing `retention: "provider-terms"`, or `pages`, which only `vision` takes                 |

## Test without uploading

Every factory takes a `fetch`. Pass a fake one that returns a recorded reply, set the key variable to a dummy value in the test, and use a fresh `memoryCache()` per test so an earlier result does not hide a failure.
