import type { PriceEntry } from "../prices.ts";

export const openrouterPrices: readonly PriceEntry[] = [
  {
    converter: "openrouter",
    model: "*",
    usdPerPage: "unknown",
    source: "https://openrouter.ai/models?output_modalities=transcription",
    note: "OpenRouter gives prices per token; an hourly rate is not stated.",
  },
];
