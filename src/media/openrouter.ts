import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageCode, languageTag } from "./language.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber, TranscriptSegment, TranscriptWarning } from "./transcript.ts";

export interface OpenRouterTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"openrouter"`. */
  id?: string;
  /** The model, as OpenRouter names it, such as `"openai/whisper-1"`. */
  model: string;
  /** Asks for the voices told apart, as `Speaker 1`, `Speaker 2`. Only some models can; the others refuse the request. Default false. */
  speakers?: boolean;
  /** Default `"provider-terms"`. `"zero"` routes the request only to endpoints that keep nothing. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** "Multipart uploads are limited to 25 MB" (https://openrouter.ai/docs/guides/overview/multimodal/stt.md); the byte count is not stated. */
const MOST = 25_000_000;

type Who = string | number | null;

/** The reply, as https://openrouter.ai/docs/guides/overview/multimodal/stt.md gives it. */
interface Reply {
  text?: string;
  language?: string | null;
  duration?: number | null;
  segments?: {
    start: number;
    end: number;
    text: string;
    speaker?: Who;
    speaker_label?: Who;
  }[];
  words?: {
    word: string;
    start: number;
    end: number;
    speaker?: Who;
    speaker_label?: Who;
    type?: string;
  }[];
  usage?: { seconds?: number | null };
}

/** What the service says went wrong, in the words of this package. */
function explain({ status, body }: ServiceReply): ServiceFault {
  const { error } = (body ?? {}) as { error?: { code?: unknown; message?: unknown } };
  const serviceCode = typeof error?.code === "number" ? error.code : undefined;
  return {
    // A guardrail or a moderation flag, not a bad key.
    ...(status === 403 ? { code: "convert_failed", reason: "request_refused" } : {}),
    ...(typeof error?.message === "string" ? { message: error.message } : {}),
    ...(serviceCode === undefined ? {} : { details: { serviceCode } }),
  };
}

/** Transcribes through OpenRouter, which passes the recording on to the provider of the model. */
export function openRouterTranscriber(options: OpenRouterTranscriberOptions): Transcriber {
  const { id = "openrouter", model, speakers = false } = options;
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
    explain,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { usdPerHour, source, read } = priceFor("openrouter", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const form = new FormData();
      form.set("model", model);
      form.set("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "segment");
      form.append("timestamp_granularities[]", "word");
      if (speakers) form.set("diarize", "true");
      if (retention === "zero") form.set("provider", JSON.stringify({ zdr: true }));
      const spoken = languageCode(language);
      if (spoken) form.set("language", spoken);
      form.set("file", file, "recording");
      const reply = (await service.request("https://openrouter.ai/api/v1/audio/transcriptions", {
        body: form,
        ...(signal ? { signal } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })) as Reply;
      const hasWords = Array.isArray(reply?.words) && reply.words.length > 0;
      const hasSegments = Array.isArray(reply?.segments) && reply.segments.length > 0;
      if (!hasWords && !hasSegments && typeof reply?.text !== "string") {
        throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      }

      const names = new Map<string, string>();
      const nameOf = (who: Who | undefined): string | undefined => {
        if (who === undefined || who === null || who === "") return undefined;
        const key = String(who);
        if (!names.has(key)) names.set(key, `Speaker ${names.size + 1}`);
        return names.get(key);
      };
      const warnings: TranscriptWarning[] = [];
      let segments: TranscriptSegment[];
      const known = reply.duration ?? reply.usage?.seconds;
      let endS = 0;
      if (hasWords) {
        const words: SpokenWord[] = [];
        for (const w of reply.words ?? []) {
          if (w.type === "audio_event") continue;
          endS = Math.max(endS, w.end);
          const speaker = nameOf(w.speaker ?? w.speaker_label);
          words.push({
            text: /^\s/.test(w.word) ? w.word : ` ${w.word}`,
            startS: w.start,
            endS: w.end,
            ...(speaker ? { speaker } : {}),
          });
        }
        segments = speechSegments(words);
      } else if (hasSegments) {
        segments = [];
        for (const s of reply.segments ?? []) {
          endS = Math.max(endS, s.end);
          const speaker = nameOf(s.speaker ?? s.speaker_label);
          segments.push({
            startS: s.start,
            endS: s.end,
            text: s.text.trim(),
            ...(speaker ? { speaker } : {}),
          });
        }
      } else {
        const text = (reply.text ?? "").trim();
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
