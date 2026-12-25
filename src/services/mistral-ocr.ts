import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const mistralOcrPrices: readonly PriceEntry[] = [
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
];

export const mistralPeer: Peer = {
  name: "@mistralai/mistralai",
  version: "^4.2.0",
  converter: "mistral-ocr",
  install: "npm install @mistralai/mistralai@4.2.0",
};
