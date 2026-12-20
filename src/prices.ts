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
  {
    converter: "mistral-ocr",
    model: "mistral-ocr-latest",
    usdPerPage: "unknown",
    source: "https://mistral.ai/pricing#api-pricing",
    note: "Not read yet: the page could not be reached when this table was written.",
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
];

/** The row for the model, else the converter's `*` row. */
export function priceFor(converter: string, model: string): PriceEntry | undefined {
  const rows = priceTable.filter((r) => r.converter === converter);
  return rows.find((r) => r.model === model) ?? rows.find((r) => r.model === "*");
}
