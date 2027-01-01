# Audio and video

- [Set it up](#set-it-up)
- [Transcribe to a document](#transcribe-to-a-document)
- [Other jobs](#other-jobs)
- [When it fails](#when-it-fails)

`@clockgrove/groveconvert/media` transcribes on this machine. No file leaves it and no key is needed, unless the user chooses a hosted service: `elevenLabsTranscriber`, `assemblyAiTranscriber`, `deepgramTranscriber`, `openRouterTranscriber`, `vercelAiGatewayTranscriber` or `cloudflareAiGatewayTranscriber` takes the place of `loadTranscriber`, and the `groveconvert-hosted` skill covers it. The command and the MCP server do not take audio or video.

## Set it up

Three things are not in the default install. Tell the user the download size before you start it.

1. **FFmpeg**, for every type but uncompressed WAV. Find it with `command -v ffmpeg`, or ask the user to install it, and pass its full path. The package never searches for it.
2. **A speech model's package.** Install one:

| Model                               | Languages                     | Package                                       | Download | Choose it for                            |
| ----------------------------------- | ----------------------------- | --------------------------------------------- | -------- | ---------------------------------------- |
| `cohere-transcribe-2.0-nano`, the default | 14 | `npm install @huggingface/transformers@4.4.0` | 547 MB | All 14, including English |
| `parakeet-tdt-0.6b-v3` | 25 European, English included | `npm install sherpa-onnx-node@2.0.4`          | 673 MB   | Other supported European languages     |
| `whisper-large-v3-turbo`            | Most                          | `npm install @huggingface/transformers@4.4.0` | 2.99 GB  | Any other language; needs 5 GB of memory |

3. **The model's files**, which `installSpeechModel` downloads once into the folder you choose. Keep that folder out of Git.

On Windows x64, if `System32` contains `onnxruntime.dll`, use Node.js 26.1 or later with experimental FFI enabled (the default). This lets all three models load the packaged ONNX Runtime before Windows can select its own copy.

Use the default, **Cohere Transcribe 2.0 Nano** (`cohere-transcribe-2.0-nano`, 547 MB), for Arabic, Chinese, Dutch, English, French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese, Spanish and Vietnamese. Prefer Nano even when Parakeet also knows the language. Choose Parakeet for Bulgarian, Croatian, Czech, Danish, Estonian, Finnish, Hungarian, Latvian, Lithuanian, Maltese, Romanian, Russian, Slovak, Slovenian, Swedish and Ukrainian. Choose Whisper for the rest. Nano runs on the CPU. Neither Nano nor Parakeet identifies the language, so pass `language` when known.

For English, `transcriptionConverter({ transcriber, language: "eng" })` gives all three models the same code as `"english"` or `"en"`. Parakeet accepts `"Romanian"` as `"ro"` and warns for unsupported or unrecognized languages. Javanese is `"jv"` in every result, from Whisper too. If it cannot use a hint such as `"yue"`, it warns and detects a supported language.

## Transcribe to a document

```js
// transcribe.mjs
import { readFile } from "node:fs/promises";
import { chunk, cite, convert } from "@clockgrove/groveconvert";
import {
  installSpeechModel,
  loadTranscriber,
  transcriptionConverter,
} from "@clockgrove/groveconvert/media";

const speech = { modelsDir: "models" };
await installSpeechModel(speech); // does nothing when the files are there
const transcriber = await loadTranscriber(speech); // load once, use for every file
const recordings = transcriptionConverter({ transcriber, ffmpeg: process.env.FFMPEG });

const name = process.argv[2] ?? "talk.wav";
const doc = await convert(await readFile(name), {
  name,
  converters: [recordings],
  limits: { timeoutMs: 3_600_000 }, // the default 60 seconds is too short
});
for (const w of doc.warnings) console.error(w.code, w.message);
for (const c of chunk(doc)) console.log(cite(c.anchors), c.text);
```

Each segment is a paragraph with a `{ startS, endS }` anchor. Everything else, such as chunks and citations, works as for any other file.

## Other jobs

| Job                                                                     | Function                                                                             |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Words and times only, as for subtitles                                  | `transcribe({ path }, { transcriber, ffmpeg })` returns `segments` with plain `text` |
| Captions as plain text                                                  | `parseCaptions(text)`; times are seconds to the millisecond, such as `1.582` |
| Samples, to trim, analyse or resample                                   | `decodeAudio`, or `audioChunks` for a long file; `encodeWav` writes them             |
| Pictures from a video                                                   | `videoFrames`, or `frames: { everyS: 10 }` on the converter with `assets: true`      |
| What a video shows, in words | `videoConverter`, which uploads the video: see the `groveconvert-hosted` skill |
| Part of a long recording, or all of it a part at a time | `startS`, `maxS` and `onEnd` on `decodeAudio`, `audioChunks` or `videoFrames`; `maxBytes` then counts for each part |
| Length, codecs and picture size                                         | `probeMedia`                                                                         |
| A file's type, an image's size (PNG, JPEG, GIF, WebP, BMP, TIFF, HEIC, HEIF), a WAV's or MP4's length, without FFmpeg | `readHeader(bytes)`; an MP4, WebM or Matroska file of sound only has the type of video |

A frame is a picture; nothing here says what it shows. For that, use the `groveconvert-hosted` skill. Full reference: https://github.com/clockgrove/groveconvert/blob/main/docs/media.md

## When it fails

| `code` and `details.reason`                           | Do                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------- |
| `converter_missing` for an audio or video type        | Pass `transcriptionConverter` in `converters`, as above         |
| `unavailable`: `ffmpeg_missing`, `ffmpeg_not_started` | Pass FFmpeg's full path                                         |
| `unavailable`: `model_missing`                        | Call `installSpeechModel` with the same `model` and `modelsDir` |
| `unavailable`: `package_missing`                      | Install the model's package, above                              |
| `unavailable`: `platform_unsupported`                 | On Intel Macs use Parakeet                                             |
| `unavailable`: `download_failed`                      | Try again; check that huggingface.co, or for Nano and Parakeet github.com, can be reached             |
| `convert_failed`: `decode_failed`                     | The file is damaged. Report it                                  |
| `input_refused` with `limit: "timeoutMs"`             | Raise `limits.timeoutMs`                                        |

An empty transcript with the warning `no_audio` means the file has no sound. The warning `language_unsupported` means the model does not know the language you passed, or was unsure of most words: check the language and choose a model from the table above.
