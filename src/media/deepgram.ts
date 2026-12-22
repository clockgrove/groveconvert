import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageCode } from "./language.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber } from "./transcript.ts";

export interface DeepgramTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"deepgram"`. */
  id?: string;
  /** Default `"nova-3"`. */
  model?: string;
  /** Tells the voices apart, as `Speaker 1`, `Speaker 2`. Default true. */
  speakers?: boolean;
  /** Default `"provider-terms"`: Deepgram may keep the request to improve its models. `"zero"` opts out of that. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** "File size: Maximum 2 GB." https://developers.deepgram.com/docs/pre-recorded-audio.md */
const MOST = 2_000_000_000;

/** The reply, as https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded.md gives it. */
interface Reply {
  metadata?: { duration?: number | null };
  results?: {
    channels?: {
      detected_language?: string | null;
      alternatives?: {
        words?: {
          word: string;
          punctuated_word?: string;
          start: number;
          end: number;
          speaker?: number;
        }[];
      }[];
    }[];
  };
}

/** What the service says went wrong, in the words of this package. */
function explain({ body }: ServiceReply): ServiceFault {
  const { err_code, err_msg } = (body ?? {}) as { err_code?: unknown; err_msg?: unknown };
  return {
    ...(typeof err_msg === "string" ? { message: err_msg } : {}),
    ...(typeof err_code === "string" ? { details: { serviceCode: err_code } } : {}),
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
  const { usdPerHour, source, read } = priceFor("deepgram", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const asked = languageCode(language);
      const query = new URLSearchParams({ model, smart_format: "true" });
      if (speakers) query.set("diarize_model", "latest");
      if (asked) query.set("language", asked);
      else query.set("detect_language", "true");
      if (retention === "zero") query.set("mip_opt_out", "true");
      const reply = (await service.request(`https://api.deepgram.com/v1/listen?${query}`, {
        body: file,
        ...(signal ? { signal } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      })) as Reply;
      const channel = reply?.results?.channels?.[0];
      const heard = channel?.alternatives?.[0]?.words;
      if (!Array.isArray(heard)) {
        throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      }
      const names = new Map<number, string>();
      const words: SpokenWord[] = [];
      for (const word of heard) {
        const who = word.speaker;
        if (who !== undefined && !names.has(who)) names.set(who, `Speaker ${names.size + 1}`);
        const speaker = who === undefined ? undefined : names.get(who);
        words.push({
          text: `${words.length > 0 ? " " : ""}${word.punctuated_word ?? word.word}`,
          startS: word.start,
          endS: word.end,
          ...(speaker ? { speaker } : {}),
        });
      }
      const segments = speechSegments(words);
      // With one voice, a name tells nothing apart.
      if (names.size < 2) for (const segment of segments) delete segment.speaker;
      const spoken = languageCode(channel?.detected_language) ?? asked;
      const audioS = reply.metadata?.duration ?? words.at(-1)?.endS ?? 0;
      onProgress?.({ audioS });
      return { segments, ...(spoken ? { language: spoken } : {}), audioS, warnings: [] };
    },
  });
}
