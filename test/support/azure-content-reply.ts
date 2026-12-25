// Preload after no-network.ts: answers Azure Content Understanding with a recorded analysis for the
// kind of file that was sent, so the audio and video samples run offline.
import { readFileSync } from "node:fs";

const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/azure-content.json", import.meta.url), "utf8"),
) as Record<string, unknown>;
const origin = "https://example.cognitiveservices.azure.com";
let kind = "recording";
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (!url.startsWith(`${origin}/contentunderstanding/`)) {
    throw new Error(`unexpected request to ${url}`);
  }
  if (init?.method === "POST") {
    const type = new Headers(init.headers).get("content-type") ?? "";
    kind = type.startsWith("video/") ? "webvtt" : "recording";
    return new Response(null, {
      status: 202,
      headers: { "operation-location": `${origin}/contentunderstanding/analyzerResults/${kind}` },
    });
  }
  return Response.json(replies[kind], { headers: { "retry-after": "0" } });
};
