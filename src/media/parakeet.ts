import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { ConvertError } from "../errors.ts";
import { loadPeer, peerProblem, sherpaPeer } from "../peers.ts";
import { type Device, modelSession, type Provider, pickProvider } from "./device.ts";
import { languageCode } from "./language.ts";
import { speechLoader } from "./onnx.ts";
import {
  SPEECH_RATE,
  speechPieces,
  type Transcriber,
  type TranscriptSegment,
  type TranscriptWarning,
} from "./transcript.ts";
import type { LoadOptions } from "./whisper.ts";

/** Part of the transcriber's revision; raise it when the cutting or joining below changes. */
export const PARAKEET_JOIN = "1";

const VAD_WINDOW = 512;
/** Longer speech is cut at its shortest pause. */
const MAX_SPEECH_S = 20;
/**
 * Below this mean log probability, the speech is most likely in a language that the model does not know. Over
 * a recording, noisy meetings and calls in English measured -0.08 at worst, and Korean, Turkish, Vietnamese,
 * Japanese, Chinese, Arabic and Hindi -0.49 at best.
 */
const UNSURE = -0.3;
/** Fewer tokens than this say too little to judge by. */
const ENOUGH_TOKENS = 10;

export interface Decoded {
  tokens: string[];
  timestamps: number[];
  durations?: number[];
  /** The log probability of each token: how sure the model was. */
  ys_log_probs?: number[];
}

export interface SpeechSpan {
  /** Index of its first sample in the stretch of audio. */
  start: number;
  samples: Float32Array;
}

/** Finds the speech in one stretch of audio, given in pieces. */
export interface SpeechFinder {
  push(samples: Float32Array): SpeechSpan[];
  end(): SpeechSpan[];
}

/** The seam over sherpa-onnx. */
export interface SherpaEngine {
  finder(): Promise<SpeechFinder>;
  decode(samples: Float32Array): Promise<Decoded>;
}

/** One segment for each sentence of a span: it ends after a token ending in `.`, `?` or `!`, or with the span. */
export function sentences(r: Decoded, span: { startS: number; endS: number }): TranscriptSegment[] {
  const clamp = (s: number) => Math.min(Math.max(s, span.startS), span.endS);
  const segments: TranscriptSegment[] = [];
  let first = 0;
  for (let i = 0; i < r.tokens.length; i++) {
    const last = i === r.tokens.length - 1;
    if (!last && !/[.?!]$/.test((r.tokens[i] as string).trim())) continue;
    const text = r.tokens
      .slice(first, i + 1)
      .join("")
      .trim();
    const startS = clamp(span.startS + (r.timestamps[first] ?? 0));
    const duration = r.durations?.[i];
    const next = r.timestamps[i + 1];
    const endS = clamp(
      duration !== undefined
        ? span.startS + (r.timestamps[i] ?? 0) + duration
        : next !== undefined
          ? span.startS + next
          : span.endS,
    );
    if (text !== "") segments.push({ startS, endS: Math.max(startS, endS), text });
    first = i + 1;
  }
  return segments;
}

/** `languages`: the codes that the model transcribes. */
export type ParakeetOptions = LoadOptions & { languages: readonly string[] };

export async function loadParakeet(options: ParakeetOptions): Promise<Transcriber> {
  return parakeetTranscriber(options, sherpaEngine(options));
}

/** Parakeet: Silero finds the speech, and each stretch of it is decoded whole. */
export function parakeetTranscriber(
  { id, revision, languages }: Pick<ParakeetOptions, "id" | "revision" | "languages">,
  engine: SherpaEngine,
): Transcriber {
  return {
    id,
    revision,
    paid: false,
    leavesMachine: false,
    async transcribe(audio, { language, signal, onProgress } = {}) {
      const segments: TranscriptSegment[] = [];
      const warnings: TranscriptWarning[] = [];
      const asked = languageCode(language) ?? language?.trim();
      if (asked && !languages.includes(asked)) {
        warnings.push({
          code: "language_unsupported",
          message: `${id} transcribes only ${languages.join(", ")}, so speech in "${asked}" is not read right.`,
        });
      }
      let run: { startS: number; finder: SpeechFinder; samples: number } | undefined;
      let audioS = 0;
      let tokens = 0;
      let sureness = 0;
      const decode = async (spans: SpeechSpan[]) => {
        if (!run) return;
        const lengthS = run.samples / SPEECH_RATE;
        for (const { start, samples } of spans) {
          signal?.throwIfAborted();
          const startS = run.startS + Math.min(start / SPEECH_RATE, lengthS);
          const endS = run.startS + Math.min((start + samples.length) / SPEECH_RATE, lengthS);
          const decoded = await engine.decode(samples);
          for (const p of decoded.ys_log_probs ?? []) {
            sureness += p;
            tokens++;
          }
          segments.push(...sentences(decoded, { startS, endS }));
        }
      };
      for await (const { samples, starts } of speechPieces(audio, signal)) {
        if (starts !== undefined) {
          if (run) await decode(run.finder.end());
          run = { startS: starts, finder: await engine.finder(), samples: 0 };
        }
        if (!run) continue;
        run.samples += samples.length;
        await decode(run.finder.push(samples));
        audioS += samples.length / SPEECH_RATE;
        onProgress?.({ audioS });
      }
      if (run) await decode(run.finder.end());
      onProgress?.({ audioS });
      if (warnings.length === 0 && tokens >= ENOUGH_TOKENS && sureness / tokens < UNSURE) {
        warnings.push({
          code: "language_unsupported",
          message: `${id} was unsure of most words, so the speech is probably not in a language it transcribes (${languages.join(", ")}) and the text is probably wrong.`,
        });
      }
      // The model does not say which language it heard.
      const spoken =
        languages.length === 1 ? languages[0] : warnings.length === 0 ? asked : undefined;
      return { segments, ...(spoken ? { language: spoken } : {}), audioS, warnings };
    },
  };
}

