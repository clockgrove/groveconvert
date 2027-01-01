import { join } from "node:path";
import type { Tensor } from "@huggingface/transformers";
import { ConvertError } from "../errors.ts";
import { loadPeer, peerProblem, transformersPeer } from "../peers.ts";
import { modelSession } from "./device.ts";
import { languageCode } from "./language.ts";
import { speechLoader } from "./onnx.ts";
import { speechSegments } from "./service.ts";
import type { Transcriber, TranscriptSegment } from "./transcript.ts";
import { type LoadOptions, transcribeWindows } from "./whisper.ts";

export const COHERE_JOIN = "1";

interface Aligned {
  text: string;
  chunks: { text: string; timestamp: [number, number] }[];
}

// The alignment tokenizer can leave out spaces and punctuation. Slice the original
// transcript up to the next token, including punctuation after the current word.
export function sentences({ text, chunks }: Aligned): TranscriptSegment[] {
  let at = 0;
  const words = chunks.map(({ text: token, timestamp: [startS, endS] }) => {
    const word = token.trim();
    const start = Math.max(at, text.indexOf(word, at));
    at = Math.min(text.length, start + word.length);
    return { startS, endS, start };
  });
  return speechSegments(
    words.map(({ start, startS, endS }, i) => ({
      startS,
      endS,
      text: text.slice(i === 0 ? 0 : start, words[i + 1]?.start),
    })),
  );
}

// Greedy decoding selects the largest logit. Subtract it before exponentiating.
export function tokenLogProbability(scores: Float32Array) {
  let top = -Infinity;
  for (const score of scores) top = Math.max(score, top);
  let sum = 0;
  for (const score of scores) sum += Math.exp(score - top);
  return -Math.log(sum);
}

type Decode = (samples: Float32Array) => Promise<{ segments: TranscriptSegment[]; mean: number }>;

export function cohereTranscriber(
  {
    id,
    revision,
    languages,
  }: Pick<LoadOptions, "id" | "revision"> & { languages: readonly string[] },
  decode: Decode,
): Transcriber {
  return {
    id,
    revision,
    paid: false,
    leavesMachine: false,
    async transcribe(audio, { language, signal, onProgress } = {}) {
      const asked = languageCode(language) ?? language?.trim();
      let unsure = false;
      let uncertainS = 0;
      let speechS = 0;
      const result = await transcribeWindows(
        audio,
        { signal, onProgress, retrySingle: true },
        async (window) => {
          const { segments, mean } = await decode(window);
          // Even noisy English meetings scored at least -0.19 in the calibration clips.
          unsure = mean < -0.2;
          return segments;
        },
        (duration) => {
          speechS += duration;
          if (unsure) uncertainS += duration;
        },
      );
      const reason =
        asked && !languages.includes(asked)
          ? `${id} does not support "${asked}"`
          : uncertainS > speechS / 2
            ? `${id} was unsure of most speech and may not support its language`
            : undefined;
      return {
        ...result,
        ...(asked ? { language: asked } : {}),
        warnings: reason
          ? [
              {
                code: "language_unsupported",
                message: `${reason}. Try Parakeet for other European languages or Whisper for the rest.`,
              },
            ]
          : [],
      };
    },
  };
}

export function checkCoherePlatform({
  platform,
  arch,
}: Pick<NodeJS.Process, "platform" | "arch"> = process) {
  if (
    !(
      (platform === "darwin" && arch === "arm64") ||
      (["linux", "win32"].includes(platform) && ["x64", "arm64"].includes(arch))
    )
  ) {
    throw new ConvertError(
      "unavailable",
      "Cohere Transcribe 2.0 Nano has no ONNX Runtime build for this system. Use Parakeet (parakeet-tdt-0.6b-v3).",
      { reason: "platform_unsupported" },
    );
  }
}

export function loadCohere(options: LoadOptions & { languages: readonly string[] }): Transcriber {
  const { modelsDir, id, onDevice } = options;
  const run = modelSession(
    "cohere",
    "cpu",
    async () => {
      const library = await loadPeer(
        transformersPeer,
        speechLoader(async () => import("@huggingface/transformers")),
      );
      if (!library)
        throw new ConvertError(
          "unavailable",
          `Cohere Transcribe cannot run: ${peerProblem(transformersPeer) ?? "its package did not load"}`,
          { reason: "package_missing", install: transformersPeer.install },
        );
      const { env, pipeline, LogitsProcessor, LogitsProcessorList } = library;
      env.allowRemoteModels = false;
      env.allowLocalModels = true;
      env.useBrowserCache = false;
      const pipe = await pipeline("automatic-speech-recognition", join(modelsDir, id), {
        device: "cpu",
        dtype: "q4",
        local_files_only: true,
      });
      return async (samples: Float32Array) => {
        let sum = 0;
        let count = 0;
        class Confidence extends LogitsProcessor {
          override _call(_ids: bigint[][], logits: Tensor) {
            sum += tokenLogProbability(logits.data as Float32Array);
            count++;
            return logits;
          }
        }
        const processors = new LogitsProcessorList();
        processors.push(new Confidence());
        const output = await pipe(samples, {
          return_timestamps: "word",
          logits_processor: processors,
        });
        return { segments: sentences(output as Aligned), mean: count ? sum / count : 0 };
      };
    },
    { confirms: true, ...(onDevice ? { onDevice } : {}) },
  );
  return cohereTranscriber(options, (samples) => run((decode) => decode(samples)));
}
