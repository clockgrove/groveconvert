# Audio and video

`@clockgrove/groveconvert/media` transcribes speech, decodes audio and picks out video frames on your machine. It opens no connection, except when you call `installSpeechModel` to download a model.

- [What you need](#what-you-need)
- [Choose a function](#choose-a-function)
- [Transcribe](#transcribe)
- [Speech models](#speech-models)
- [Read captions](#read-captions)
- [Decode audio](#decode-audio)
- [Take frames from a video](#take-frames-from-a-video)
- [Read a file's header](#read-a-files-header)
- [Tell audio from video](#tell-audio-from-video)
- [Use your own transcriber](#use-your-own-transcriber)
- [How FFmpeg runs](#how-ffmpeg-runs)
- [Errors and warnings](#errors-and-warnings)
- [Public declarations](#public-declarations)

## What you need

The default install has none of these, so add only what your job uses:

| For                                              | Add                                                                                                                 |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Any file other than WAV                          | [FFmpeg](https://ffmpeg.org), from your system's packages. Pass its full path as `ffmpeg`; it is never searched for |
| Speech in English or 24 other European languages | The Parakeet model: the package `sherpa-onnx-node`, and a 673 MB download by `installSpeechModel`                   |
| Speech in any other language                     | The Whisper model: the package `@huggingface/transformers`, and a 2.99 GB download by `installSpeechModel`          |

Install one of the two packages. The examples take FFmpeg's path from a variable:

```sh
npm install sherpa-onnx-node@2.0.4            # Parakeet
npm install @huggingface/transformers@4.3.2   # Whisper
export FFMPEG=$(command -v ffmpeg)
```

An uncompressed WAV is read without FFmpeg.

## Choose a function

| You want                                                               | Use                                                                           |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A recording as a [document](format.md), to chunk, cite and search      | `transcriptionConverter`, passed to `convert`                                 |
| Only the words and their times, such as for subtitles                  | `transcribe`                                                                  |
| To transcribe audio you already hold as samples                        | The transcriber's own `transcribe`                                            |
| Captions as plain text                                                 | `parseCaptions`; for a document, pass the caption file to `convert`           |
| All the samples at once, for a short file                              | `decodeAudio`, at 4 bytes of memory for each sample                           |
| The samples piece by piece, for a long file                            | `audioChunks`                                                                 |
| Pictures of what a video shows                                         | `videoFrames`; as assets of the document, `transcriptionConverter`'s `frames` |
| The length, codecs and picture size                                    | `probeMedia`, which decodes nothing                                           |
| A file's type, an image's size or a recording's length, without FFmpeg | `readHeader`                                                                  |
| Only whether a file is audio or video, by name when you have no bytes  | `mediaKind`                                                                   |

`convert` takes bytes. The functions here also take `{ path }`, which never reads the whole file into memory.

## Transcribe

The [README](../README.md#audio-and-video) has two complete scripts: `transcribe.mjs` turns a recording into a document, and `subtitles.mjs` writes an SRT file.

`transcriptionConverter({ transcriber, ffmpeg, language, frames })` makes a converter with the id `transcription`. Each segment becomes a paragraph with a `{ startS, endS }` anchor, and `metadata.language` holds the language. It takes every audio and video type that GroveConvert [detects](formats.md#audio-and-video). When the transcriber runs here and is free, `convert` picks it for a recording without your naming it. One that costs money or sends the file away must be named: `converter: "transcription"`. Two limits matter:

- **Time.** `convert` stops after 60 seconds, model loading included. Pass `limits: { timeoutMs }` for the length of your recordings.
- **Size.** `convert` takes 100 MiB of input (`maxBytes`) and 512 MiB of decoded audio (`maxInflatedBytes`), which is over 4 hours.

`transcribe(source, { transcriber, ffmpeg, language, onProgress, signal, timeoutMs, maxBytes })` returns `{ segments, language, audioS, warnings }`. Segment text is plain text, not Markdown. `timeoutMs` here covers FFmpeg only; stop the model with `signal`.

Times count from the start of the file. When a video's sound starts late, the segments do too, so they match what a player shows.

## Speech models

| `model`                             | Languages                     | Download | Package                     | Licence of the model |
| ----------------------------------- | ----------------------------- | -------- | --------------------------- | -------------------- |
| `parakeet-tdt-0.6b-v3`, the default | 25 European, English included | 673 MB   | `sherpa-onnx-node`          | CC-BY-4.0            |
| `whisper-large-v3-turbo`            | Most                          | 2.99 GB  | `@huggingface/transformers` | MIT                  |

Measured on 4 CPU cores with no accelerator:

| `model`                  | Words wrong in meetings | Words wrong in read English | Time for 8 minutes | Peak memory |
| ------------------------ | ----------------------- | --------------------------- | ------------------ | ----------- |
| `parakeet-tdt-0.6b-v3`   | 12.7%                   | 5.3%                        | 38 s               | 1.5 GB      |
| `whisper-large-v3-turbo` | 15.4%                   | 3.8%                        | 399 s              | 5.0 GB      |

The meetings are 5 minutes of [AMI](https://groups.inf.ed.ac.uk/ami/corpus/), and the reading is 8 minutes of [LibriSpeech](https://www.openslr.org/12).

Choose by language:

- **English:** the default, `parakeet-tdt-0.6b-v3`.
- **Another European language:** the same model. It transcribes Bulgarian, Croatian, Czech, Danish, Dutch, English, Estonian, Finnish, French, German, Greek, Hungarian, Italian, Latvian, Lithuanian, Maltese, Polish, Portuguese, Romanian, Russian, Slovak, Slovenian, Spanish, Swedish and Ukrainian. It does not say which one it heard, so the result has a `language` only when you pass one.
- **Any other language, such as Japanese or Arabic:** name `whisper-large-v3-turbo`, which detects the language. Parakeet writes wrong text for these. It warns with `language_unsupported` when it was unsure of most words, but it can miss one.
- **The best accuracy, or speaker names:** a hosted service, which you add as [your own transcriber](#use-your-own-transcriber).

Whisper sometimes leaves out capitals and punctuation, and it does not run on Intel Macs.

**Whisper can leave out speech on some x64 processors.** Without the VNNI instructions, as on AMD's EPYC 7763, a common server chip, its arithmetic overflows. In our tests there it kept 4 of 9 repeats of one sentence, and got 2.5% of the words wrong in 7 minutes of read English instead of 2.0%. The transcript then has the warning `speech_may_be_missing`. Where you see it, use Parakeet for the languages it knows.

- `installSpeechModel({ model, modelsDir, onProgress, signal })` downloads what is missing from Hugging Face. Each file is pinned to a commit and a SHA-256 hash, and one that does not match is deleted.
- `loadTranscriber({ model, modelsDir, device, onDevice })` checks that the files are there and returns a transcriber. The model loads at its first use and stays in memory, so load one transcriber and use it for every file. With `device: "auto"`, the default, it tries CUDA on Linux and DirectML on Windows, and falls back to the CPU; `onDevice` says which one ran. On a Mac it uses the CPU, because Core ML was slower for both models on the Apple silicon virtual machines we timed. A Mac of your own may differ: try `device: "coreml"`.
- `speechModelInstalled({ model, modelsDir })` checks every hash. `speechModels` lists each model's files, size, licence and `revision`.

Long recordings are not cut at fixed times. Whisper hears 30 seconds at once, and a sentence that a window cuts off is heard again, whole, in the next one. Parakeet hears one stretch of speech at a time, found by the Silero voice detector.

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

## Read a file's header

`readHeader(bytes)` says what a file is from its first bytes. It is synchronous, needs no FFmpeg and decodes nothing:

```js
readHeader(await readFile("phoebe.wav")); // { mediaType: "audio/wav", durationS: 7.435 }
```

- **Images:** `width` and `height` for PNG, JPEG, GIF, WebP, BMP and TIFF.
- **Audio and video:** the type of WAV, MP3, AAC, FLAC, Ogg, AIFF, CAF, AMR, MP4, M4A, MOV, 3GP, WebM, Matroska, AVI, Windows Media, FLV and MPEG. A Matroska, WebM, MP4, MOV or 3GP file that holds only sound has the type of video, because its start names the container only. `durationS` for WAV, MP4, M4A, MOV and 3GP, when the header has it.
- **Anything else:** `undefined`.

The names are those of [`detectMediaType`](api.md#detection), which covers documents too. The first bytes of a large file are enough for its type; an MP4 can keep its length at its end, so pass the whole file for that. For the length of any type, and the codecs, use `probeMedia`.

## Tell audio from video

`mediaKind(name, head)` returns `"audio"`, `"video"` or `undefined` from the file's first `mediaHeadBytes` (4096) bytes, which win over its name. Without `head` it goes by the name and may return `"unsure"`: a `.ts` file can be a video or TypeScript.

## Use your own transcriber

To use a speech service or another model, write a `Transcriber`: an `id`, a `revision` that changes when its output may change, the `paid` and `leavesMachine` flags, and `transcribe`. Everything above then works with it. Give it `transcribeFile` too when the service takes files, and the original file is sent instead of decoded audio, with no need for FFmpeg.

```ts
const transcriber: Transcriber = {
  id: "my-service",
  revision: "1",
  paid: true,
  leavesMachine: true,
  retention: "provider-terms",
  transcribe: () => Promise.reject(new Error("my-service takes files")),
  async transcribeFile(source, { language, signal } = {}) {
    const { segments, seconds } = await send(source, language, signal);
    return { segments, audioS: seconds, warnings: [] };
  },
};
```

## How FFmpeg runs

FFmpeg runs as a separate program with fixed arguments, no shell and none of your environment variables. It may open only local files, and only audio and video containers, so a playlist cannot make it read another file. It is stopped when it passes `timeoutMs` (10 minutes by default) or `maxBytes`, or when `signal` aborts, and its temporary files are deleted.

To run it in a container or a sandbox, pass a function as `ffmpeg` instead of a path. It gets an `FfmpegJob`, decides which paths FFmpeg sees, and returns the exit code and standard error. `ffmpegRunner(path)` is the plain runner, to wrap or copy.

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

`transcribe` gives warnings rather than errors for three cases: `no_audio`, when a file has no sound and the transcript is empty; `speech_may_be_missing`, when Whisper ran on a [processor where it can leave out speech](#speech-models); and `language_unsupported`, when the model does not know the language you passed, or when Parakeet was unsure of most words and so probably does not know the language it heard.

## Public declarations

These TypeScript declarations cover `@clockgrove/groveconvert/media`. `Converter` and `Retention` come from the [package root](api.md#public-declarations), `Device` is `"auto" | "cpu" | "coreml"`, and `Provider` is `"cuda" | "coreml" | "dml" | "cpu"`.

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

export interface DecodeAudioOptions extends MediaOptions {
  sampleRate: number;
  maxS?: number;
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

export interface VideoFrameOptions extends MediaOptions {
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

export declare const mediaRevision = "1";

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

export interface Transcriber {
  readonly id: string;
  readonly revision: string;
  readonly paid: boolean;
  readonly leavesMachine: boolean;
  readonly retention?: Retention;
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
  component: "whisper" | "parakeet" | "silero";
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

export type SpeechModelId = "parakeet-tdt-0.6b-v3" | "whisper-large-v3-turbo";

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

export interface TranscriptionConverterOptions {
  transcriber: Transcriber;
  ffmpeg?: MediaOptions["ffmpeg"];
  language?: string;
  frames?: Omit<VideoFrameOptions, keyof MediaOptions> | false;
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
