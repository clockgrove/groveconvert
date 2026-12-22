// Preload after no-network.ts: answers the samples that wrap a hosted service, so they run offline.
import { readFileSync } from "node:fs";

const recorded = new URL("../fixtures/hosted/elevenlabs.json", import.meta.url);
const video = new URL("../fixtures/hosted/video.json", import.meta.url);
const replies: Record<string, unknown> = {
  "https://api.elevenlabs.io/v1/speech-to-text": JSON.parse(readFileSync(recorded, "utf8")).phoebe,
  "https://openrouter.ai/api/v1/chat/completions": JSON.parse(readFileSync(video, "utf8")).reply,
  "https://parser.example.com/v1/parse": {
    pages: [
      { number: 1, paragraphs: ["First * page.", "More."] },
      { number: 2, paragraphs: ["Second page."] },
    ],
  },
};
globalThis.fetch = async (input) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!(url in replies)) throw new Error(`unexpected request to ${url}`);
  return Response.json(replies[url]);
};