interface Vad {
  acceptWaveform(samples: Float32Array): void;
  flush(): void;
  isEmpty(): boolean;
  front(enableExternalBuffer: boolean): SpeechSpan;
  pop(): void;
}
interface Recognizer {
  createStream(): { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void };
  decodeAsync(stream: unknown): Promise<Decoded>;
}
interface Sherpa {
  Vad: new (config: unknown, bufferSizeInSeconds: number) => Vad;
  OfflineRecognizer: { createAsync(config: unknown): Promise<Recognizer> };
}

const require = createRequire(import.meta.url);

/**
 * What an accelerator needs beside sherpa-onnx's own library. A build without it takes the provider's name and
 * runs on the CPU, so the report of what ran would be wrong; the builds on npm have neither.
 */
const accelerators: Partial<Record<Provider, { folder: string; file: string; name: string }>> = {
  cuda: {
    folder: "sherpa-onnx-linux-x64",
    file: "libonnxruntime_providers_cuda.so",
    name: "cuda",
  },
  dml: { folder: "sherpa-onnx-win-x64", file: "DirectML.dll", name: "directml" },
};

/** The name sherpa-onnx has for a provider; throws for one that this build of it lacks. */
function sherpaProvider(provider: Provider): string {
  const needs = accelerators[provider];
  if (!needs) return provider;
  const native = createRequire(require.resolve(sherpaPeer.name)).resolve(needs.folder);
  if (!existsSync(join(dirname(native), needs.file))) {
    throw new Error(`This build of sherpa-onnx has no ${needs.file}`);
  }
  return needs.name;
}

async function loadSherpa(): Promise<Sherpa> {
  const library = await loadPeer(
    sherpaPeer,
    speechLoader(async () => require(sherpaPeer.name) as Sherpa),
  );
  if (library) return library;
  throw new ConvertError(
    "unavailable",
    `Parakeet cannot run: ${peerProblem(sherpaPeer) ?? "its package did not load"}`,
    { reason: "package_missing", install: sherpaPeer.install },
  );
}

function sherpaEngine(options: {
  modelsDir: string;
  id: string;
  device: Device;
  onDevice?: LoadOptions["onDevice"];
}): SherpaEngine {
  const { modelsDir, id, device, onDevice } = options;
  const settings = { ...(onDevice ? { onDevice } : {}), confirms: false };
  const file = (name: string) => join(modelsDir, id, name);
  const recognize = modelSession(
    "parakeet",
    pickProvider(device),
    async (provider) => {
      const { OfflineRecognizer } = await loadSherpa();
      return OfflineRecognizer.createAsync({
        featConfig: { sampleRate: SPEECH_RATE, featureDim: 128 },
        modelConfig: {
          provider: sherpaProvider(provider),
          transducer: {
            encoder: file("encoder.int8.onnx"),
            decoder: file("decoder.int8.onnx"),
            joiner: file("joiner.int8.onnx"),
          },
          tokens: file("tokens.txt"),
          modelType: "nemo_transducer",
          numThreads: Math.min(4, availableParallelism()),
          debug: 0,
        },
        decodingMethod: "greedy_search",
      });
    },
    settings,
  );
  const detect = modelSession(
    "silero",
    pickProvider(device),
    async (provider) => ({ ...(await loadSherpa()), provider: sherpaProvider(provider) }),
    settings,
  );
  return {
    finder: () =>
      detect(({ Vad, provider }) => {
        const vad = new Vad(
          {
            provider,
            sileroVad: {
              model: join(modelsDir, "silero-vad", "silero_vad.onnx"),
              threshold: 0.5,
              minSilenceDuration: 0.5,
              minSpeechDuration: 0.25,
              windowSize: VAD_WINDOW,
              maxSpeechDuration: MAX_SPEECH_S,
            },
            sampleRate: SPEECH_RATE,
            numThreads: 1,
            debug: 0,
          },
          MAX_SPEECH_S * 3,
        );
        let rest = new Float32Array(0);
        const found = () => {
          const spans: SpeechSpan[] = [];
          for (; !vad.isEmpty(); vad.pop()) {
            const { start, samples } = vad.front(false);
            spans.push({ start, samples });
          }
          return spans;
        };
        return {
          push(samples) {
            const all = new Float32Array(rest.length + samples.length);
            all.set(rest);
            all.set(samples, rest.length);
            const spans: SpeechSpan[] = [];
            let at = 0;
            for (; at + VAD_WINDOW <= all.length; at += VAD_WINDOW) {
              vad.acceptWaveform(all.subarray(at, at + VAD_WINDOW));
              spans.push(...found());
            }
            rest = all.slice(at);
            return spans;
          },
          end() {
            if (rest.length > 0) vad.acceptWaveform(rest);
            vad.flush();
            return found();
          },
        };
      }),
    decode: (samples) =>
      recognize((model) => {
        const stream = model.createStream();
        stream.acceptWaveform({ samples, sampleRate: SPEECH_RATE });
        return model.decodeAsync(stream);
      }),
  };
}
