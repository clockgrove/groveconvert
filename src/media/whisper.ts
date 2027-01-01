import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { ConvertError } from "../errors.ts";
import { loadPeer, peerProblem, transformersPeer } from "../peers.ts";
import { type Device, modelSession, type OnDevice, pickProvider } from "./device.ts";
import { languageCode } from "./language.ts";
import { speechLoader } from "./onnx.ts";
import {
  type AudioInput,
  SPEECH_RATE,
  speechPieces,
  type Transcriber,
  type TranscribeOptions,
  type TranscriptSegment,
  type TranscriptWarning,
} from "./transcript.ts";

/** Part of the transcriber's revision; raise it when the cutting or joining below changes. */
export const WHISPER_JOIN = "1";

/** What a model hears at once. */
const WINDOW = 30 * SPEECH_RATE;
/** Below this peak there is nothing to hear, and Whisper would make words up. */
const SILENT = 1e-3;

/** Transformers.js lacks Cantonese even when the model’s generation config lists it. */
const decoderAccepts = (code: string) => code !== "yue";

export interface LoadOptions {
  id: string;
  revision: string;
  modelsDir: string;
  device: Device;
  onDevice?: OnDevice;
}

/** What Whisper heard in one window. Times are in seconds from the window's start; `endS` is absent for speech the window cuts off. */
export interface Heard {
  startS: number;
  endS?: number;
  text: string;
}

/** The seam over Transformers.js. */
export interface WhisperEngine {
  transcribe(samples: Float32Array, language: string | undefined): Promise<Heard[]>;
  supportsLanguage?(code: string): Promise<boolean>;
  detectLanguage(samples: Float32Array, forTranscription?: boolean): Promise<string | undefined>;
  /** False once the model is loaded on a machine whose processor gets its arithmetic wrong. */
  exact?(): boolean;
}

const quiet = (samples: Float32Array): boolean => samples.every((s) => Math.abs(s) < SILENT);

export async function loadWhisper(options: LoadOptions): Promise<Transcriber> {
  if (process.platform === "darwin" && process.arch === "x64") {
    throw new ConvertError(
      "unavailable",
      "Whisper does not run on Intel Macs, for which ONNX Runtime has no build",
      { reason: "platform_unsupported" },
    );
  }
  return whisperTranscriber(options, transformersEngine(options));
}

/**
 * Both models hear 30 seconds at a time. A full window ends in the middle of speech, so what it heard last
 * is dropped and the next window starts there: every sentence is heard whole, at its place in the recording.
 */
export async function transcribeWindows<T extends Heard>(
  audio: AudioInput,
  {
    signal,
    onProgress,
    replay,
  }: {
    signal: AbortSignal | undefined;
    onProgress: TranscribeOptions["onProgress"];
    /** Index of the first timed word to hear again, when word times are available. */
    replay?: (words: T[], lengthS: number) => number | undefined;
  },
  hear: (window: Float32Array) => Promise<T[]>,
  kept?: (duration: number) => void,
) {
  const segments: TranscriptSegment[] = [];
  let audioS = 0;
  /** The audio not yet transcribed, and where it starts. */
  let held: Float32Array = new Float32Array(0);
  let runS = 0;
  let runAt = 0;

  /** Transcribes the held audio as far as whole windows go, or to its end. */
  const work = async (toEnd: boolean) => {
    while (held.length >= WINDOW || (toEnd && held.length > 0)) {
      signal?.throwIfAborted();
      const window = held.subarray(0, WINDOW);
      const more = held.length > WINDOW || !toEnd;
      const windowS = runS + runAt / SPEECH_RATE;
      const lengthS = window.length / SPEECH_RATE;
      let nextS = lengthS;
      if (!quiet(window)) {
        const heard = (await hear(window)).filter((h) => h.text !== "");
        const last = heard.at(-1);
        if (more && last) {
          const cut = last.endS === undefined || last.endS > lengthS - 0.5;
          // Whisper can only replay a whole phrase. Nano can also retry individual words.
          const retry = replay
            ? replay(heard, lengthS)
            : cut && heard.length > 1
              ? heard.length - 1
              : undefined;
          const restart = retry === undefined ? undefined : heard[retry]?.startS;
          if (retry !== undefined && restart !== undefined && restart >= 1) {
            nextS = restart;
            heard.splice(retry);
          } else if (!cut && (last.endS as number) > lengthS / 2) {
            // Speech may start again before the window ends, too close to its end to be heard.
            nextS = last.endS as number;
          }
        }
        for (const h of heard) {
          const startS = Math.min(Math.max(h.startS, 0), nextS);
          const endS = Math.min(Math.max(h.endS ?? nextS, startS), nextS);
          segments.push({ startS: windowS + startS, endS: windowS + endS, text: h.text });
          kept?.(endS - startS);
        }
      }
      const next = Math.min(window.length, Math.round(nextS * SPEECH_RATE));
      held = held.slice(next);
      runAt += next;
      onProgress?.({ audioS: audioS - held.length / SPEECH_RATE });
    }
  };

  for await (const piece of speechPieces(audio, signal)) {
    if (piece.starts !== undefined) {
      await work(true);
      runS = piece.starts;
      runAt = 0;
    }
    for (let at = 0; at < piece.samples.length; ) {
      // Wait for the next sample before treating an exactly full window as cut.
      if (held.length === WINDOW) await work(false);
      const part = piece.samples.subarray(at, at + WINDOW - held.length);
      const joined = new Float32Array(held.length + part.length);
      joined.set(held);
      joined.set(part, held.length);
      held = joined;
      audioS += part.length / SPEECH_RATE;
      at += part.length;
    }
  }
  await work(true);
  return { segments, audioS };
}

