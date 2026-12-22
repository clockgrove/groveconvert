import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber } from "./transcript.ts";

export interface ElevenLabsTranscriberOptions {
  /** Name of the environment variable holding the key. The key needs the Speech to Text permission. */
  keyEnv: string;
  /** Default `"elevenlabs"`. */
  id?: string;
  /** Default `"scribe_v3"`. */
  model?: string;
  /** Tells the voices apart, as `Speaker 1`, `Speaker 2`. Default true. */
  speakers?: boolean;
  /** Default `"provider-terms"`. `"zero"` keeps nothing, and works only for an enterprise account. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** "The file size must be less than 5.0GB." */
const MOST = 5e9 - 1;

/** The reply, as https://elevenlabs.io/docs/api-reference/speech-to-text/convert gives it. */
interface Reply {
  language_code?: string | null;
  audio_duration_secs?: number | null;
  words?: {
    text: string;
    type: "word" | "spacing" | "audio_event";
    start?: number | null;
    end?: number | null;
    speaker_id?: string | null;
  }[];
}

/** What the service says went wrong, in the words of this package. */
function explain({ status, body }: ServiceReply, zero: boolean): ServiceFault {
  const { detail } = (body ?? {}) as { detail?: { status?: unknown; message?: unknown } };
  const serviceCode = typeof detail?.status === "string" ? detail.status : undefined;
  return {
    // It answers 401 for an account that has used up its credits, too.
    ...(status === 401 && serviceCode === "quota_exceeded"
      ? { code: "service_failed", reason: "over_quota" }
      : {}),
    // The key is good, but the account may not ask for this.
    ...(status === 403 && zero && serviceCode === "not_allowed"
      ? { code: "unavailable", reason: "no_zero_retention" }
      : {}),
    ...(typeof detail?.message === "string" ? { message: detail.message } : {}),
    ...(serviceCode === undefined ? {} : { details: { serviceCode } }),
  };
}

/** A two-letter code where there is one: the service gives `eng` for English. */
function languageOf(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  try {
    return new Intl.Locale(code).language;
  } catch {
    return undefined;
  }
}

/** Transcribes with ElevenLabs Scribe, which takes audio and video files as they are. */
export function elevenLabsTranscriber(options: ElevenLabsTranscriberOptions): Transcriber {
  const { id = "elevenlabs", model = "scribe_v3", speakers = true } = options;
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
    auth: (key) => ({ "xi-api-key": key }),
    explain: (reply) => explain(reply, retention === "zero"),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { usdPerHour, source, read } = priceFor("elevenlabs", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const form = new FormData();
      form.set("model_id", model);
      form.set("diarize", String(speakers));
      form.set("tag_audio_events", "false");
      const spoken = languageOf(language);
      if (spoken) form.set("language_code", spoken);
      form.set("file", file, "recording");
      const url = "https://api.elevenlabs.io/v1/speech-to-text";
      const reply = (await service.request(
        retention === "zero" ? `${url}?enable_logging=false` : url,
        {
          body: form,
          ...(signal ? { signal } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        },
      )) as Reply;
      if (!Array.isArray(reply?.words)) {
        throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      }
      const names = new Map<string, string>();
      const words: SpokenWord[] = [];
      let endS = 0;
      for (const word of reply.words) {
        if (word.type === "audio_event") continue;
        const startS = word.start ?? endS;
        endS = Math.max(startS, word.end ?? startS);
        const who = word.type === "word" ? word.speaker_id : undefined;
        if (who && !names.has(who)) names.set(who, `Speaker ${names.size + 1}`);
        const speaker = who ? names.get(who) : undefined;
        words.push({ text: word.text, startS, endS, ...(speaker ? { speaker } : {}) });
      }
      const segments = speechSegments(words);
      // With one voice, a name tells nothing apart.
      if (names.size < 2) for (const segment of segments) delete segment.speaker;
      const heard = languageOf(reply.language_code);
      const audioS = reply.audio_duration_secs ?? endS;
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings: [] };
    },
  });
}
