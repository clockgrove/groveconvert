import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const contextDevPrices: readonly PriceEntry[] = [
  {
    converter: "context-dev",
    model: "*",
    usdPerPage: "unknown",
    source: "https://docs.context.dev/parse/overview",
  },
  {
    converter: "context-dev-capture",
    model: "*",
    usdPerPage: "unknown",
    source: "https://www.context.dev/pricing",
  },
];

export const contextPeer: Peer = {
  name: "context.dev",
  version: "^3.44.1",
  converter: "context-dev",
  install: "npm install context.dev@3.44.1",
  manifest: "package.json",
};
