import type { PriceEntry } from "../prices.ts";

export const cloudflareAiGatewayPrices: readonly PriceEntry[] = [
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
];
