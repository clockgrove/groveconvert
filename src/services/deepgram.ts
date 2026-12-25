import type { PriceEntry } from "../prices.ts";

export const deepgramPrices: readonly PriceEntry[] = [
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
];
