import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { identify, readHeader } from "../header.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageCode, languageTag } from "./language.ts";
import {
  partsOf,
  type ScribeWord,
  scribeWords,
  serviceTranscriber,
  speakerNames,
  speechSegments,
} from "./service.ts";
import type { Transcriber, TranscriptSegment, TranscriptWarning } from "./transcript.ts";

export interface VercelAiGatewayTranscriberOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"vercel-ai-gateway"`. */
  id?: string;
  /** The model, as the gateway names it, such as `"elevenlabs/scribe-v2"`. */
  model: string;
  /** Asks for the voices told apart, as `Speaker 1`, `Speaker 2`. Only ElevenLabs and Microsoft models can. Default false. */
  speakers?: boolean;
  /** Default `"provider-terms"`. `"zero"` routes the request only to providers that keep nothing; a model with none is refused. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** No limit is documented; the base64 of a larger file may not fit a JS string. */
const MOST = 400_000_000;

/**
 * How each provider's options, under its name in `providerOptions`, ask for a language and for the
 * voices told apart, as the AI SDK's providers read them. Speakers only where the reply gives them.
 */
const PROVIDERS: Record<
  string,
  {
    language?: (code: string) => Record<string, unknown>;
    speakers?: Record<string, unknown>;
    /** Asked for with every recording. */
    always?: Record<string, unknown>;
    /** Asked for when the caller names no language. */
    detect?: Record<string, unknown>;
  }
> = {
  elevenlabs: { language: (code) => ({ languageCode: code }), speakers: { diarize: true } },
  azure: { speakers: { diarization: { enabled: true } } },
  openai: { language: (code) => ({ language: code }) },
  groq: { language: (code) => ({ language: code }) },
  // Without these Deepgram gives no punctuation, and takes every recording for English. Neither costs more.
  deepgram: {
    language: (code) => ({ language: code }),
    always: { smartFormat: true },
    detect: { detectLanguage: true },
  },
};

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
      words?: ScribeWord[];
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

/**
 * Whether the segments are single words, as some models give them: hardly one has a space inside, and on average
 * they last no longer than a word. Taking short sentences for words does no harm, since words are joined into sentences.
 */
function areWords(segments: Timed[]): boolean {
  const said = segments.filter((s) => s.text.trim() !== "");
  const several = said.filter((s) => /\s/.test(s.text.trim())).length;
  const lasting = said.reduce((sum, s) => sum + Math.max(0, s.endSecond - s.startSecond), 0);
  return said.length > 1 && several * 10 <= said.length && lasting / said.length <= 1.5;
}

/** Timed words, made into sentences with the transcript's own punctuation and spaces. */
function sentences(text: string | undefined, timed: Timed[]): TranscriptSegment[] {
  const said = timed.filter((w) => w.text.trim() !== "");
  const parts = partsOf(
    text,
    said.map((w) => w.text),
  );
  return speechSegments(
    said.map((w, i) => ({ text: parts[i] ?? "", startS: w.startSecond, endS: w.endSecond })),
  );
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
  const { id = "vercel-ai-gateway", model, speakers = false } = options;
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
  const maker = model.split("/")[0] ?? "";
  // The gateway takes the options of Microsoft's models under the name of the service that runs them.
  const provider = maker === "microsoft" ? "azure" : maker;
  const takes = Object.hasOwn(PROVIDERS, provider) ? PROVIDERS[provider] : undefined;
  if (speakers && !takes?.speakers) {
    throw new ConvertError(
      "invalid_input",
      `${id} cannot tell voices apart with ${model}: only ElevenLabs and Microsoft models give speakers through the gateway`,
      { converter: id, option: "speakers" },
    );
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
    revision: [REVISION, model, ...(speakers ? ["speakers"] : [])].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { language, signal, timeoutMs, onProgress }) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mediaType =
        file.type || identify(bytes.subarray(0, 4096))?.mediaType || "application/octet-stream";
      const warnings: TranscriptWarning[] = [];
      const spoken = languageCode(language);
      if (spoken && !takes?.language) {
        warnings.push({
          code: "language_unsupported",
          message: `${id}: the gateway takes no language for ${model}, so "${language}" was not sent and the model detects it`,
        });
      }
      const asked = {
        ...takes?.always,
        ...(spoken && takes?.language ? takes.language(spoken) : takes?.detect),
        ...(speakers ? takes?.speakers : {}),
      };
      const providerOptions = {
        ...(retention === "zero" ? { gateway: { zeroDataRetention: true } } : {}),
        ...(Object.keys(asked).length > 0 ? { [provider]: asked } : {}),
      };
      const body = JSON.stringify({
        audio: Buffer.from(bytes).toString("base64"),
        mediaType,
        ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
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

      const { nameOf, settle } = speakerNames();
      const scribed = reply?.providerMetadata?.elevenlabs?.words;
      const phrases = reply?.providerMetadata?.azure?.phrases;
      const known = reply?.durationInSeconds || readHeader(bytes)?.durationS;
      let segments: TranscriptSegment[];
      let endS = 0;
      if (Array.isArray(scribed) && scribed.length > 0) {
        const read = scribeWords(scribed, nameOf);
        endS = read.endS;
        segments = speechSegments(read.words);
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
        const given = reply.segments;
        for (const s of given) endS = Math.max(endS, s.endSecond);
        segments = areWords(given)
          ? sentences(reply.text, given)
          : given.map((s) => ({
              startS: s.startSecond,
              endS: s.endSecond,
              text: s.text.trim(),
            }));
      } else if (Array.isArray(reply?.words) && reply.words.length > 0) {
        for (const w of reply.words) endS = Math.max(endS, w.endSecond);
        segments = sentences(reply.text, reply.words);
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
      settle(segments);
      const audioS = known ?? endS;
      const heard = languageTag(reply.language);
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings };
    },
  });
}
