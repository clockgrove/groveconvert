import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import { convert } from "../../src/convert.ts";
import { googleDocumentAiConverter } from "../../src/converters/google.ts";
import { textractConverter } from "../../src/converters/textract.ts";

const pdf = readFileSync(new URL("../fixtures/pdf/scanned.pdf", import.meta.url));

function credential(t: TestContext, name: string) {
  const saved = process.env[name];
  process.env[name] = "dummy";
  t.after(() => {
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  });
  return name;
}

function replay(file: string, contentType: string): typeof globalThis.fetch {
  const json = readFileSync(new URL(`../fixtures/hosted/${file}`, import.meta.url), "utf8");
  return async () => new Response(json, { headers: { "content-type": contentType } });
}

// https://storage.googleapis.com/cloud-samples-data/documentai/SampleDocuments/LAYOUT_PARSER_PROCESSOR/Winnie_the_Pooh.json
// Retain layout blocks 2 and 4 in a ProcessDocument response envelope.
test("Document AI replays Google's published layout output across pages", async (t) => {
  const c = googleDocumentAiConverter({
    processor: "projects/example/locations/eu/processors/abc",
    keyEnv: credential(t, "GC_REPLAY_TOKEN"),
    retention: "provider-terms",
    fetch: replay("google-recorded.json", "application/json"),
  });
  const doc = await convert(pdf, { converters: [c], converter: c.id, cache: memoryCache() });
  assert.equal(doc.markdown, "Google books\n\nUniversity of Michigan Libraries,\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1 },
    { id: "a2", page: 3 },
  ]);
});

// https://docs.aws.amazon.com/textract/latest/dg/how-it-works-selectables.html
// Keep the Good Service checkbox's TABLE → CELL → SELECTION_ELEMENT path in Blocks.
// Shorten IDs, remove unrelated child references and omit the elided geometry.
test("Textract replays AWS's published table checkbox response", async (t) => {
  const c = textractConverter({
    region: "us-west-2",
    accessKeyIdEnv: credential(t, "GC_REPLAY_ACCESS"),
    secretAccessKeyEnv: credential(t, "GC_REPLAY_SECRET"),
    retention: "provider-terms",
    fetch: replay("textract-recorded.json", "application/x-amz-json-1.1"),
  });
  const doc = await convert(pdf, { converters: [c], converter: c.id, cache: memoryCache() });
  assert.equal(doc.markdown, "| \\[x] |\n| ---- |\n");
  assert.deepEqual(doc.anchors, [{ id: "a1", page: 1 }]);
});
