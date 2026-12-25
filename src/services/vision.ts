import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

const perToken = "Vision models are priced per token, not per page; the cost depends on the reply.";

export const visionPrices: readonly PriceEntry[] = [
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
  {
    converter: "vision:cloudflare-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://developers.cloudflare.com/ai/models/",
    note: perToken,
  },
];

const aiInstall = "npm install ai@7.1.15 @ai-sdk/openai-compatible@3.0.109";

export const aiPeer: Peer = {
  name: "ai",
  version: "^7.1.15",
  converter: "vision",
  install: aiInstall,
};

export const openaiCompatiblePeer: Peer = {
  name: "@ai-sdk/openai-compatible",
  version: "^3.0.109",
  converter: "vision",
  install: aiInstall,
};
