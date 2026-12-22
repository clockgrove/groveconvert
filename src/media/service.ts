import { openAsBlob } from "node:fs";
import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import type { MediaSource } from "./ffmpeg.ts";
import {
  type HourlyPrice,
  SPEECH_RATE,
  speechPieces,
  type Transcriber,
  type TranscribeOptions,
  type Transcript,
  type TranscriptSegment,
} from "./transcript.ts";
import { pcm16, wavHeader } from "./wav.ts";

export interface ServiceTranscriberOptions {
  id: string;
  /** Change it whenever the output may change: the model, or a setting. */
  revision: string;
  /** Default true. */
  paid?: boolean;
  retention?: Retention;
  /** Largest file the service takes; a larger one is refused before it is sent. */
  maxFileBytes?: number;
  price?: HourlyPrice;
  /** Sends one recording. A file on disk is read as it is sent. */
  send(file: Blob, options: TranscribeOptions): Promise<Transcript>;
}

/** The most data that a WAV can say it holds. */
const WAV_MOST = 2 ** 32 - 1 - 36;

/** Decoded audio as one WAV: a gap between pieces becomes silence, and `startS` is where the WAV begins. */
async function wavOf(
  audio: Parameters<Transcriber["transcribe"]>[0],
  most: number,
  tooLarge: (bytes: number) => ConvertError,
  signal?: AbortSignal,
): Promise<{ file: Blob; startS: number; samples: number }> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let startS: number | undefined;
  let samples = 0;
  const grow = (count: number) => {
    samples += count;
    if (44 + samples * 2 > most || samples * 2 > WAV_MOST) throw tooLarge(44 + samples * 2);
  };
  for await (const { samples: piece, starts } of speechPieces(audio, signal)) {
    if (starts !== undefined) {
      startS ??= starts;
      const silent = Math.max(0, Math.round((starts - startS) * SPEECH_RATE) - samples);
      grow(silent);
      if (silent > 0) parts.push(new Uint8Array(silent * 2));
    }
    grow(piece.length);
    parts.push(pcm16(piece));
  }
  const file = new Blob([wavHeader(samples, SPEECH_RATE), ...parts], { type: "audio/wav" });
  return { file, startS: startS ?? 0, samples };
}

/**
 * A `Transcriber` for a service that takes whole recordings. You write `send`; files go to it as they are, and
 * decoded audio as a WAV, with its times put back on the recording's timeline.
 */
export function serviceTranscriber(options: ServiceTranscriberOptions): Transcriber {
  const { id, revision, paid = true, retention, price, maxFileBytes = Infinity, send } = options;
  const tooLarge = (bytes: number) =>
    new ConvertError(
      "input_refused",
      `${id} takes files up to ${maxFileBytes} bytes, and this one has ${bytes} or more`,
      { service: id, reason: "too_large", bytes, maxFileBytes },
    );
  return {
    id,
    revision,
    paid,
    leavesMachine: true,
    ...(retention ? { retention } : {}),
    ...(price ? { price } : {}),
    async transcribe(audio, how = {}) {
      const { file, startS, samples } = await wavOf(audio, maxFileBytes, tooLarge, how.signal);
      if (samples === 0) return { segments: [], audioS: 0, warnings: [] };
      const transcript = await send(file, how);
      if (startS === 0) return transcript;
      const segments = transcript.segments.map((s) => ({
        ...s,
        startS: s.startS + startS,
        endS: s.endS + startS,
      }));
      return { ...transcript, segments };
    },
    async transcribeFile(source: MediaSource, how = {}) {
      const file =
        "path" in source
          ? await openAsBlob(source.path)
          : new Blob([source.bytes as Uint8Array<ArrayBuffer>]);
      if (file.size > maxFileBytes) throw tooLarge(file.size);
      return send(file, how);
    },
  };
}

/** A word, a part of one, or the space between two, as it is written. */
export interface SpokenWord {
  text: string;
  startS: number;
  endS: number;
  speaker?: string;
}

/** A voice as a service names it: a label, a number, or nothing. */
export type Voice = string | number | null | undefined;

/** Names voices `Speaker 1`, `Speaker 2`, … in the order they are first heard. */
export function speakerNames(): {
  nameOf(who: Voice): string | undefined;
  /** With one voice, a name tells nothing apart: drops every name unless two voices were heard. */
  settle(segments: TranscriptSegment[]): TranscriptSegment[];
} {
  const names = new Map<string, string>();
  return {
    nameOf(who) {
      if (who === undefined || who === null || who === "") return undefined;
      const key = String(who);
      if (!names.has(key)) names.set(key, `Speaker ${names.size + 1}`);
      return names.get(key);
    },
    settle(segments) {
      if (names.size < 2) for (const segment of segments) delete segment.speaker;
      return segments;
    },
  };
}

/** A word as ElevenLabs Scribe gives it, directly or through a gateway; xAI's Grok gives the same shape with no `type`. */
export interface ScribeWord {
  text: string;
  type?: string | null;
  start?: number | null;
  end?: number | null;
  speaker_id?: Voice;
  speaker?: Voice;
}

/**
 * Words in ElevenLabs' shape as spoken words. Sounds (`audio_event`) are left out. An entry with
 * no type is a word, and every entry but `spacing` names its speaker. With `spaced`, a word with no
 * space before it gets one, for a service that gives no spacing entries. `endS` is where the last
 * word ends.
 */
export function scribeWords(
  entries: Iterable<ScribeWord>,
  nameOf: (who: Voice) => string | undefined,
  spaced = false,
): { words: SpokenWord[]; endS: number } {
  const words: SpokenWord[] = [];
  let endS = 0;
  for (const entry of entries) {
    if (entry.type === "audio_event") continue;
    const startS = entry.start ?? endS;
    const stop = Math.max(startS, entry.end ?? startS);
    endS = Math.max(endS, stop);
    const speaker =
      entry.type === "spacing" ? undefined : nameOf(entry.speaker_id ?? entry.speaker);
    const text = spaced && !/^\s/.test(entry.text) ? ` ${entry.text}` : entry.text;
    words.push({ text, startS, endS: stop, ...(speaker ? { speaker } : {}) });
  }
  return { words, endS };
}

/** A pause this long ends a segment, whether or not a sentence does. */
const PAUSE_S = 2;
const ends = /[.?!\u061f\u06d4\u0964\u2026\u3002\uff01\uff1f]["'\u201d\u2019)\]]*$/;
/** A full stop after one of these, or after an initial, does not end a sentence. */
const shortened = /(?:^|\s)(?:(?!I)\p{Lu}|Mr|Mrs|Ms|Dr|Prof|St|Sr|Jr|vs|e\.g|i\.e)\.$/u;

/** One segment for each sentence of each speaker, or for what is said up to a pause of 2 seconds. Texts are joined as they are, so give each word the space before it, or give the spaces too. */
export function speechSegments(words: Iterable<SpokenWord>): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let now: TranscriptSegment | undefined;
  const close = () => {
    if (now) segments.push({ ...now, text: now.text.trim() });
    now = undefined;
  };
  for (const { text, startS, endS, speaker } of words) {
    if (text.trim() === "") {
      if (now) now.text += text;
      continue;
    }
    if (now && (now.speaker !== speaker || startS - now.endS >= PAUSE_S)) close();
    if (now) {
      now.text += text;
      now.endS = Math.max(now.endS, endS);
    } else {
      now = { startS, endS: Math.max(startS, endS), text, ...(speaker ? { speaker } : {}) };
    }
    const said = now.text.slice(-24).trimEnd();
    if (ends.test(said) && !shortened.test(said)) close();
  }
  close();
  return segments;
}
