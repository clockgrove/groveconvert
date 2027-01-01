# Audio and video

`@clockgrove/groveconvert/media` transcribes speech, decodes audio and picks out video frames on your machine. It opens a connection in two cases only: when you call `installSpeechModel` to download a model, and when you choose a hosted service, to [transcribe](#transcribe-with-a-hosted-service) or to [describe a video](hosted/video.md).

- [What you need](#what-you-need)
- [Choose a function](#choose-a-function)
- [Transcribe](#transcribe)
- [Speech models](#speech-models)
- [Read captions](#read-captions)
- [Decode audio](#decode-audio)
- [Take frames from a video](#take-frames-from-a-video)
- [Read a long recording in stretches](#read-a-long-recording-in-stretches)
- [Read a file's header](#read-a-files-header)
- [Tell audio from video](#tell-audio-from-video)
- [Transcribe with a hosted service](#transcribe-with-a-hosted-service)
- [Use your own transcriber](#use-your-own-transcriber)
- [How FFmpeg runs](#how-ffmpeg-runs)
- [Errors and warnings](#errors-and-warnings)
- [Public declarations](#public-declarations)

## What you need

The default install has none of these, so add only what your job uses:

| For                                             | Add                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Any file other than WAV                         | [FFmpeg](https://ffmpeg.org), from your system's packages. Pass its full path as `ffmpeg`; it is never searched for |
| Speech in [Nano’s 14 languages](#speech-models) | Cohere Transcribe 2.0 Nano uses `@huggingface/transformers` and downloads 547 MB                                    |
| Other European languages covered by Parakeet    | The Parakeet model: the package `sherpa-onnx-node`, and a 673 MB download by `installSpeechModel`                   |
| Speech in any other language                    | The Whisper model: the package `@huggingface/transformers`, and a 2.99 GB download by `installSpeechModel`          |

| Speech in any language, with speaker names | A key for a [hosted service](#transcribe-with-a-hosted-service). The recording leaves your machine |

For speech on your machine, install one of the two packages. The examples take FFmpeg's path from a variable:

```sh
npm install sherpa-onnx-node@2.0.4            # Parakeet
npm install @huggingface/transformers@4.4.0   # Nano and Whisper
export FFMPEG=$(command -v ffmpeg)
```

An uncompressed WAV with a sample rate from 40 Hz to 2 MHz is read without FFmpeg; one outside that range fails with `decode_failed`.

## Choose a function

| You want                                                               | Use                                                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| A recording as a [document](format.md), to chunk, cite and search      | `transcriptionConverter`, passed to `convert`                                    |
| Only the words and their times, such as for subtitles                  | `transcribe`                                                                     |
| To transcribe audio you already hold as samples                        | The transcriber's own `transcribe`                                               |
| Captions as plain text                                                 | `parseCaptions`; for a document, pass the caption file to `convert`              |
| All the samples at once, for a short file                              | `decodeAudio`, at 4 bytes of memory for each sample                              |
| The samples piece by piece, for a long file                            | `audioChunks`                                                                    |
| Pictures of what a video shows                                         | `videoFrames`; as assets of the document, `transcriptionConverter`'s `frames`    |
| What a video shows, in words, with its on-screen text                  | [`videoConverter`](hosted/video.md), which sends the video to a model you choose |
| The length, codecs and picture size                                    | `probeMedia`, which decodes nothing                                              |
| A file's type, an image's size or a recording's length, without FFmpeg | `readHeader`                                                                     |
| Only whether a file is audio or video, by name when you have no bytes  | `mediaKind`                                                                      |

`convert` takes bytes. The functions here also take `{ path }`, which never reads the whole file into memory.

## Transcribe

The [README](../README.md#audio-and-video) has two complete scripts: `transcribe.mjs` turns a recording into a document, and `subtitles.mjs` writes an SRT file.

When [a hosted service](#transcribe-with-a-hosted-service) transcribes, only the line that makes the transcriber differs.

`transcriptionConverter({ transcriber, ffmpeg, language, frames })` makes a converter with the id `transcription`. Each segment becomes a paragraph with a `{ startS, endS }` anchor, and `metadata.language` holds the language. It takes every audio and video type that GroveConvert [detects](formats.md#audio-and-video). When the transcriber runs here and is free, `convert` picks it for a recording without your naming it. One that costs money or sends the file away must be named: `converter: "transcription"`. Two limits matter:

- **Time.** `convert` stops after 60 seconds, model loading included. Pass `limits: { timeoutMs }` for the length of your recordings.
- **Size.** `convert` takes 100 MiB of input (`maxBytes`) and 512 MiB of decoded audio (`maxInflatedBytes`), which is over 4 hours.

`transcribe(source, { transcriber, ffmpeg, language, onProgress, signal, timeoutMs, maxBytes })` returns `{ segments, language, audioS, warnings }`. Segment text is plain text, not Markdown. `timeoutMs` here covers FFmpeg, or the reply of a hosted service; stop a local model with `signal`.

For built-in speech transcribers, `language` accepts a code, a tag with hyphens or underscores, or an English name with a two-letter code. For example, `eng`, `english` and `en` all mean English. With `language: "pt_BR"`, Deepgram gets `pt-BR` and ElevenLabs gets `pt` directly or through a gateway. AssemblyAI has regional codes for US, Australian and British English. Nano uses a supported code for every window. With an unsupported hint it warns and detects the language automatically. For example, `Romanian` gives Parakeet and Whisper `ro`, while Nano warns. Whisper also accepts its own `jw` for Javanese, and the result says `jv`, as with every other service. If Whisper cannot use a hint such as `Cantonese` (`yue`), it warns and detects a language it can use. Unsupported-language warnings quote the code when known. Nano and Parakeet also warn for an unrecognized name.

Times count from the start of the file. When a video's sound starts late, the segments do too, so they match what a player shows.

## Speech models

| `model`                                   | Languages                     | Download | Package                     | Licence of the model |
| ----------------------------------------- | ----------------------------- | -------- | --------------------------- | -------------------- |
| `cohere-transcribe-2.0-nano`, the default | 14                            | 547 MB   | `@huggingface/transformers` | Apache-2.0           |
| `parakeet-tdt-0.6b-v3`                    | 25 European, English included | 673 MB   | `sherpa-onnx-node`          | CC-BY-4.0            |
| `whisper-large-v3-turbo`                  | Most                          | 2.99 GB  | `@huggingface/transformers` | MIT                  |

Measured on 4 CPU cores with no accelerator:

| `model`                  | Words wrong in meetings | Words wrong in read English | Time for 8 minutes | Peak memory |
| ------------------------ | ----------------------- | --------------------------- | ------------------ | ----------- |
| `parakeet-tdt-0.6b-v3`   | 12.7%                   | 5.3%                        | 38 s               | 1.5 GB      |
| `whisper-large-v3-turbo` | 15.4%                   | 3.8%                        | 399 s              | 5.0 GB      |

The meetings are 5 minutes of [AMI](https://groups.inf.ed.ac.uk/ami/corpus/), and the reading is 8 minutes of [LibriSpeech](https://www.openslr.org/12).

Choose by language:

- Use the default, **Cohere Transcribe 2.0 Nano** (`cohere-transcribe-2.0-nano`, 547 MB), for Arabic, Chinese, Dutch, English, French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese, Spanish and Vietnamese. Prefer Nano even when Parakeet also knows the language.
- Choose `parakeet-tdt-0.6b-v3` for Bulgarian, Croatian, Czech, Danish, Estonian, Finnish, Hungarian, Latvian, Lithuanian, Maltese, Romanian, Russian, Slovak, Slovenian, Swedish and Ukrainian.
- For other languages use `whisper-large-v3-turbo`, which detects the language.
- **The best accuracy, or speaker names:** a [hosted service](#transcribe-with-a-hosted-service).

Nano and Parakeet do not identify the language. Pass `language` to include it in the transcript. Nano warns with `language_unsupported` for an unsupported hint or low confidence over most of the speech. Check the language before relying on the text, since the warning can miss a mismatch.

Whisper sometimes leaves out capitals and punctuation. On Intel Macs, use Parakeet for the languages it supports because Nano and Whisper lack a runtime build.

On Windows x64, if `System32` contains `onnxruntime.dll`, use Node.js 26.1 or later with experimental FFI enabled (the default). This lets all three models load the packaged ONNX Runtime before Windows can select its own copy.

**Whisper can leave out speech on some x64 processors.** Without the VNNI instructions, as on AMD's EPYC 7763, a common server chip, its arithmetic overflows even when a graphics card is in use. In our tests there it kept 4 of 9 repeats of one sentence, and got 2.5% of the words wrong in 7 minutes of read English instead of 2.0%. The transcript then has the warning `speech_may_be_missing`. Where you see it, prefer Nano, then Parakeet for other languages it knows.

- `installSpeechModel({ model, modelsDir, onProgress, signal })` downloads what is missing from Hugging Face. When that cannot be reached, [Nano](https://github.com/clockgrove/groveconvert/releases/tag/models-cohere-transcribe-nano) and [Parakeet](https://github.com/clockgrove/groveconvert/releases/tag/models-parakeet-v3) come from releases of this repository. Each file is pinned to a commit and a SHA-256 hash, and one that does not match is deleted.
- `loadTranscriber({ model, modelsDir, device, onDevice })` checks that the files are there and returns a transcriber. The model loads at its first use and stays in memory, so load one transcriber and use it for every file. Nano always runs on the CPU and reports it through `onDevice`. With `device: "auto"`, the default, each other model tries CUDA on Linux and DirectML on Windows, and falls back to the CPU; `onDevice` says which one ran. On a Mac it uses the CPU, because Core ML was slower for both models on the Apple silicon virtual machines we timed. A Mac of your own may differ: try `device: "coreml"`.
- `speechModelInstalled({ model, modelsDir })` checks every hash. `speechModels` lists each model's files, size, licence and `revision`.

Long recordings are not cut at fixed times. Nano and Whisper hear 30 seconds at once, and a sentence that a window cuts off is heard again, whole, in the next one. Parakeet hears one stretch of speech at a time, found by the Silero voice detector.

## Read captions

`parseCaptions(text, { type })` reads WebVTT, SRT or a Podcasting 2.0 JSON transcript; `type` is only needed to insist on `"vtt"` or `"srt"`. Times are in seconds; those of WebVTT and SRT are to the millisecond, so `00:00:01.582` is `1.582`. Each segment is plain text: character references such as `&#39;` are decoded, tags are removed, a WebVTT voice becomes `speaker`, and the repeated lines of rolling captions appear once. Text that is not captions fails with `not_captions`.

## Decode audio

`decodeAudio` and `audioChunks` give the first audio stream, mixed to mono, at the `sampleRate` you ask for, as a `Float32Array` from -1 to 1. Sample 0 is time 0 of the file: silence fills a late start and any gap. `encodeWav` writes samples as a 16-bit WAV.

This script cuts the silence from both ends of a recording. Save this as `trim-silence.mjs`:

```js
import { writeFile } from "node:fs/promises";
import { decodeAudio, encodeWav } from "@clockgrove/groveconvert/media";

const [from, to] = process.argv.slice(2);
const { samples, sampleRate } = await decodeAudio(
  { path: from },
  { sampleRate: 16000, ffmpeg: process.env.FFMPEG },
);
const loud = (s) => Math.abs(s) > 0.02;
const pad = sampleRate / 10; // keep a tenth of a second on each side
const start = Math.max(0, samples.findIndex(loud) - pad);
const end = samples.findLastIndex(loud) + 1 + pad;
await writeFile(to, encodeWav({ samples: samples.subarray(start, end), sampleRate }));
console.log(`kept ${start / sampleRate} s to ${Math.min(end, samples.length) / sampleRate} s`);
```

```console
$ node trim-silence.mjs phoebe.wav trimmed.wav
kept 0.4578125 s to 7.133 s
```

## Take frames from a video

`videoFrames` yields a picture at each scene change, and at least every `everyS` seconds (10 by default). Each has the time it appears and the time the next one replaces it. Cover art in an audio file is not a frame. Save this as `frames.mjs`:

```js
import { writeFile } from "node:fs/promises";
import { videoFrames } from "@clockgrove/groveconvert/media";

const source = { path: process.argv[2] };
for await (const frame of videoFrames(source, { ffmpeg: process.env.FFMPEG, everyS: 5 })) {
  const name = `at-${frame.startS.toFixed(1)}s.png`;
  await writeFile(name, frame.image);
  console.log(name, `shown until ${frame.endS.toFixed(1)} s`);
}
```

On a video of 8 seconds:

```console
$ node frames.mjs clip.mp4
at-0.0s.png shown until 5.0 s
at-5.0s.png shown until 8.0 s
```

`sceneThreshold` (0.4), `maxWidth` (512 pixels), `mediaType` (`image/png`) and `maxBytes` (512 MiB for all frames) are the other settings. To keep frames with a transcript, pass them to the converter, `transcriptionConverter({ transcriber, ffmpeg, frames: { everyS: 5 } })`, and call `convert` with `assets: true`.

## Read a long recording in stretches

The decoded sound of a recording of more than about four and a half hours, at 16 kHz, passes the limit of 512 MiB. `startS` and `maxS` choose a stretch, in seconds, for `decodeAudio`, `audioChunks` and `videoFrames`, and the limit then counts for each stretch. `onEnd` is called when nothing comes after the stretch, so you need not know the length. Save this as `stretches.mjs`:

```js
import { audioChunks } from "@clockgrove/groveconvert/media";

const source = { path: process.argv[2] };
const maxS = 1800;
for (let startS = 0, ended = false; !ended; startS += maxS) {
  const stretch = { startS, maxS, onEnd: () => (ended = true) };
  const options = { ffmpeg: process.env.FFMPEG, sampleRate: 16000, chunkS: 30 };
  for await (const chunk of audioChunks(source, { ...options, ...stretch })) {
    console.log(chunk.startS, chunk.samples.length);
  }
}
```

- Stretches that follow on from each other give exactly what the whole gives: the same samples, frames and times. For `audioChunks`, make each a whole number of chunks long, and `chunkS` a whole number of samples (`chunkS * sampleRate`).
- A frame belongs to the stretch it starts in, so a stretch of a video can have no frames before the video ends.
- Each stretch is decoded from the start of the file, because seeking is not exact in every format. A later stretch therefore takes longer than the first.
- Where the channels or the sample rate change within a file, as in some broadcasts, the sound is written to a temporary file first. For such a file `maxBytes` counts from the start of the file to the end of the stretch.

## Read a file's header

`readHeader(bytes)` says what a file is from its first bytes. It is synchronous, needs no FFmpeg and decodes nothing:

```js
readHeader(await readFile("phoebe.wav")); // { mediaType: "audio/wav", durationS: 7.435 }
```

- **Images:** `width` and `height` for PNG, JPEG, GIF, WebP, BMP, TIFF, HEIC and HEIF (`image/heic`, `image/heif`); a HEIC or HEIF size is the one shown, after a 90 or 270 degree turn.
- **Audio and video:** the type of WAV, MP3, AAC, FLAC, Ogg, AIFF, CAF, AMR, MP4, M4A, MOV, 3GP, WebM, Matroska, AVI, Windows Media, FLV and MPEG. A Matroska, WebM, MP4, MOV or 3GP file that holds only sound has the type of video, because its start names the container only. `durationS` for WAV, MP4, M4A, MOV and 3GP, when the header has it.
- **Anything else:** `undefined`.

The names are those of [`detectMediaType`](api.md#detection), which covers documents too. The first bytes of a large file are enough for its type; an MP4 can keep its length at its end, so pass the whole file for that. For the length of any type, and the codecs, use `probeMedia`.

## Tell audio from video

`mediaKind(name, head)` returns `"audio"`, `"video"` or `undefined` from the file's first `mediaHeadBytes` (4096) bytes, which win over its name. Without `head` it goes by the name and may return `"unsure"`: a `.ts` file can be a video or TypeScript.

## Transcribe with a hosted service

`elevenLabsTranscriber` sends the recording to [ElevenLabs](https://elevenlabs.io/docs/overview/capabilities/speech-to-text) and needs no model and no package. The file goes as it is, so FFmpeg is needed only for the length of a file, which gives the price. It takes every audio and video type that GroveConvert detects (AMR is the only one we have not tried), and works wherever a local transcriber does. Set `ELEVENLABS_API_KEY` to a key that has the Speech to Text permission. Save this as `cloud.mjs`:

```js
import { readFile } from "node:fs/promises";
import { cite, convert, estimate } from "@clockgrove/groveconvert";
import { elevenLabsTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = elevenLabsTranscriber({ keyEnv: "ELEVENLABS_API_KEY" });
const recordings = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });

const name = process.argv[2];
const bytes = await readFile(name);
const options = {
  name,
  converters: [recordings],
  converter: recordings.id, // a hosted service runs only when it is named
  limits: { timeoutMs: 600_000 },
};
const { durationS, price } = await estimate(bytes, options); // sends nothing
console.log(`${durationS} s, $${price.usd}`);

const doc = await convert(bytes, options);
for (const s of doc.segments) {
  const anchors = doc.anchors.filter((a) => s.anchors.includes(a.id));
  console.log(cite(anchors), doc.markdown.slice(s.start, s.end));
}
```

```console
$ node cloud.mjs phoebe.wav
7.435 s, $0.000413
00:00:00–00:00:04 "Well, I don't wish to see it anymore," observed Phoebe, turning away her eyes.
00:00:05–00:00:07 "It is certainly very like the old portrait."
```

| Option      | Meaning                                                                                                                                                                                                               |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`    | Required. The name of the variable that holds the key                                                                                                                                                                 |
| `model`     | `"scribe_v3"` by default                                                                                                                                                                                              |
| `speakers`  | `true` by default: when there is more than one voice, each segment says whose it is, as `Speaker 1`, `Speaker 2`                                                                                                      |
| `retention` | `"provider-terms"` by default. `"zero"` asks the service to [keep nothing](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode); for an account that may not, the call fails with `no_zero_retention` |
| `id`        | `"elevenlabs"` by default. It names the service in errors                                                                                                                                                             |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                                                      |

It got 2.8% of the words wrong in the 8 minutes of read English that the [local models](#speech-models) were measured on, and took 6 seconds.

It costs $0.20 for each hour of a recording ([ElevenLabs pricing](https://elevenlabs.io/pricing/api), read 2026-12-22). `estimate` says what one recording costs and sends nothing. Without FFmpeg it knows the length of an uncompressed WAV only, and the price of another file is `"unknown"`.

A transcriber called with samples, such as the pieces from `audioChunks`, sends them as one WAV. A gap between two pieces is sent, and charged, as silence.

`openRouterTranscriber` and `vercelAiGatewayTranscriber` have been tried against the live service, with short recordings and many models, and so have `assemblyAiTranscriber` and `deepgramTranscriber` with their default models and `cloudflareAiGatewayTranscriber` with its three. Each takes the same `transcriptionConverter` as above, runs only when it is named, and sends the file out of your machine. Construct one instead of `elevenLabsTranscriber`, with its own `keyEnv`, and for the last three a `model`. `estimate` sends nothing.

**AssemblyAI.** [`assemblyAiTranscriber`](https://www.assemblyai.com/docs/speech-to-text/pre-recorded-audio) uploads the file, asks for the transcript and checks every 3 seconds until it is ready or `timeoutMs` (10 minutes by default) passes, which gives `service_failed` with `timeout`. Use a key in `ASSEMBLYAI_API_KEY`.

| Option      | Meaning                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `keyEnv`    | Required. The name of the variable that holds the key                                                                                                                                                                    |
| `model`     | `"assemblyai-stt-3-7"` by default                                                                                                                                                                                        |
| `speakers`  | `true` by default: each segment says whose it is, when there is more than one voice                                                                                                                                      |
| `retention` | Only `"provider-terms"`, the default. AssemblyAI has no way to [keep nothing](https://www.assemblyai.com/docs/data-retention-and-model-training) for one request, so `"zero"` fails at construction with `invalid_input` |
| `id`        | `"assemblyai"` by default                                                                                                                                                                                                |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                                                         |

It takes a file of up to 2.2 GB. It costs $0.21 for each hour of a recording, and $0.02 more with `speakers` ([AssemblyAI pricing](https://www.assemblyai.com/pricing), read 2026-12-22). A balance below zero gives `over_quota`, and a transcript that fails for the size of the file gives `too_large`.

**Deepgram.** [`deepgramTranscriber`](https://developers.deepgram.com/docs/pre-recorded-audio) sends the file as it is in one `POST https://api.deepgram.com/v1/listen`, with `Authorization: Token <key>`, and uses the built-in `fetch`. It asks for `smart_format=true`, which gives punctuation and capitals, and with `speakers` for `diarize_model=latest`, which names the voices `Speaker 1`, `Speaker 2`. The language you pass goes as `language`, a BCP 47 tag; with none it sends `detect_language=true`, because Deepgram otherwise takes every recording for English. Use a key in `DEEPGRAM_API_KEY`.

| Option      | Meaning                                                                                                                                                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`    | Required. The name of the variable that holds the key                                                                                                                                                                                                                                                                        |
| `model`     | `"nova-3"` by default                                                                                                                                                                                                                                                                                                        |
| `speakers`  | `true` by default: each segment says whose it is, when there is more than one voice                                                                                                                                                                                                                                          |
| `retention` | `"provider-terms"` by default: Deepgram keeps requests for its Model Improvement Program unless a request opts out. `"zero"` sends `mip_opt_out=true`, and Deepgram [keeps nothing](https://developers.deepgram.com/trust-security/your-data) after the response. Any other value fails at construction with `invalid_input` |
| `id`        | `"deepgram"` by default                                                                                                                                                                                                                                                                                                      |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                                                                                                                                                             |

It takes a file of up to 2 GB (2,000,000,000 bytes); a larger one is refused before it is sent, with `too_large`. Deepgram stops after 10 minutes of processing with a 504, which gives `service_failed` with `timeout`. It costs $0.258 for each hour of a recording, speakers included, for `nova-3` and `nova-3-general` ([Deepgram pricing](https://deepgram.com/pricing), read 2026-12-22). Any other model, and `retention: "zero"`, is `"unknown"`: Deepgram says that opting out may change the price, and gives no such rate. A bad key gives `credential_rejected`, no credits `over_quota`, and a model the project may not use or audio that is corrupt `request_refused`. Deepgram's `err_code` is in `details.serviceCode`. The key is never in an error.

**OpenRouter.** [`openRouterTranscriber`](https://openrouter.ai/docs/guides/overview/multimodal/stt) sends the file as a multipart upload, with the times of each segment and word, to the provider of the model you choose. Use a key in `OPENROUTER_API_KEY`.

| Option      | Meaning                                                                                                                                                                                       |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`    | Required. The name of the variable that holds the key                                                                                                                                         |
| `model`     | Required, with no default. The model as OpenRouter names it, such as `"openai/whisper-1"`; without it the call fails at construction with `invalid_input`                                     |
| `speakers`  | `false` by default. Only some models can tell voices apart, and the others refuse the request, so ask only for one that can                                                                   |
| `retention` | `"provider-terms"` by default. `"zero"` sends `provider: { zdr: true }`, so the request goes only to [endpoints that keep nothing](https://openrouter.ai/docs/guides/privacy/data-collection) |
| `id`        | `"openrouter"` by default                                                                                                                                                                     |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                              |

It takes a file of up to 25 MB. The price is `"unknown"`: OpenRouter states prices for a token, not for an hour. A request that a model refuses with a 400 is sent once more without times, unless you asked for `speakers`, since some models give none. When a model gives text with no times, the transcript is one segment for the whole recording, with the warning `no_timestamps`. A 403 is a guardrail or a moderation flag, not a bad key, and gives `request_refused`.

**Vercel AI Gateway.** [`vercelAiGatewayTranscriber`](https://vercel.com/docs/ai-gateway/modalities/speech-to-text) sends the file as base64 in a JSON body to `POST https://ai-gateway.vercel.sh/v4/ai/transcription-model`, to the provider of the model you choose. Use a key in `AI_GATEWAY_API_KEY`.

| Option      | Meaning                                                                                                                                                                           |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`    | Required. The name of the variable that holds the key                                                                                                                             |
| `model`     | Required, with no default. The model as the gateway names it, such as `"elevenlabs/scribe-v2"`; without it the call fails at construction with `invalid_input`                    |
| `speakers`  | `false` by default. Asks an ElevenLabs or Microsoft model to tell the voices apart; any other model fails at construction with `invalid_input`, since its reply gives no speakers |
| `retention` | `"provider-terms"` by default. `"zero"` sends `providerOptions: { gateway: { zeroDataRetention: true } }`, so the request goes only to providers that keep nothing                |
| `id`        | `"vercel-ai-gateway"` by default                                                                                                                                                  |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                  |

No size limit is documented, so this package refuses a file over 400,000,000 bytes. The price is `"unknown"`: the catalog lists a price per second for each model. The language you pass goes in the provider's own options, under `providerOptions`: `languageCode` for ElevenLabs, `language` for OpenAI, Groq and Deepgram. Deepgram models are also asked for punctuation, and to detect the language when you pass none; pass it when you know it, since a short recording detected wrongly can come back empty. For any other provider it is not sent, and the transcript has the warning `language_unsupported`. When a model gives a time for each word, the words are joined into sentences. A reply with no times is one segment for the whole recording, with the warning `no_timestamps`. With `retention: "zero"`, a model with no such provider fails with `unavailable` and `no_zdr_host`, and a 403 on a plan without zero data retention gives `request_refused`.

**Cloudflare AI Gateway.** [`cloudflareAiGatewayTranscriber`](https://developers.cloudflare.com/ai-gateway/) sends the file as base64 in a JSON body to `POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run`. Use a token in `CLOUDFLARE_API_TOKEN`, with the permission Workers AI: Read.

| Option      | Meaning                                                                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keyEnv`    | Required. The name of the variable that holds the token                                                                                                                                                          |
| `accountId` | Required. The Cloudflare account id, letters and digits only                                                                                                                                                     |
| `gateway`   | `"default"` by default. The AI Gateway to send through, as `cf-aig-gateway-id`                                                                                                                                   |
| `model`     | Required: `"elevenlabs/scribe-v3"`, `"xai/grok-stt"` or `"@cf/openai/whisper-large-v3-turbo"`. Any other fails at construction with `invalid_input` naming the model, since its reply is not known to give times |
| `speakers`  | `false` by default. Not with `@cf/openai/whisper-large-v3-turbo`, which cannot tell voices apart                                                                                                                 |
| `retention` | `"provider-terms"` by default. `"zero"` only for `@cf/openai/whisper-large-v3-turbo`; for another model it fails at construction with `invalid_input`                                                            |
| `id`        | `"cloudflare-ai-gateway"` by default                                                                                                                                                                             |
| `fetch`     | The `fetch` to send with; default the global one                                                                                                                                                                 |

Every request sends `cf-aig-collect-log: false`, so AI Gateway logs neither the audio nor the transcript; with Unified Billing, billing metadata is still logged. With `"zero"` it also sends `cf-aig-skip-cache: true`, so that nothing is cached. `elevenlabs/scribe-v3` and `xai/grok-stt` need prepaid Unified Billing credit on the account. Whisper sometimes gives a recording as one segment in lower case with no punctuation. A file of up to 18,749,925 bytes (a 25 MB data URI) goes to scribe or grok, and up to 400,000,000 bytes to whisper. It costs $0.19998 for each hour with `elevenlabs/scribe-v3`, $0.10002 with `xai/grok-stt` and $0.03078 with `@cf/openai/whisper-large-v3-turbo`, read 2026-12-22.

For any of these five, the script above needs only two lines changed. For AssemblyAI:

```js
import { assemblyAiTranscriber, transcriptionConverter } from "@clockgrove/groveconvert/media";

const transcriber = assemblyAiTranscriber({ keyEnv: "ASSEMBLYAI_API_KEY" });
```

## Use your own transcriber

To use another speech service, wrap it. `serviceTranscriber` makes a `Transcriber` from one function, `send`, which gets the recording as a `Blob` and returns the segments. `hostedService` from the package root makes the request, and `speechSegments` joins the words of the reply into sentences.

This is a whole wrapper for a real API, and close to what `elevenLabsTranscriber` does. Save this as `my-scribe.mjs`:

```js
import { hostedService } from "@clockgrove/groveconvert";
import { serviceTranscriber, speechSegments, transcribe } from "@clockgrove/groveconvert/media";

const service = hostedService({
  id: "my-scribe", // names the service in errors
  keyEnv: "ELEVENLABS_API_KEY",
  auth: (key) => ({ "xi-api-key": key }), // default: Authorization: Bearer <key>
  explain: ({ body }) => ({ message: body?.detail?.message }), // the service's words for a failure
});

export const myScribe = serviceTranscriber({
  id: "my-scribe",
  revision: "1-scribe_v3", // change it when the model or a setting changes
  retention: "provider-terms",
  maxFileBytes: 4_999_999_999, // a larger file is refused before it is sent
  price: { usdPerHour: 0.2, source: "https://elevenlabs.io/pricing/api", read: "2026-12-22" },
  async send(file, { language, signal, timeoutMs }) {
    const body = new FormData();
    body.set("model_id", "scribe_v3");
    body.set("tag_audio_events", "false");
    if (language) body.set("language_code", language);
    body.set("file", file, "recording");
    const url = "https://api.elevenlabs.io/v1/speech-to-text";
    const reply = await service.request(url, { body, signal, timeoutMs });
    // Each word with its times. The reply gives the spaces too, so the texts join as they are.
    const words = reply.words.map((w) => ({ text: w.text, startS: w.start, endS: w.end }));
    return {
      segments: speechSegments(words), // one for each sentence
      language: new Intl.Locale(reply.language_code).language,
      audioS: reply.audio_duration_secs,
      warnings: [],
    };
  },
});

const { segments } = await transcribe({ path: process.argv[2] }, { transcriber: myScribe });
for (const { startS, endS, text } of segments) console.log(startS, endS, text);
```

```console
$ node my-scribe.mjs phoebe.wav
0.54 4.4 "Well, I don't wish to see it anymore," observed Phoebe, turning away her eyes.
5.08 7.06 "It is certainly very like the old portrait."
```

Pass it to `transcriptionConverter` as above to get documents. For another service, change these:

- **`auth`**, when the key does not go in `Authorization: Bearer`.
- **`send`**: the address, the fields and how the reply names its words. Return times in seconds. Join the words with `speechSegments`, or return the service's own sentences as segments, each with `startS`, `endS`, plain `text` and, when known, `speaker`.
- **Spaces.** `speechSegments` joins texts as they are. When the reply has words without spaces, put one before each: `` text: ` ${w.word}` ``. Look at a real reply first: Whisper's words also lack the punctuation that its text has, and then the service's own segments are the better source.
- **`price`**, from the service's own page, and the date you read it. Leave it out when the service does not charge by the hour, and `estimate` says `"unknown"`.
- **`paid: false`**, for a service of your own that costs nothing. It still has to be named, because the file leaves the machine.

What `hostedService` does for you, and the errors it throws, are in [recipes.md](recipes.md#wrap-a-hosted-service).

For a model that runs in your own process, write a `Transcriber` yourself: an `id`, a `revision` that changes when its output may change, `paid` and `leavesMachine`, both false, and `transcribe`, which gets the decoded audio.

## How FFmpeg runs

FFmpeg runs as a separate program with fixed arguments, no shell and none of your environment variables. It may open only local files, and only audio and video containers, so a playlist cannot make it read another file. It is stopped when it passes `timeoutMs` (10 minutes by default) or `maxBytes`, or when `signal` aborts, and its temporary files are deleted.

To run it in a container or a sandbox, pass a function as `ffmpeg` instead of a path. It gets an `FfmpegJob`, decides which paths FFmpeg sees, and returns the exit code and standard error. `ffmpegRunner(path)` is the plain runner, to wrap or copy. Whatever the runner, only regular files are read from the output folder; anything else there is a failed decode.

`mediaRevision` changes whenever decoded audio or frames may differ for the same file. Keep it in the key of anything you cache from them.

## Errors and warnings

These functions throw the same [`ConvertError`](api.md#errors) as `convert`. `details.reason` tells the cases apart:

| `code`           | `details.reason`                             | What to do                                                                 |
| ---------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| `unavailable`    | `ffmpeg_missing`                             | The file is not a plain WAV and no `ffmpeg` was passed                     |
| `unavailable`    | `ffmpeg_not_started`                         | Check the path you passed                                                  |
| `unavailable`    | `model_missing`                              | Call `installSpeechModel`; `details.missing` lists the files               |
| `unavailable`    | `package_missing`, `platform_unsupported`    | The message has the install command, or says why the model cannot run here |
| `unavailable`    | `download_failed`                            | Try again later; files that arrived whole are kept                         |
| `convert_failed` | `decode_failed`                              | The file is damaged or is not audio or video                               |
| `convert_failed` | `no_audio`                                   | `decodeAudio` and `audioChunks` found no sound                             |
| `convert_failed` | `not_captions`                               | `parseCaptions` got other text                                             |
| `input_refused`  | `output_too_large`, with `limit: "maxBytes"` | Raise `maxBytes`, or `maxInflatedBytes` for `convert`                      |
| `input_refused`  | None, with `limit: "timeoutMs"`              | Raise `timeoutMs`                                                          |
| `input_refused`  | `too_large`, with `service`                  | The hosted service does not take a file this large. Nothing was charged    |

A hosted service adds `credential_missing`, `service_failed` and `request_refused`; [recipes.md](recipes.md#what-goes-wrong) lists them. ElevenLabs gives `credential_rejected` for a key without the Speech to Text permission too, and the message says so. AssemblyAI, Deepgram, OpenRouter, the Vercel AI Gateway and the Cloudflare AI Gateway give `over_quota` for a spent account or a rate limit, with `retryAfterS` when the service says how long to wait, and `too_large` for a file over the service's limit. ElevenLabs gives `unavailable` with `no_zero_retention` when `retention: "zero"` is not open to the account; nothing is sent again under other terms. A video with no sound gives the warning `no_audio` when `ffmpeg` is passed, and `request_refused` without it, because the service calls it damaged.

`transcribe` gives warnings rather than errors for three cases: `no_audio`, when a file has no sound and the transcript is empty; `speech_may_be_missing`, when Whisper ran on a [processor where it can leave out speech](#speech-models); and `language_unsupported`, when the model does not know the language you passed or the Vercel AI Gateway has no way to send it to the model's provider, when Nano was unsure of most speech, or when Parakeet was unsure of most words and so probably does not know the language it heard.

## Public declarations

These TypeScript declarations cover `@clockgrove/groveconvert/media`. `Converter`, `Retention` and `VisionRoute` come from the [package root](api.md#public-declarations), `Device` is `"auto" | "cpu" | "coreml"`, and `Provider` is `"cuda" | "coreml" | "dml" | "cpu"`.

```ts
export interface FfmpegJob {
  input: MediaSource;
  args(paths: { input: string; output: string }): readonly string[];
  outputDir: string;
  maxOutputBytes: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface FfmpegResult {
  code: number | null;
  stderr: string;
}

export type FfmpegRunner = (job: FfmpegJob) => Promise<FfmpegResult>;

export interface MediaOptions {
  ffmpeg?: string | FfmpegRunner;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type MediaSource =
  | {
      path: string;
    }
  | {
      bytes: Uint8Array;
    };

export declare function ffmpegRunner(ffmpeg: string): FfmpegRunner;

export declare const mediaHeadBytes = 4096;

export declare function mediaKind(name: string, head: Uint8Array): "audio" | "video" | undefined;
export declare function mediaKind(
  name: string,
  head?: Uint8Array,
): "audio" | "video" | "unsure" | undefined;

export interface StretchOptions {
  startS?: number;
  maxS?: number;
  onEnd?: () => void;
}

export interface DecodeAudioOptions extends MediaOptions, StretchOptions {
  sampleRate: number;
  maxBytes?: number;
}

export interface MediaInfo {
  durationS?: number;
  durationExact: boolean;
  audio?: {
    codec: string;
    sampleRate: number;
    channels: number;
  };
  video?: {
    codec: string;
    width: number;
    height: number;
  };
}

export interface VideoFrame {
  startS: number;
  endS: number;
  image: Uint8Array;
  mediaType: "image/png" | "image/jpeg";
}

export interface VideoFrameOptions extends MediaOptions, StretchOptions {
  sceneThreshold?: number;
  everyS?: number;
  maxWidth?: number;
  mediaType?: VideoFrame["mediaType"];
  maxBytes?: number;
}

export declare function audioChunks(
  source: MediaSource,
  options: DecodeAudioOptions & {
    chunkS: number;
  },
): AsyncGenerator<AudioSamples>;

export declare function decodeAudio(
  source: MediaSource,
  options: DecodeAudioOptions,
): Promise<AudioSamples>;

export declare const mediaRevision = "2";

export interface MediaHeader {
  mediaType: string;
  width?: number;
  height?: number;
  durationS?: number;
}

export declare function readHeader(bytes: Uint8Array): MediaHeader | undefined;

export declare function probeMedia(source: MediaSource, options?: MediaOptions): Promise<MediaInfo>;

export declare function videoFrames(
  source: MediaSource,
  options?: VideoFrameOptions,
): AsyncGenerator<VideoFrame>;

export interface AudioSamples {
  samples: Float32Array;
  sampleRate: number;
  startS?: number;
}

export declare function encodeWav({ samples, sampleRate }: AudioSamples): Uint8Array;

export type AudioInput = AudioSamples | AsyncIterable<AudioSamples> | Iterable<AudioSamples>;

export interface HourlyPrice {
  usdPerHour: number;
  source: string;
  read: string;
}

export interface Transcriber {
  readonly id: string;
  readonly revision: string;
  readonly paid: boolean;
  readonly leavesMachine: boolean;
  readonly retention?: Retention;
  readonly price?: HourlyPrice;
  transcribe(audio: AudioInput, options?: TranscribeOptions): Promise<Transcript>;
  detectLanguage?(
    audio: AudioInput,
    options?: {
      signal?: AbortSignal;
    },
  ): Promise<string | undefined>;
  transcribeFile?(source: MediaSource, options?: TranscribeOptions): Promise<Transcript>;
}

export interface TranscribeOptions {
  language?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (progress: { audioS: number }) => void;
}

export interface Transcript {
  segments: TranscriptSegment[];
  language?: string;
  audioS: number;
  warnings: TranscriptWarning[];
}

export interface TranscriptSegment {
  startS: number;
  endS: number;
  text: string;
  speaker?: string;
}

export interface TranscriptWarning {
  code: string;
  message: string;
}

export declare function transcribe(
  source: MediaSource,
  options: MediaOptions &
    TranscribeOptions & {
      transcriber: Transcriber;
      maxBytes?: number;
    },
): Promise<Transcript>;

export interface DeviceReport {
  component: "cohere" | "whisper" | "parakeet" | "silero";
  provider: Provider;
  verified: boolean;
  fallback: boolean;
}

export interface InstallProgress {
  file: string;
  bytes: number;
  totalBytes: number;
}

export interface ModelLocation {
  model?: SpeechModelId;
  modelsDir: string;
}

export interface SpeechModel {
  id: SpeechModelId;
  revision: string;
  title: string;
  licence: string;
  bytes: number;
  languages: "many" | readonly string[];
  files: readonly SpeechModelFile[];
}

export interface SpeechModelFile {
  folder: string;
  path: string;
  sha256: string;
  bytes: number;
  urls: readonly string[];
}

export type SpeechModelId =
  "cohere-transcribe-2.0-nano" | "parakeet-tdt-0.6b-v3" | "whisper-large-v3-turbo";

export declare const defaultSpeechModel: SpeechModelId;

export declare function installSpeechModel(
  options: ModelLocation & {
    onProgress?: (p: InstallProgress) => void;
    signal?: AbortSignal;
  },
): Promise<void>;

export declare function loadTranscriber(
  options: ModelLocation & {
    device?: Device;
    onDevice?: (report: DeviceReport) => void;
  },
): Promise<Transcriber>;

export declare function speechModelInstalled(where: ModelLocation): Promise<boolean>;

export declare const speechModels: Readonly<Record<SpeechModelId, SpeechModel>>;

export interface ServiceTranscriberOptions {
  id: string;
  revision: string;
  paid?: boolean;
  retention?: Retention;
  maxFileBytes?: number;
  price?: HourlyPrice;
  send(file: Blob, options: TranscribeOptions): Promise<Transcript>;
}

export declare function serviceTranscriber(options: ServiceTranscriberOptions): Transcriber;

export interface SpokenWord {
  text: string;
  startS: number;
  endS: number;
  speaker?: string;
}

export declare function speechSegments(words: Iterable<SpokenWord>): TranscriptSegment[];

export interface ElevenLabsTranscriberOptions {
  keyEnv: string;
  id?: string;
  model?: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function elevenLabsTranscriber(options: ElevenLabsTranscriberOptions): Transcriber;

export interface AssemblyAiTranscriberOptions {
  keyEnv: string;
  id?: string;
  model?: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function assemblyAiTranscriber(options: AssemblyAiTranscriberOptions): Transcriber;

export interface DeepgramTranscriberOptions {
  keyEnv: string;
  id?: string;
  model?: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function deepgramTranscriber(options: DeepgramTranscriberOptions): Transcriber;

export interface OpenRouterTranscriberOptions {
  keyEnv: string;
  id?: string;
  model: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function openRouterTranscriber(options: OpenRouterTranscriberOptions): Transcriber;

export interface VercelAiGatewayTranscriberOptions {
  keyEnv: string;
  id?: string;
  model: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function vercelAiGatewayTranscriber(
  options: VercelAiGatewayTranscriberOptions,
): Transcriber;

export interface CloudflareAiGatewayTranscriberOptions {
  keyEnv: string;
  accountId: string;
  gateway?: string;
  id?: string;
  model: string;
  speakers?: boolean;
  retention?: Retention;
  fetch?: typeof fetch;
}

export declare function cloudflareAiGatewayTranscriber(
  options: CloudflareAiGatewayTranscriberOptions,
): Transcriber;

export interface VideoConverterOptions {
  route: VisionRoute;
  model: string;
  keyEnv: string;
  accountId?: string;
  retention?: Retention;
  id?: string;
  ffmpeg?: MediaOptions["ffmpeg"];
  partS?: number;
  transcriber?: Transcriber;
  fetch?: typeof fetch;
}

export declare function videoConverter(options: VideoConverterOptions): Converter;

export interface TranscriptionConverterOptions {
  transcriber: Transcriber;
  ffmpeg?: MediaOptions["ffmpeg"];
  language?: string;
  frames?: Omit<VideoFrameOptions, keyof MediaOptions | keyof StretchOptions> | false;
}

export declare function transcriptionConverter(options: TranscriptionConverterOptions): Converter;

export declare function parseCaptions(
  text: string,
  options?: {
    type?: "vtt" | "srt";
  },
): Promise<{
  segments: TranscriptSegment[];
  warnings: TranscriptWarning[];
}>;
```
