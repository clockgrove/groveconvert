// Preload after no-network.ts: answers a page capture with a recorded reply, so its sample runs offline.
import { readFileSync } from "node:fs";

const recorded = new URL("../fixtures/hosted/context-capture.json", import.meta.url);
const reply = JSON.stringify(JSON.parse(readFileSync(recorded, "utf8")).page);
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith("https://api.context.dev/")) throw new Error(`unexpected request to ${url}`);
  return new Response(reply, { headers: { "content-type": "application/json" } });
};
