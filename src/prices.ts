export interface PriceEntry {
  converter: string;
  model: string;
  /** Per-page rate in US dollars, or "unknown" when no vendor page states one that was read. */
  usdPerPage: number | "unknown";
  source: string;
  /** YYYY-MM-DD the source was read; absent when it was not read. */
  read?: string;
  note?: string;
}

const perToken = "Vision models are priced per token, not per page; the cost depends on the reply.";

/** Rates come only from a vendor page that was read; a row without one says "unknown". */
export const priceTable: readonly PriceEntry[] = [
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
  // Mistral lists OCR 3 (mistral-ocr-2512, also ocr-3-25-12) at $2 per 1,000 pages.
  ...["mistral-ocr-2512", "ocr-3-25-12"].map(
    (model): PriceEntry => ({
      converter: "mistral-ocr",
      model,
      usdPerPage: 0.002,
      source: "https://docs.mistral.ai/inference/pricing",
      read: "2026-12-20",
      note: "OCR 3, $2 per 1,000 pages, without annotations.",
    }),
  ),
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
];

/** The row for the model, else the converter's `*` row. */
export function priceFor(converter: string, model: string): PriceEntry | undefined {
  const rows = priceTable.filter((r) => r.converter === converter);
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === "*");
}
