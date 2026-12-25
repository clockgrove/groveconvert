import type { PriceEntry } from "../prices.ts";

export const vercelAiGatewayPrices: readonly PriceEntry[] = [
  {
    converter: "vercel-ai-gateway",
    model: "*",
    usdPerPage: "unknown",
    source: "https://ai-gateway.vercel.sh/v1/models",
    note: "The gateway lists a price per second for each model, which changes with its catalog; an hourly rate is not kept here.",
  },
];
