import { assemblyaiPrices } from "./services/assemblyai.ts";
import { azureContentUnderstandingPrices } from "./services/azure-content-understanding.ts";
import { azureDocumentIntelligencePrices } from "./services/azure-document-intelligence.ts";
import { cloudflareAiGatewayPrices } from "./services/cloudflare-ai-gateway.ts";
import { contextDevPrices } from "./services/context-dev.ts";
import { deepgramPrices } from "./services/deepgram.ts";
import { elevenlabsPrices } from "./services/elevenlabs.ts";
import { googleDocumentAiPrices } from "./services/google-document-ai.ts";
import { jinaReaderPrices } from "./services/jina-reader.ts";
import { mistralOcrPrices } from "./services/mistral-ocr.ts";
import { openrouterPrices } from "./services/openrouter.ts";
import { reductoPrices } from "./services/reducto.ts";
import { textractPrices } from "./services/textract.ts";
import { vercelAiGatewayPrices } from "./services/vercel-ai-gateway.ts";
import { videoPrices } from "./services/video.ts";
import { visionPrices } from "./services/vision.ts";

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

/**
 * Rates come only from a vendor page that was read; a row without one says "unknown". Each service keeps its
 * rows, and the SDK it needs, in its own file in `services/`.
 */
export const priceTable: readonly PriceEntry[] = [
  ...assemblyaiPrices,
  ...azureContentUnderstandingPrices,
  ...azureDocumentIntelligencePrices,
  ...cloudflareAiGatewayPrices,
  ...contextDevPrices,
  ...deepgramPrices,
  ...elevenlabsPrices,
  ...googleDocumentAiPrices,
  ...jinaReaderPrices,
  ...mistralOcrPrices,
  ...openrouterPrices,
  ...reductoPrices,
  ...textractPrices,
  ...vercelAiGatewayPrices,
  ...videoPrices,
  ...visionPrices,
];

/** The row for the model, else the converter's `*` row. */
export function priceFor(converter: string, model: string): PriceEntry | undefined {
  const rows = priceTable.filter((r) => r.converter === converter);
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === "*");
}
