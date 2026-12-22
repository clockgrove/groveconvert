import { identify } from "../header.ts";
import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { priceFor } from "../prices.ts";
import { hostedService, redact, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageCode, languageTag } from "./language.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber, TranscriptSegment, TranscriptWarning } from "./transcript.ts";

export interface CloudflareAiGatewayTranscriberOptions {
  /** Name of the environment variable holding the Cloudflare API token. */
  keyEnv: string;
  /** The Cloudflare account's id, letters and digits; it goes in the address. */
  accountId: string;
  /** The AI Gateway to send through, sent as `cf-aig-gateway-id`. Default `"default"`. */
  gateway?: string;
  /** Default `"cloudflare-ai-gateway"`. */
  id?: string;
  /** The model, as Cloudflare names it: `"elevenlabs/scribe-v3"`, `"xai/grok-stt"` or `"@cf/openai/whisper-large-v3-turbo"`. No default. */
  model: string;
  /** Asks for the voices told apart, as `Speaker 1`, `Speaker 2`. The Whisper model cannot. Default false. */
  speakers?: boolean;
  /** Default `"provider-terms"`. `"zero"` is accepted only for a model Cloudflare hosts itself. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** "Up to 25 MB" for the data URI, read as 25,000,000 bytes, prefix included, at 4 characters per 3 bytes. */
const DATA_URI_FILE_BYTES = Math.floor((25_000_000 - 100) / 4) * 3;

interface Known {
  /** The largest file; base64 of more may not fit a JS string for Whisper, which states no limit. */
  maxFileBytes: number;
  zeroRetention: boolean;
  speakers: boolean;
  /** Where the audio goes in the input, and how the language is named. */
  kind: "scribe" | "grok" | "whisper";
}

/** Read from each model's JSON schema on 2026-12-22. Only models whose reply gives times are here. */
const MODELS: Record<string, Known> = {
  "elevenlabs/scribe-v3": {
    maxFileBytes: DATA_URI_FILE_BYTES,
    zeroRetention: false,
    speakers: true,
    kind: "scribe",
  },
  "xai/grok-stt": {
    maxFileBytes: DATA_URI_FILE_BYTES,
    zeroRetention: false,
    speakers: true,
    kind: "grok",
  },
  "@cf/openai/whisper-large-v3-turbo": {
    maxFileBytes: 400_000_000,
    zeroRetention: true,
    speakers: false,
    kind: "whisper",
  },
};
/** Models whose schema is known to give no times. */
const TIMELESS = new Set(["openai/gpt-4o-transcribe"]);

type Who = string | number | null | undefined;

interface Reply {
  text?: string;
  language?: string | null;
  language_code?: string | null;
  duration?: number | null;
  audio_duration_secs?: number | null;
  transcription_info?: { language?: string | null; duration?: number | null };
  words?: {
    text: string;
    type?: string;
    start?: number | null;
    end?: number | null;
    speaker?: Who;
    speaker_id?: Who;
  }[];
  segments?: { start: number; end: number; text: string }[];
}

/** What the service says went wrong, in the words of this package. */
function explain({ body }: ServiceReply): ServiceFault {
  const { errors } = (body ?? {}) as { errors?: { code?: unknown; message?: unknown }[] };
  const first = Array.isArray(errors) ? errors[0] : undefined;
  return {
    ...(typeof first?.message === "string" ? { message: first.message } : {}),
    ...(typeof first?.code === "number" ? { details: { serviceCode: first.code } } : {}),
  };
}

function list(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Transcribes through the Cloudflare AI Gateway REST API, which runs the model Cloudflare names. */
export function cloudflareAiGatewayTranscriber(
  options: CloudflareAiGatewayTranscriberOptions,
): Transcriber {
  const { id = "cloudflare-ai-gateway", model, accountId, speakers = false } = options;
  const gateway = options.gateway ?? "default";
  const bad = (option: string, message: string) =>
    new ConvertError("invalid_input", `${id} ${message}`, { converter: id, option });
  if (typeof model !== "string" || model.trim() === "") {
    throw bad("model", "needs the id of the model to use");
  }
  if (typeof accountId !== "string" || !/^[A-Za-z0-9]+$/.test(accountId)) {
    throw bad("accountId", "needs accountId, the Cloudflare account id of letters and digits");
  }
  if (typeof gateway !== "string" || !/^[A-Za-z0-9_-]+$/.test(gateway)) {
    throw bad("gateway", "gateway may hold only letters, digits, - and _");
  }
  const retention = options.retention ?? "provider-terms";
  if (retention !== "zero" && retention !== "provider-terms") {
    throw bad("retention", 'retention must be "zero" or "provider-terms"');
  }
  const known = Object.hasOwn(MODELS, model) ? MODELS[model] : undefined;
  if (!known) {
    const why = TIMELESS.has(model)
      ? "its reply gives no times"
      : "its schema is not known to give times";
    throw bad("model", `does not take ${model}: ${why}. It takes ${list(Object.keys(MODELS))}`);
  }
  if (retention === "zero" && !known.zeroRetention) {
    throw bad(
      "retention",
      `cannot promise zero retention for ${model}: Cloudflare's zero data retention covers only Unified Billing with Cloudflare's credentials, for some models, and is set on the account, not per request. Use @cf/openai/whisper-large-v3-turbo, or retention: "provider-terms"`,
    );
  }
  if (speakers && !known.speakers) {
    throw bad("speakers", `cannot tell voices apart with ${model}`);
  }
  const service = hostedService({
    id,
    keyEnv: options.keyEnv,
    explain,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const { usdPerHour, source, read } = priceFor("cloudflare-ai-gateway", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: known.maxFileBytes,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const bytes = Buffer.from(await file.arrayBuffer());
      const base64 = bytes.toString("base64");
      const mediaType = file.type || identify(bytes)?.mediaType || "application/octet-stream";
      const spoken = languageCode(language);
      const dataUri = `data:${mediaType};base64,${base64}`;
      const input =
        known.kind === "whisper"
          ? { audio: base64, ...(spoken ? { language: spoken } : {}) }
          : {
              file: dataUri,
              ...(speakers ? { diarize: true } : {}),
              ...(known.kind === "scribe" && spoken ? { language_code: spoken } : {}),
            };
      const body = (await service.request(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`,
        {
          headers: {
            "content-type": "application/json",
            "cf-aig-collect-log": "false",
            "cf-aig-gateway-id": gateway,
          },
          body: JSON.stringify({ model, input }),
          ...(signal ? { signal } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        },
      )) as {
        result?: unknown;
        success?: boolean;
        state?: string;
        errors?: { message?: unknown }[];
      } | null;
      const unavailable = (message: string) =>
        new ConvertError("service_failed", `${id}: ${message}`, {
          service: id,
          reason: "unavailable",
        });
      if (body?.success === false || (body?.state !== undefined && body.state !== "Completed")) {
        const said = body.errors?.[0]?.message;
        throw unavailable(
          typeof said === "string"
            ? redact(said, process.env[options.keyEnv] ?? "").slice(0, 500)
            : "the service did not complete the request",
        );
      }
      const reply = (
        body?.result && typeof body.result === "object" ? body.result : body
      ) as Reply | null;

      const names = new Map<string, string>();
      const nameOf = (who: Who): string | undefined => {
        if (who === undefined || who === null || who === "") return undefined;
        const key = String(who);
        if (!names.has(key)) names.set(key, `Speaker ${names.size + 1}`);
        return names.get(key);
      };
      let endS = 0;
      let segments: TranscriptSegment[] = [];
      if (known.kind === "whisper" && Array.isArray(reply?.segments) && reply.segments.length > 0) {
        for (const s of reply.segments) {
          endS = Math.max(endS, s.end);
          segments.push({ startS: s.start, endS: s.end, text: s.text.trim() });
        }
      } else if (
        known.kind !== "whisper" &&
        Array.isArray(reply?.words) &&
        reply.words.length > 0
      ) {
        const words: SpokenWord[] = [];
        for (const w of reply.words) {
          if (w.type === "audio_event") continue;
          const startS = w.start ?? endS;
          const stop = Math.max(startS, w.end ?? startS);
          endS = Math.max(endS, stop);
          const speaker = w.type === "spacing" ? undefined : nameOf(w.speaker_id ?? w.speaker);
          const text = known.kind === "grok" && !/^\s/.test(w.text) ? ` ${w.text}` : w.text;
          words.push({ text, startS, endS: stop, ...(speaker ? { speaker } : {}) });
        }
        segments = speechSegments(words);
      }
      const warnings: TranscriptWarning[] = [];
      const info = reply?.transcription_info;
      const known_ = reply?.audio_duration_secs ?? reply?.duration ?? info?.duration ?? undefined;
      if (segments.length === 0) {
        if (typeof reply?.text !== "string") throw unavailable("the reply holds no transcript");
        // Silence gives no text, and no segment.
        const text = reply.text.trim();
        endS = known_ ?? endS;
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
      const audioS = known_ ?? endS;
      const heard = languageTag(reply?.language_code ?? reply?.language ?? info?.language);
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings };
    },
  });
}
