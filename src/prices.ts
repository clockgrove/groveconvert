export interface PriceEntry {
  converter: string;
  model: string;
  /** Per-page rate in US dollars, or "unknown" when no vendor page states one that was read. */
  usdPerPage: number | "unknown";
  /** Rate for an hour of a recording, for a service that charges by time. */
  usdPerHour?: number;
  source: string;
  /** YYYY-MM-DD the source was read; absent when it was not read. */
  read?: string;
  note?: string;
}

const perToken = "Vision models are priced per token, not per page; the cost depends on the reply.";
const perTokenOfVideo =
  "Priced per token; the cost depends on the length of the video and the reply.";

/** Rates come only from a vendor page that was read; a row without one says "unknown". */
export const priceTable: readonly PriceEntry[] = [
  {
    converter: "azure-document-intelligence",
    model: "prebuilt-layout",
    usdPerPage: "unknown",
    source: "https://azure.microsoft.com/en-us/pricing/details/document-intelligence/",
  },
  {
    converter: "azure-content-understanding",
    model: "*",
    usdPerPage: "unknown",
    source: "https://azure.microsoft.com/en-us/pricing/details/content-understanding/",
  },
  {
    converter: "textract",
    model: "*",
    usdPerPage: "unknown",
    source: "https://aws.amazon.com/textract/pricing/",
  },
  {
    converter: "google-document-ai",
    model: "*",
    usdPerPage: "unknown",
    source: "https://cloud.google.com/document-ai/pricing",
  },
  // Mistral lists OCR 4.1 at $4 per 1,000 pages; mistral-ocr-latest and mistral-ocr-4 are its aliases.
  ...["mistral-ocr-latest", "mistral-ocr-4-1", "mistral-ocr-4"].map(
    (model): PriceEntry => ({
      converter: "mistral-ocr",
      model,
      usdPerPage: 0.004,
      source: "https://docs.mistral.ai/inference/pricing",
      read: "2026-12-20",
      note: "OCR 4.1, $4 per 1,000 pages, without annotations.",
    }),
  ),
  {
    converter: "reducto",
    model: "*",
    usdPerPage: "unknown",
    source: "https://reducto.ai/pricing",
  },
  {
    converter: "context-dev",
    model: "*",
    usdPerPage: "unknown",
    source: "https://docs.context.dev/parse/overview",
  },
  {
    converter: "context-dev-capture",
    model: "*",
    usdPerPage: "unknown",
    source: "https://www.context.dev/pricing",
  },
  {
    converter: "jina-reader",
    model: "*",
    usdPerPage: "unknown",
    source: "https://r.jina.ai/docs",
  },
  ...["scribe_v3", "scribe_v2"].map(
    (model): PriceEntry => ({
      converter: "elevenlabs",
      model,
      usdPerPage: "unknown",
      usdPerHour: 0.2,
      source: "https://elevenlabs.io/pricing/api",
      read: "2026-12-22",
      note: "Charged by the length of the recording.",
    }),
  ),
  {
    converter: "assemblyai",
    model: "assemblyai-stt-3-7",
    usdPerPage: "unknown",
    usdPerHour: 0.21,
    source: "https://www.assemblyai.com/pricing",
    read: "2026-12-22",
    note: "Charged by the length of the recording, to the second. Speaker labels add $0.02 an hour.",
  },
  {
    converter: "assemblyai",
    model: "assemblyai-stt-3-7+speakers",
    usdPerPage: "unknown",
    usdPerHour: 0.23,
    source: "https://www.assemblyai.com/pricing",
    read: "2026-12-22",
    note: "AssemblyAI-STT-3.7 at $0.21 an hour, and speaker labels at $0.02 an hour.",
  },
  {
    converter: "deepgram",
    model: "nova-3",
    usdPerPage: "unknown",
    usdPerHour: 0.258,
    source: "https://deepgram.com/pricing",
    read: "2026-12-22",
    note: "Nova-3 Monolingual, pre-recorded, Pay as you go: $0.0043 a minute, billed per second. Speaker diarization and smart formatting are included.",
  },
  {
    converter: "deepgram",
    model: "nova-3-general",
    usdPerPage: "unknown",
    usdPerHour: 0.258,
    source: "https://deepgram.com/pricing",
    read: "2026-12-22",
    note: "Nova-3 Monolingual, pre-recorded, Pay as you go: $0.0043 a minute, billed per second. Speaker diarization and smart formatting are included.",
  },
  {
    converter: "openrouter",
    model: "*",
    usdPerPage: "unknown",
    source: "https://openrouter.ai/models?output_modalities=transcription",
    note: "OpenRouter gives prices per token; an hourly rate is not stated.",
  },
  {
    converter: "vercel-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://ai-gateway.vercel.sh/v1/models",
    note: "The gateway lists a price per second for each model, which changes with its catalog; an hourly rate is not kept here.",
  },
  {
    converter: "cloudflare-ai-gateway",
    model: "@cf/openai/whisper-large-v3-turbo",
    usdPerPage: "unknown",
    usdPerHour: 0.03078,
    source: "https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/",
    read: "2026-12-22",
    note: "Charged by the length of the recording, $0.000513 per audio minute.",
  },
  {
    converter: "cloudflare-ai-gateway",
    model: "elevenlabs/scribe-v3",
    usdPerPage: "unknown",
    usdPerHour: 0.19998,
    source: "https://developers.cloudflare.com/ai/models/elevenlabs/scribe-v3/",
    read: "2026-12-22",
    note: "Charged by the length of the recording, $0.003333 per audio minute.",
  },
  {
    converter: "cloudflare-ai-gateway",
    model: "xai/grok-stt",
    usdPerPage: "unknown",
    usdPerHour: 0.10002,
    source: "https://developers.cloudflare.com/ai/models/xai/grok-stt/",
    read: "2026-12-22",
    note: "Charged by the length of the recording, $0.001667 per audio minute.",
  },
  {
    converter: "vision:vercel-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://vercel.com/ai-gateway/models",
    note: perToken,
  },
  {
    converter: "vision:openrouter",
    model: "*",
    usdPerPage: "unknown",
    source: "https://openrouter.ai/models",
    note: perToken,
  },
  {
    converter: "vision:cloudflare-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://developers.cloudflare.com/ai/models/",
    note: perToken,
  },
  {
    converter: "video:vercel-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://vercel.com/ai-gateway/models",
    note: perTokenOfVideo,
  },
  {
    converter: "video:openrouter",
    model: "*",
    usdPerPage: "unknown",
    source: "https://openrouter.ai/models",
    note: perTokenOfVideo,
  },
  {
    converter: "video:cloudflare-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://developers.cloudflare.com/ai/models/",
    note: perTokenOfVideo,
  },
];

/** The row for the model, else the converter's `*` row. */
export function priceFor(converter: string, model: string): PriceEntry | undefined {
  const rows = priceTable.filter((r) => r.converter === converter);
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === "*");
}
