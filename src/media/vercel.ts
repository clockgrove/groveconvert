import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import { identify } from "../header.ts";
import { priceFor } from "../prices.ts";
import { hostedService, type ServiceFault, type ServiceReply } from "../service.ts";
import { languageCode } from "./language.ts";
import { serviceTranscriber, speechSegments, type SpokenWord } from "./service.ts";
import type { Transcriber, TranscriptSegment } from "./transcript.ts";

export interface VercelTranscriberOptions {
  /** Name of the environment variable holding the AI Gateway key. */
  keyEnv: string;
  /** The model, such as `"openai/whisper-1"`. It must be one the gateway lists as a transcription model. */
  model: string;
  /** Default `"vercel-ai-gateway"`. */
  id?: string;
  /** Default `"provider-terms"`. `"zero"` asks the gateway to use only providers that keep nothing. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Part of the revision; raise it when the request or the reading of the reply changes. */
const REVISION = "1";
/** No limit is documented. The file goes as base64 in one JSON string, which can be 0x1fffffe8 characters at most; 4096 is left for the rest of the JSON. */
const MOST = Math.floor((0x1fffffe8 - 4096) / 4) * 3;

/** The reply, as the gateway's own client reads it (@ai-sdk/gateway, gatewayTranscriptionResponseSchema). */
interface Reply {
  text?: string;
  segments?: { text: string; startSecond: number; endSecond: number }[];
  words?: { text: string; startSecond: number; endSecond: number }[] | null;
  language?: string | null;
  durationInSeconds?: number | null;
}

/** What the service says went wrong, in the words of this package. */
function explain({ status, body }: ServiceReply): ServiceFault {
  const { error } = (body ?? {}) as { error?: { message?: unknown; type?: unknown } };
  const serviceCode = typeof error?.type === "string" ? error.type : undefined;
  return {
    // Its FAQ says a 403 comes from account state (verification, free tier, allowlist), not from the key.
    ...(status === 403 ? { code: "convert_failed", reason: "request_refused" } : {}),
    ...(typeof error?.message === "string" ? { message: error.message } : {}),
    ...(serviceCode === undefined ? {} : { details: { serviceCode } }),
  };
}

/** Transcribes with a speech-to-text model of Vercel AI Gateway. The gateway gives no speakers. */
export function vercelTranscriber(options: VercelTranscriberOptions): Transcriber {
  const { model } = options;
  const id = options.id ?? "vercel-ai-gateway";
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
  const { usdPerHour, source, read } = priceFor("vercel-ai-gateway", model) ?? {};
  return serviceTranscriber({
    id,
    revision: [REVISION, model].join("-"),
    retention,
    maxFileBytes: MOST,
    ...(usdPerHour && source && read ? { price: { usdPerHour, source, read } } : {}),
    async send(file, { signal, timeoutMs, onProgress }) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mediaType = file.type || identify(bytes.subarray(0, 4096))?.mediaType;
      const body = JSON.stringify({
        audio: Buffer.from(bytes).toString("base64"),
        mediaType: mediaType ?? "application/octet-stream",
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
      if (typeof reply?.text !== "string") {
        throw new ConvertError("service_failed", `${id}: the reply holds no transcript`, {
          service: id,
          reason: "unavailable",
        });
      }
      const warnings: { code: string; message: string }[] = [];
      let segments: TranscriptSegment[] = (reply.segments ?? [])
        .map((s) => ({ startS: s.startSecond, endS: s.endSecond, text: s.text.trim() }))
        .filter((s) => s.text !== "");
      if (segments.length === 0 && reply.words?.length) {
        const words: SpokenWord[] = reply.words.map((w, i) => ({
          text: (i === 0 ? "" : " ") + w.text.trim(),
          startS: w.startSecond,
          endS: w.endSecond,
        }));
        segments = speechSegments(words);
      }
      const lastS = segments.at(-1)?.endS ?? 0;
      const audioS = reply.durationInSeconds ?? lastS;
      if (segments.length === 0 && reply.text.trim() !== "") {
        segments = [{ startS: 0, endS: audioS, text: reply.text.trim() }];
        warnings.push({
          code: "no_timestamps",
          message: `${id}: the model gave no times, so the transcript is one segment for the whole recording.`,
        });
      }
      const heard = languageCode(reply.language);
      onProgress?.({ audioS });
      return { segments, ...(heard ? { language: heard } : {}), audioS, warnings };
    },
  });
}
