import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const googleDocumentAiPrices: readonly PriceEntry[] = [
  {
    converter: "google-document-ai",
    model: "*",
    usdPerPage: "unknown",
    source: "https://cloud.google.com/document-ai/pricing",
  },
];

export const googlePeer: Peer = {
  name: "@google-cloud/documentai",
  version: "^10.4.1",
  converter: "google-document-ai",
  install: "npm install @google-cloud/documentai@10.4.1",
};
