import type { PriceEntry } from "../prices.ts";

const perTokenOfVideo =
  "Priced per token; the cost depends on the length of the video and the reply.";

export const videoPrices: readonly PriceEntry[] = [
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
