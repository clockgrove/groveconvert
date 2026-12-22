import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageTag } from "./language.ts";
import { type SpokenWord, serviceTranscriber, speakerNames, speechSegments } from "./service.ts";
import type { Transcriber, TranscriptWarning } from "./transcript.ts";

export interface DeepgramTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"deepgram"`. */
  id?: string;
  /** Default `"nova-3"`. */
  model?: string;
  /** Tells the voices apart, as `Speaker 1`, `Speaker 2`. Default true. */
  speakers?: boolean;
  /** Default `"provider-terms"`: Deepgram may keep requests for its Model Improvement Program. `"zero"` opts out. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** "File size: Maximum 2 GB". */
const MOST = 2_000_000_000;

/** The reply, as https://developers.deepgram.com/docs/pre-recorded-audio gives it. */
interface Reply {
  metadata?: { duration?: number | null } | null;
  results?: {
    channels?: {
      detected_language?: string | null;
      alternatives?: {
        transcript?: string | null;
        words?: {
          word: string;
          punctuated_word?: string | null;
          start: number;
          end: number;
          speaker?: number | null;
        }[];
      }[];
    }[];
  } | null;
}

/** What the service says went wrong, in the words of this package. */
function explain({ status, body }: ServiceReply): ServiceFault {
  const said = (body ?? {}) as Record<string, unknown>;
  const message = said.err_msg ?? said.message;
  const code = said.err_code ?? said.error_code ?? said.category;
  const serviceCode = typeof code === "string" ? code : undefined;
  return {
    // The key is good, but the project may not use this model.
    ...(status === 403 && serviceCode === "INSUFFICIENT_PERMISSIONS"
      ? { code: "convert_failed", reason: "request_refused" }
      : {}),
    ...(typeof message === "string" ? { message } : {}),
    ...(serviceCode === undefined ? {} : { details: { serviceCode } }),
  };
}

/** Transcribes with Deepgram, which takes audio and video files as they are. */
export function deepgramTranscriber(options: DeepgramTranscriberOptions): Transcriber {
  const { id = "deepgram", model = "nova-3", speakers = true } = options;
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
    auth: (key) => ({ authorization: `Token ${key}` }),
    explain,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  // Opting out may change the price, and the pricing page gives no rate for it.
  const { usdPerHour, source, read } =
    (retention === "provider-terms" ? priceFor("deepgram", model) : undefined) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const query = new URLSearchParams({ model, smart_format: "true" });
      if (speakers) query.set("diarize_model", "latest");
      const spoken = languageTag(language);
      if (spoken) query.set("language", spoken);
      else query.set("detect_language", "true");
      if (retention === "zero") query.set("mip_opt_out", "true");
      const reply = (await service.request(`https://api.deepgram.com/v1/listen?${query}`, {
        headers: { "content-type": file.type || "application/octet-stream" },
        body: file,
        ...(signal ? { signal } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })) as Reply;
      const channel = reply?.results?.channels?.[0];
      const alt = channel?.alternatives?.[0];
      if (!channel || !alt) {
        throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      }
      const voices = speakerNames();
      const warnings: TranscriptWarning[] = [];
      const said = alt.words ?? [];
      let endS = 0;
      const words: SpokenWord[] = [];
      for (const [i, w] of said.entries()) {
        endS = Math.max(endS, w.end);
        const speaker = voices.nameOf(w.speaker);
        words.push({
          text: `${i === 0 ? "" : " "}${w.punctuated_word ?? w.word}`,
          startS: w.start,
          endS: w.end,
          ...(speaker ? { speaker } : {}),
        });
      }
      const audioS = reply.metadata?.duration ?? endS;
      let segments = voices.settle(speechSegments(words));
      const text = (alt.transcript ?? "").trim();
      if (said.length === 0 && text) {
        segments = [{ startS: 0, endS: audioS, text }];
        warnings.push({
          code: "no_timestamps",
          message: `${id}: the reply has no times, so the text is one segment`,
        });
      }
      const heard = languageTag(channel.detected_language) ?? spoken;
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings };
    },
  });
}
