import type { PriceEntry } from "../prices.ts";

export const elevenlabsPrices: readonly PriceEntry[] = [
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
];
