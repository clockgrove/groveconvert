// Preload after no-network.ts: answers Context.dev's Parse request with a canned reply, so its sample runs offline.
import { readFileSync } from "node:fs";

const reply = readFileSync(new URL("../fixtures/hosted/context-parse.json", import.meta.url));
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith("https://api.context.dev/")) throw new Error(`unexpected request to ${url}`);
  return new Response(reply, { headers: { "content-type": "application/json" } });
};