export function whisperTranscriber(
  { id, revision }: Pick<LoadOptions, "id" | "revision">,
  engine: WhisperEngine,
): Transcriber {
  return {
    id,
    revision,
    paid: false,
    leavesMachine: false,
    async transcribe(audio, { language: given, signal, onProgress } = {}) {
      const warnings: TranscriptWarning[] = [];
      const asked = languageCode(given);
      // Transformers.js uses the old Javanese code.
      let language = asked === "jv" ? "jw" : asked;
      let checked = false;
      const { segments, audioS } = await transcribeWindows(
        audio,
        { signal, onProgress },
        async (window) => {
          if (!checked) {
            checked = true;
            if (
              language &&
              (!decoderAccepts(language) || (await engine.supportsLanguage?.(language)) === false)
            ) {
              warnings.push({
                code: "language_unsupported",
                message: `${id} cannot transcribe with language "${asked}", so it detects the language instead.`,
              });
              language = undefined;
            }
          }
          language ??= await engine.detectLanguage(window, true);
          signal?.throwIfAborted();
          return engine.transcribe(window, language);
        },
      );
      if (segments.length > 0 && engine.exact?.() === false) {
        warnings.push({
          code: "speech_may_be_missing",
          message:
            "This processor lacks the VNNI instructions, without which Whisper can leave out speech, above all speech that repeats",
        });
      }
      const heardIn = languageCode(language);
      return {
        segments,
        ...(heardIn === undefined ? {} : { language: heardIn }),
        audioS,
        warnings,
      };
    },
    async detectLanguage(audio: AudioInput, { signal } = {}) {
      const lead = new Float32Array(WINDOW);
      let at = 0;
      for await (const { samples } of speechPieces(audio, signal)) {
        // Silence at the start says nothing of the language.
        if (at === 0 && quiet(samples)) continue;
        const part = samples.subarray(0, WINDOW - at);
        lead.set(part, at);
        at += part.length;
        if (at === WINDOW) break;
      }
      return at === 0 ? undefined : languageCode(await engine.detectLanguage(lead.subarray(0, at)));
    },
  };
}

const require = createRequire(import.meta.url);

const besideTransformers = () => createRequire(require.resolve(transformersPeer.name));

/** An ONNX model that multiplies 64 bytes by 64 signed bytes, each 127, and adds them up. */
const SUM =
  "CAcSADqUAQoYCgFhCgFiEgF5Ig1NYXRNdWxJbnRlZ2VyEgFnKksIQAgBEANCAWJKQH9/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39/f39aEwoBYRIOCgwIAhIICgIIAQoCCEBiEwoBeRIOCgwIBhIICgIIAQoCCAFCBAoAEA0=";

/**
 * Whether ONNX Runtime adds up products of bytes right here. On an x64 processor without the VNNI
 * instructions the sums overflow and are cut short, and the quantized decoder is made of such sums.
 * https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html
 */
