import { join } from "node:path";
import type { Tensor } from "@huggingface/transformers";
import { ConvertError } from "../errors.ts";
import { loadPeer, peerProblem, transformersPeer } from "../peers.ts";
import { modelSession } from "./device.ts";
import { languageCode } from "./language.ts";
import { speechLoader } from "./onnx.ts";
import { endsSentence, speechSegments } from "./service.ts";
import type { Transcriber, TranscriptSegment } from "./transcript.ts";
import { type LoadOptions, transcribeWindows } from "./whisper.ts";

export const COHERE_JOIN = "1";

interface Aligned {
  text: string;
  chunks: { text: string; timestamp: [number, number] }[];
}

// The alignment tokenizer can leave out spaces and punctuation. Slice the original
// transcript up to the next token, including punctuation after the current word.
function alignedWords({ text, chunks }: Aligned): TranscriptSegment[] {
  let at = 0;
  const words = chunks.map(({ text: token, timestamp: [startS, endS] }) => {
    const word = token.trim();
    const start = Math.max(at, text.indexOf(word, at));
    at = Math.min(text.length, start + word.length);
    return { startS, endS, start };
  });
  const result: TranscriptSegment[] = [];
  for (const [i, { start, startS, endS }] of words.entries()) {
    const slice = text.slice(i === 0 ? 0 : start, words[i + 1]?.start);
    const previous = result.at(-1);
    // A decimal or domain may span tokens, with or without a timed dot.
    if (previous && /[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(text.slice(start - 2, start + 1))) {
      previous.text += slice;
      previous.endS = endS;
    } else {
      result.push({ startS, endS, text: slice });
    }
  }
  return result;
}

export function sentences(output: Aligned) {
  return speechSegments(alignedWords(output));
}

function replay(words: TranscriptSegment[], lengthS: number) {
  const last = speechSegments(words).at(-1);
  if (!last || (last.endS <= lengthS - 0.5 && endsSentence(last.text))) return;
  if (last.startS >= 1) return words.findIndex((word) => word.startS === last.startS);
  // A run-on sentence cannot fit. Keep its prefix, including any trailing space.
  const index = words.findLastIndex((word) => word.startS >= 1 && /[\p{L}\p{N}]/u.test(word.text));
  return index < 0 ? undefined : index;
}

// Greedy decoding selects the largest logit. Subtract it before exponentiating.
export function tokenLogProbability(scores: Float32Array) {
  let top = -Infinity;
  for (const score of scores) top = Math.max(score, top);
  let sum = 0;
  for (const score of scores) sum += Math.exp(score - top);
  return -Math.log(sum);
}

const ENOUGH_TOKENS = 10;

type Decode = (
  samples: Float32Array,
  language?: string,
) => Promise<{ segments: TranscriptSegment[]; mean: number; count: number }>;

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
      const hint = asked && languages.includes(asked) ? asked : undefined;
      let count = 0;
      let unsure = false;
      let uncertainS = 0;
      let speechS = 0;
      const result = await transcribeWindows(
        audio,
        { signal, onProgress, replay },
        async (window) => {
          const { segments, mean, count: steps } = await decode(window, hint);
          count += steps;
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
        asked && !hint
          ? `${id} does not support "${asked}"`
          : count >= ENOUGH_TOKENS && uncertainS > speechS / 2
            ? `${id} was unsure of most speech and may not support its language`
            : undefined;
      return {
        ...result,
        segments: speechSegments(result.segments),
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
      return async (samples: Float32Array, language?: string) => {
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
          ...(language ? { language } : {}),
          return_timestamps: "word",
          logits_processor: processors,
        });
        return { segments: alignedWords(output as Aligned), count, mean: count ? sum / count : 0 };
      };
    },
    { confirms: true, ...(onDevice ? { onDevice } : {}) },
  );
  return cohereTranscriber(options, (samples, language) =>
    run((decode) => decode(samples, language)),
  );
}
