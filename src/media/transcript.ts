import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { audioChunks, probeMedia } from "./decode.ts";
import { checkSource, type MediaOptions, type MediaSource } from "./ffmpeg.ts";
import { Resampler } from "./resample.ts";
import type { AudioSamples } from "./wav.ts";

/** Plain text, never Markdown. Times are on the recording's timeline. */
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

export interface Transcript {
  segments: TranscriptSegment[];
  /** The language given or detected, such as "en". */
  language?: string;
  /** Seconds of audio transcribed. */
  audioS: number;
  warnings: TranscriptWarning[];
}

/** Whole audio, or pieces in order, at any sample rate: the transcriber resamples. Pieces that touch are joined; a gap stays a gap. */
export type AudioInput = AudioSamples | AsyncIterable<AudioSamples> | Iterable<AudioSamples>;

export interface TranscribeOptions {
  /** Skips detection. */
  language?: string;
  /** Checked at least between the pieces a model processes. */
  signal?: AbortSignal;
  /** For a service: time allowed for its reply in milliseconds. Default 600000 (10 minutes). */
  timeoutMs?: number;
  /** Called as work advances, with the seconds of audio done so far. */
  onProgress?: (progress: { audioS: number }) => void;
}

/** What a service charges for a recording. */
export interface HourlyPrice {
  usdPerHour: number;
  /** Vendor page the rate was read from. */
  source: string;
  /** Date the page was read, YYYY-MM-DD. */
  read: string;
}

export interface Transcriber {
  readonly id: string;
  /** Changes whenever the output may change: the model's files, or how audio is cut and joined. */
  readonly revision: string;
  readonly paid: boolean;
  readonly leavesMachine: boolean;
  readonly retention?: Retention;
  /** Lets `estimate` say what a recording costs. */
  readonly price?: HourlyPrice;
  /** Without `language`, detects it once from the lead when the model can. */
  transcribe(audio: AudioInput, options?: TranscribeOptions): Promise<Transcript>;
  detectLanguage?(
    audio: AudioInput,
    options?: { signal?: AbortSignal },
  ): Promise<string | undefined>;
  /** For a service that takes the original file, which is smaller than decoded audio. */
  transcribeFile?(source: MediaSource, options?: TranscribeOptions): Promise<Transcript>;
}

/** The rate the speech models work at. */
export const SPEECH_RATE = 16000;
const CHUNK_S = 30;

/** Decodes and transcribes a file, or hands it to `transcribeFile` when the transcriber has one. A file with no audio gives no segments and the warning `no_audio`. */
export async function transcribe(
  source: MediaSource,
  options: MediaOptions &
    TranscribeOptions & {
      transcriber: Transcriber;
      /** Most decoded bytes, at 32000 for each second of audio; more is refused with `input_refused`. Default 512 MiB, over 4 hours. */
      maxBytes?: number;
    },
): Promise<Transcript> {
  checkSource(source);
  const { transcriber, ffmpeg, timeoutMs, signal, language, onProgress, maxBytes } = options;
  const how: TranscribeOptions = {
    ...(language === undefined ? {} : { language }),
    ...(signal ? { signal } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(onProgress ? { onProgress } : {}),
  };
  signal?.throwIfAborted();
  const silent: Transcript = {
    segments: [],
    audioS: 0,
    warnings: [{ code: "no_audio", message: "The file has no audio to transcribe." }],
  };
  if (transcriber.transcribeFile) {
    try {
      return await transcriber.transcribeFile(source, how);
    } catch (e) {
      // A service may call a video without sound damaged; FFmpeg can tell the two apart.
      if (!(e instanceof ConvertError && e.details.reason === "request_refused" && ffmpeg)) throw e;
      const about = await probeMedia(source, {
        ffmpeg,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(signal ? { signal } : {}),
      }).catch(() => undefined);
      if (about?.video && !about.audio) return silent;
      throw e;
    }
  }
  try {
    const audio = audioChunks(source, {
      sampleRate: SPEECH_RATE,
      chunkS: CHUNK_S,
      ...(ffmpeg === undefined ? {} : { ffmpeg }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(maxBytes === undefined ? {} : { maxBytes }),
      ...(signal ? { signal } : {}),
    });
    return await transcriber.transcribe(audio, how);
  } catch (e) {
    if (!(e instanceof ConvertError && e.details.reason === "no_audio")) throw e;
    return silent;
  }
}

/** Audio at `SPEECH_RATE` that follows on from what came before it, unless `starts` says a new stretch begins. */
export interface SpeechPiece {
  samples: Float32Array;
  /** Set on the first piece, and after a gap: where this stretch starts in the recording. */
  starts?: number;
}

/** Pieces this close touch: a caller's times may be rounded to the millisecond. */
const TOUCH_S = 0.01;

/** Any `AudioInput` as one stream at `SPEECH_RATE`, with the gaps marked. */
export async function* speechPieces(
  audio: AudioInput,
  signal?: AbortSignal,
): AsyncGenerator<SpeechPiece> {
  const pieces = "samples" in audio ? [audio] : audio;
  let run: { startS: number; samples: number; rate: number; resampler: Resampler } | undefined;
  let starts: number | undefined;
  const piece = (samples: Float32Array): SpeechPiece => {
    const p = starts === undefined ? { samples } : { samples, starts };
    starts = undefined;
    return p;
  };
  for await (const { samples, sampleRate, startS } of pieces) {
    signal?.throwIfAborted();
    if (
      !(samples instanceof Float32Array) ||
      !(Number.isSafeInteger(sampleRate) && sampleRate > 0)
    ) {
      throw new ConvertError(
        "invalid_input",
        "audio must be { samples: Float32Array, sampleRate } or pieces of it",
        { option: "audio" },
      );
    }
    const end = run ? run.startS + run.samples / run.rate : 0;
    const at = startS ?? end;
    if (!Number.isFinite(at) || at < end - TOUCH_S || at < 0) {
      throw new ConvertError(
        "invalid_input",
        `Audio pieces must be in order: one starts at ${at} s, before ${end} s`,
        { option: "audio" },
      );
    }
    if (!run || run.rate !== sampleRate || at > end + TOUCH_S) {
      if (run) yield piece(run.resampler.flush());
      run = {
        startS: at,
        samples: 0,
        rate: sampleRate,
        resampler: new Resampler(sampleRate, SPEECH_RATE),
      };
      starts = at;
    }
    run.samples += samples.length;
    const out = run.resampler.push(samples);
    if (out.length > 0 || starts !== undefined) yield piece(out);
  }
  if (run) yield piece(run.resampler.flush());
}
