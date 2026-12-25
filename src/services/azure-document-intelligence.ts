import type { Peer } from "../peers.ts";
import type { PriceEntry } from "../prices.ts";

export const azureDocumentIntelligencePrices: readonly PriceEntry[] = [
  {
    converter: "azure-document-intelligence",
    model: "prebuilt-layout",
    usdPerPage: "unknown",
    source: "https://azure.microsoft.com/en-us/pricing/details/document-intelligence/",
  },
];

export const azureDocumentPeer: Peer = {
  name: "@azure-rest/ai-document-intelligence",
  version: "^1.1.0",
  converter: "azure-document-intelligence",
  install: "npm install @azure-rest/ai-document-intelligence@1.1.0",
};
