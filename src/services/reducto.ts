import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const reductoPrices: readonly PriceEntry[] = [
  {
    converter: "reducto",
    model: "*",
    usdPerPage: "unknown",
    source: "https://reducto.ai/pricing",
  },
];

export const reductoPeer: Peer = {
  name: "reductoai",
  version: "^0.22.0",
  converter: "reducto",
  install: "npm install reductoai@0.22.0",
};
