import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { identify } from "../header.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageTag } from "./language.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber, TranscriptSegment, TranscriptWarning } from "./transcript.ts";

export interface VercelAiGatewayTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"vercel-ai-gateway"`. */
  id?: string;
  /** The model, as the gateway names it, such as `"elevenlabs/scribe-v2"`. */
  model: string;
  /** Default `"provider-terms"`. `"zero"` routes the request only to providers that keep nothing; a model with none is refused. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** No limit is documented; the base64 of a larger file may not fit a JS string. */
const MOST = 400_000_000;

type Timed = { text: string; startSecond: number; endSecond: number };

/** The reply, as the gateway's transcription response schema gives it. */
interface Reply {
  text?: string;
  segments?: Timed[];
  words?: Timed[] | null;
  language?: string | null;
  durationInSeconds?: number | null;
  providerMetadata?: {
    elevenlabs?: {
      words?: {
        text: string;
        type?: "word" | "spacing" | "audio_event";
        start?: number;
        end?: number;
        speaker_id?: string | null;
      }[];
    };
    azure?: {
      phrases?: {
        text: string;
        offsetMilliseconds?: number;
        durationMilliseconds?: number;
        speaker?: number | null;
      }[];
    };
  };
}

/** What the service says went wrong, in the words of this package. */
function explain(model: string) {
  return ({ status, body }: ServiceReply): ServiceFault => {
    const { error, type } = (body ?? {}) as { error?: unknown; type?: unknown };
    const nested = (typeof error === "object" && error !== null ? error : {}) as {
      message?: unknown;
      type?: unknown;
    };
    const message =
      typeof error === "string" ? error : typeof nested.message === "string" ? nested.message : "";
    const kind = typeof type === "string" ? type : nested.type;
    if (kind === "no_zdr_providers_available") {
      return {
        code: "unavailable",
        reason: "no_zdr_host",
        message: `the gateway has no zero-data-retention provider for model ${model}; choose a model with one, or pass retention: "provider-terms" to accept the provider's terms`,
      };
    }
    return {
      // The account's plan cannot have zero data retention; the key is fine.
      ...(status === 403 && /zero data retention|zdr/i.test(message)
        ? { code: "convert_failed", reason: "request_refused" }
        : {}),
      ...(message ? { message } : {}),
    };
  };
}

/** Transcribes through the Vercel AI Gateway, which passes the recording on to the provider of the model. */
export function vercelAiGatewayTranscriber(
  options: VercelAiGatewayTranscriberOptions,
): Transcriber {
  const { id = "vercel-ai-gateway", model } = options;
  if (typeof model !== "string" || model.trim() === "") {
    throw new ConvertError("invalid_input", `${id} needs the id of the model to use`, {
      converter: id,
      option: "model",
    });
  }
  const retention = options.retention ?? "provider-terms";
  if (retention !== "zero" && retention !== "provider-terms") {
    throw new ConvertError("invalid_input", `${id} retention must be "zero" or "provider-terms"`, {
      converter: id,
      option: "retention",
    });
  }
  const service = hostedService({
    id,
    keyEnv: options.keyEnv,
    explain: explain(model),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { usdPerHour, source, read } = priceFor("vercel-ai-gateway", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { signal, timeoutMs, onProgress }) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mediaType =
        file.type || identify(bytes.subarray(0, 4096))?.mediaType || "application/octet-stream";
      const body = JSON.stringify({
        audio: Buffer.from(bytes).toString("base64"),
        mediaType,
        ...(retention === "zero"
          ? { providerOptions: { gateway: { zeroDataRetention: true } } }
          : {}),
      });
      const reply = (await service.request(
        "https://ai-gateway.vercel.sh/v4/ai/transcription-model",
        {
          headers: {
            "ai-gateway-protocol-version": "0.0.1",
            "ai-transcription-model-specification-version": "4",
            "ai-model-id": model,
            "content-type": "application/json",
          },
          body,
          ...(signal ? { signal } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        },
      )) as Reply;

      const names = new Map<string, string>();
      const nameOf = (who: string | number | null | undefined): string | undefined => {
        if (who === undefined || who === null || who === "") return undefined;
        const key = String(who);
        if (!names.has(key)) names.set(key, `Speaker ${names.size + 1}`);
        return names.get(key);
      };
      const spoken = reply?.providerMetadata?.elevenlabs?.words;
      const phrases = reply?.providerMetadata?.azure?.phrases;
      const warnings: TranscriptWarning[] = [];
      const known = reply?.durationInSeconds ?? undefined;
      let segments: TranscriptSegment[];
      let endS = 0;
      if (Array.isArray(spoken) && spoken.length > 0) {
        const words: SpokenWord[] = [];
        for (const word of spoken) {
          if (word.type === "audio_event") continue;
          const startS = word.start ?? endS;
          endS = Math.max(startS, word.end ?? startS);
          const speaker = word.type === "word" ? nameOf(word.speaker_id) : undefined;
          words.push({ text: word.text, startS, endS, ...(speaker ? { speaker } : {}) });
        }
        segments = speechSegments(words);
      } else if (
        Array.isArray(phrases) &&
        phrases.some((p) => typeof p.offsetMilliseconds === "number")
      ) {
        segments = [];
        for (const p of phrases) {
          if (typeof p.offsetMilliseconds !== "number") continue;
          const startS = p.offsetMilliseconds / 1000;
          const end = startS + (p.durationMilliseconds ?? 0) / 1000;
          endS = Math.max(endS, end);
          const speaker = nameOf(p.speaker);
          segments.push({
            startS,
            endS: end,
            text: p.text.trim(),
            ...(speaker ? { speaker } : {}),
          });
        }
      } else if (Array.isArray(reply?.segments) && reply.segments.length > 0) {
        segments = reply.segments.map((s) => {
          endS = Math.max(endS, s.endSecond);
          return { startS: s.startSecond, endS: s.endSecond, text: s.text.trim() };
        });
      } else if (Array.isArray(reply?.words) && reply.words.length > 0) {
        const words: SpokenWord[] = reply.words.map((w) => {
          endS = Math.max(endS, w.endSecond);
          return {
            text: /^\s/.test(w.text) ? w.text : ` ${w.text}`,
            startS: w.startSecond,
            endS: w.endSecond,
          };
        });
        segments = speechSegments(words);
      } else {
        if (typeof reply?.text !== "string") {
          throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
            service: id,
            reason: "unavailable",
          });
        }
        // Silence gives no text, and no segment.
        const text = reply.text.trim();
        endS = known ?? 0;
        segments = text ? [{ startS: 0, endS, text }] : [];
        if (text) {
          warnings.push({
            code: "no_timestamps",
            message: `${id}: the reply has no times, so the text is one segment`,
          });
        }
      }
      // With one voice, a name tells nothing apart.
      if (names.size < 2) for (const segment of segments) delete segment.speaker;
      const audioS = known ?? endS;
      const heard = languageTag(reply.language);
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings };
    },
  });
}
