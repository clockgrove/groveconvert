import type { PriceEntry } from "../prices.ts";

export const assemblyaiPrices: readonly PriceEntry[] = [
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
];
