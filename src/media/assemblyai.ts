import timers from "node:timers/promises";
import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageTag } from "./language.ts";
import { partsOf, serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber } from "./transcript.ts";

export interface AssemblyAiTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"assemblyai"`. */
  id?: string;
  /** Default `"assemblyai-stt-3-7"`. */
  model?: string;
  /** Tells the voices apart, as `Speaker 1`, `Speaker 2`. Default true. */
  speakers?: boolean;
  /** Only `"provider-terms"`, the default: AssemblyAI has no way to keep nothing for one request. */
  retention?: Retention;
  /** fetch used for the requests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "2";
/** "Local files sent to `/v2/upload` up to 2.2 GB." */
const MOST = 2_200_000_000;
/** The documentation's examples wait 3 seconds between checks. */
const POLL_MS = 3000;
const API = "https://api.assemblyai.com/v2";

/** The reply to a transcript request, as https://www.assemblyai.com/docs/openapi.yaml gives it. */
interface Transcript {
  status?: "queued" | "processing" | "completed" | "error";
  id?: string;
  text?: string | null;
  error?: string | null;
  language_code?: string | null;
  audio_duration?: number | null;
  words?: { text: string; start: number; end: number; speaker?: string | null }[] | null;
}

const NEGATIVE_BALANCE = /account balance is negative/i;
const OVER_LIMIT = /exceeds max_content_length|too large/i;

/** What the service says went wrong, in the words of this package. */
function explain({ status, body }: ServiceReply): ServiceFault {
  const { error } = (body ?? {}) as { error?: unknown };
  const message = typeof error === "string" ? error : undefined;
  return {
    ...(status === 400 && message && NEGATIVE_BALANCE.test(message)
      ? { code: "service_failed", reason: "over_quota" }
      : {}),
    ...(message ? { message } : {}),
  };
}

/**
 * AssemblyAI's code for a language: `en_us`, `en_au` and `en_uk` for those Englishes, else the
 * language subtag (`pt`, `yue`), the only form its `language_code` takes for any other language.
 */
function assemblyLanguage(said: string | undefined): string | undefined {
  const tag = languageTag(said);
  if (!tag) return undefined;
  const [code, ...rest] = tag.split("-");
  const region = rest.find((part) => /^[A-Z]{2}$/.test(part));
  const english = { US: "en_us", AU: "en_au", GB: "en_uk" } as Record<string, string>;
  return (code === "en" && region && english[region]) || code;
}

/** Transcribes with AssemblyAI: uploads the file, asks for the transcript and waits for it. */
export function assemblyAiTranscriber(options: AssemblyAiTranscriberOptions): Transcriber {
  const { id = "assemblyai", model = "assemblyai-stt-3-7", speakers = true } = options;
  const retention = options.retention ?? "provider-terms";
  if (retention !== "provider-terms") {
    throw new ConvertError(
      "invalid_input",
      `${id} retention must be "provider-terms": AssemblyAI has no per-request way to keep nothing`,
      { converter: id, option: "retention" },
    );
  }
  const service = hostedService({
    id,
    keyEnv: options.keyEnv,
    auth: (key) => ({ authorization: key }),
    explain,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { usdPerHour, source, read } =
    priceFor("assemblyai", speakers ? `${model}+speakers` : model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs = 600_000, onProgress }) {
      const end = Date.now() + timeoutMs;
      const timedOut = () =>
        new ConvertError("service_failed", `${id}: no reply in ${timeoutMs} ms`, {
          service: id,
          reason: "timeout",
        });
      const ask = async (url: string, request: Parameters<typeof service.request>[1] = {}) => {
        const left = end - Date.now();
        if (left <= 0) throw timedOut();
        try {
          return await service.request(url, {
            ...request,
            timeoutMs: left,
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          if (e instanceof ConvertError && e.details?.reason === "timeout") throw timedOut();
          throw e;
        }
      };
      const uploaded = (await ask(`${API}/upload`, {
        body: file,
        headers: { "content-type": "application/octet-stream" },
      })) as { upload_url?: string };
      const spoken = assemblyLanguage(language);
      const created = (await ask(`${API}/transcript`, {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          audio_url: uploaded?.upload_url,
          speech_models: [model],
          speaker_labels: speakers,
          ...(spoken ? { language_code: spoken } : { language_detection: true }),
        }),
      })) as Transcript;
      const unavailable = () =>
        new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      if (typeof created?.id !== "string") throw unavailable();
      let reply: Transcript;
      for (;;) {
        reply = (await ask(`${API}/transcript/${encodeURIComponent(created.id)}`)) as Transcript;
        if (reply?.status === "completed" || reply?.status === "error") break;
        try {
          await timers.setTimeout(Math.max(0, Math.min(POLL_MS, end - Date.now())), undefined, {
            ...(signal ? { signal } : {}),
          });
        } catch (e) {
          signal?.throwIfAborted();
          throw e;
        }
      }
      if (reply.status === "error") {
        const said = service.redact(reply.error ?? "the transcript failed");
        throw OVER_LIMIT.test(said)
          ? new ConvertError("input_refused", `${id}: ${said}`, {
              service: id,
              reason: "too_large",
            })
          : new ConvertError("convert_failed", `${id}: ${said}`, {
              service: id,
              reason: "request_refused",
            });
      }
      if (!Array.isArray(reply.words)) throw unavailable();
      const names = new Map<string, string>();
      const words: SpokenWord[] = [];
      const parts = partsOf(
        reply.text,
        reply.words.map((word) => word.text),
      );
      let endS = 0;
      for (const [i, word] of reply.words.entries()) {
        const startS = word.start / 1000;
        endS = Math.max(startS, word.end / 1000);
        const who = word.speaker;
        if (who && !names.has(who)) names.set(who, `Speaker ${names.size + 1}`);
        const speaker = who ? names.get(who) : undefined;
        words.push({ text: parts[i] ?? "", startS, endS, ...(speaker ? { speaker } : {}) });
      }
      const segments = speechSegments(words);
      // With one voice, a name tells nothing apart.
      if (names.size < 2) for (const segment of segments) delete segment.speaker;
      const heard = languageTag(reply.language_code);
      const audioS = reply.audio_duration ?? endS;
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings: [] };
    },
  });
}
