import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const textractPrices: readonly PriceEntry[] = [
  {
    converter: "textract",
    model: "*",
    usdPerPage: "unknown",
    source: "https://aws.amazon.com/textract/pricing/",
  },
];

export const textractPeer: Peer = {
  name: "@aws-sdk/client-textract",
  version: "^3.1194.0",
  converter: "textract",
  install: "npm install @aws-sdk/client-textract@3.1194.0",
};