async function addsUp(): Promise<boolean> {
  const { InferenceSession, Tensor } = besideTransformers()("onnxruntime-node");
  const session = await InferenceSession.create(Buffer.from(SUM, "base64"), {
    intraOpNumThreads: 1,
  });
  const a = new Tensor("uint8", new Uint8Array(64).fill(255), [1, 64]);
  const { y } = await session.run({ a });
  return y.data[0] === 255 * 127 * 64;
}

/** Throws when ONNX Runtime has no CUDA library here. It would fail too, but not before printing errors. */
function needCuda(): void {
  const runtime = besideTransformers().resolve("onnxruntime-node");
  const bin = join(dirname(runtime), "..", "bin");
  const found = readdirSync(bin, { recursive: true, encoding: "utf8" }).some(
    (file) => basename(file) === "libonnxruntime_providers_cuda.so",
  );
  if (!found) throw new Error("This install of ONNX Runtime has no CUDA");
}

/** The part of Transformers.js used here; its own types do not describe these results. */
interface Pipeline {
  (
    samples: Float32Array,
    options: Record<string, unknown>,
  ): Promise<{ chunks?: { timestamp: [number, number | null]; text: string }[] }>;
  processor(samples: Float32Array): Promise<{ input_features: unknown }>;
  model: {
    (
      inputs: Record<string, unknown>,
    ): Promise<{
      logits: { dims: number[]; data: ArrayLike<number> };
    }>;
    generation_config: {
      lang_to_id?: Record<string, number>;
      decoder_start_token_id: number;
    };
  };
}

function transformersEngine({ modelsDir, id, device, onDevice }: LoadOptions): WhisperEngine {
  const load = async () => {
    const library = await loadPeer(
      transformersPeer,
      speechLoader(async () => import("@huggingface/transformers")),
    );
    if (library) return library;
    throw new ConvertError(
      "unavailable",
      `Whisper cannot run: ${peerProblem(transformersPeer) ?? "its package did not load"}`,
      { reason: "package_missing", install: transformersPeer.install },
    );
  };
  let exact = true;
  const run = modelSession(
    "whisper",
    pickProvider(device),
    async (provider) => {
      const { env, pipeline } = await load();
      if (provider === "cuda") needCuda();
      // With an accelerator too, the quantized decoder leaves these sums to the processor.
      exact = await addsUp();
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.useBrowserCache = false;
      return (await pipeline("automatic-speech-recognition", join(modelsDir, id), {
        device: provider,
        local_files_only: true,
        dtype: { encoder_model: "fp32", decoder_model_merged: "q8" },
      })) as unknown as Pipeline;
    },
    { ...(onDevice ? { onDevice } : {}), confirms: true },
  );
  return {
    exact: () => exact,
    supportsLanguage: (code) =>
      run((pipe) => {
        const ids = pipe.model.generation_config.lang_to_id;
        return !ids || Object.hasOwn(ids, `<|${code}|>`);
      }),
    async transcribe(samples, language) {
      const out = await run((pipe) =>
        pipe(samples, {
          return_timestamps: true,
          task: "transcribe",
          ...(language === undefined ? {} : { language }),
        }),
      );
      return (out.chunks ?? []).map(({ timestamp: [startS, endS], text }) => ({
        startS,
        ...(endS === null ? {} : { endS }),
        text: text.trim(),
      }));
    },
    // Whisper's first token names the language, so one step of the decoder gives a score to each.
    detectLanguage: (samples, forTranscription) =>
      run(async (pipe) => {
        const { lang_to_id: ids, decoder_start_token_id: start } = pipe.model.generation_config;
        if (!ids) return undefined;
        const { Tensor } = await load();
        const { input_features } = await pipe.processor(samples);
        const { logits } = await pipe.model({
          input_features,
          decoder_input_ids: new Tensor("int64", BigInt64Array.of(BigInt(start)), [1, 1]),
        });
        let best: string | undefined;
        let top = Number.NEGATIVE_INFINITY;
        for (const [token, id] of Object.entries(ids)) {
          const code = token.replace(/^<\||\|>$/g, "");
          if (forTranscription && !decoderAccepts(code)) continue;
          const score = logits.data[id];
          if (score === undefined || score <= top) continue;
          top = score;
          best = code;
        }
        return best;
      }),
  };
}
