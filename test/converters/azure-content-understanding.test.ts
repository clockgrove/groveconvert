import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { convert } from "../../src/convert.ts";
import {
  azureContentUnderstandingConverter,
  type AzureContentUnderstandingOptions,
} from "../../src/converters/azure-content-understanding.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

// Reduced Microsoft Get Result example (2025-11-01), with page spans and SDK-shaped media cases.
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/azure-content.json", import.meta.url), "utf8"),
);
const origin = "https://example.azure.com";
const base = origin + "/contentunderstanding";
const resultUrl = base + "/analyzerResults/job-1?api-version=2025-11-01";
const wav = Buffer.from("RIFF\x24\0\0\0WAVEfmt ");
const mp4 = Buffer.from("\0\0\0\x10ftypisom\0\0\0\0");
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000", "hex");
const config = {
  endpointEnv: "GC_CU_ENDPOINT",
  keyEnv: "GC_CU_KEY",
  retention: "provider-terms",
} as const;
for (const name of [config.endpointEnv, config.keyEnv]) {
  const value = process.env[name];
  after(() => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  });
}
process.env[config.endpointEnv] = origin;
process.env[config.keyEnv] = "test";

function replay(reply: unknown, options: Partial<AzureContentUnderstandingOptions> = {}) {
  const ids: string[] = [];
  const requests: Request[] = [];
  let polls = 0;
  const converter = azureContentUnderstandingConverter({
    ...config,
    ...options,
    onOperationId: (id) => ids.push(id),
    fetch: async (url, init) => {
      const request = new Request(url, init);
      requests.push(request);
      if (request.method === "POST")
        return new Response(null, {
          status: 202,
          headers: { "operation-location": resultUrl, "retry-after": "0" },
        });
      return Response.json(polls++ === 0 ? replies.running : reply, {
        headers: { "retry-after": "0" },
      });
    },
  });
  return {
    ids,
    requests,
    options: { converters: [converter], converter: converter.id, force: true },
  };
}

test("Content Understanding posts binary to a named analyzer and maps document page spans", async () => {
  const pdf = readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url));
  const { ids, requests, options } = replay(replies.document, { analyzerId: "myAnalyzer" });
  const doc = await convert(pdf, options);
  assert.deepEqual(ids, ["job-1"]);
  assert.deepEqual(
    requests.map((r) => [r.method, r.url]),
    [
      [
        "POST",
        base + "/analyzers/myAnalyzer:analyzeBinary?api-version=2025-11-01&stringEncoding=utf16",
      ],
      ["GET", resultUrl],
      ["GET", resultUrl],
    ],
  );
  for (const r of requests) {
    assert.equal(r.headers.get("Ocp-Apim-Subscription-Key"), "test");
    assert.equal(r.redirect, "error");
  }
  const post = requests[0] as Request;
  assert.equal(post.headers.get("content-type"), "application/pdf");
  assert.deepEqual(Buffer.from(await post.arrayBuffer()), pdf);
  assert.equal(doc.metadata.pageCount, 2);
  assert.equal(doc.markdown, "# CONTOSO\n\nBalance\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1 },
    { id: "a2", page: 2 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 9, anchors: ["a1"] },
    { start: 11, end: 18, anchors: ["a2"] },
  ]);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("scans use documentSearch and enforce the returned page count", async () => {
  const { requests, options } = replay(replies.document);
  await assert.rejects(convert(png, { ...options, limits: { maxPages: 1 } }), {
    code: "input_refused",
    details: { limit: "maxPages" },
  });
  assert.match(requests[0]?.url ?? "", /prebuilt-documentSearch:analyzeBinary/);
});

test("audio phrases produce timed transcript blocks without provider markdown", async () => {
  const { requests, options } = replay(replies.audio);
  await assert.rejects(convert(wav, { converters: options.converters }), {
    code: "hosted_not_named",
  });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, options);
  assert.match(requests[0]?.url ?? "", /prebuilt-audioSearch:analyzeBinary/);
  assert.equal(doc.markdown, "Hello\n\nWorld\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", startS: 0.25, endS: 1.07 },
    { id: "a2", startS: 1.9, endS: 2.98 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 5, anchors: ["a1"] },
    { start: 7, end: 12, anchors: ["a2"] },
  ]);
});

test("video retains overlapping segment and phrase times and resumes without uploading", async () => {
  const first = replay(replies.video);
  const doc = await convert(mp4, first.options);
  assert.match(first.requests[0]?.url ?? "", /prebuilt-videoSearch:analyzeBinary/);
  assert.equal(doc.markdown, "🎥 Intro\n\nWelcome\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", startS: 0, endS: 8 },
    { id: "a2", startS: 3.5, endS: 7 },
  ]);
  assert.deepEqual(doc.segments, [
    { start: 0, end: 8, anchors: ["a1"] },
    { start: 10, end: 17, anchors: ["a1", "a2"] },
  ]);
  const resumed = replay(replies.video, { operationId: first.ids[0] });
  assert.deepEqual(await convert(mp4, resumed.options), doc);
  assert.deepEqual(
    resumed.requests.map((r) => [r.method, r.url]),
    [
      ["GET", resultUrl],
      ["GET", resultUrl],
    ],
  );
  assert.deepEqual(resumed.ids, []);
});

test("Content Understanding stops on a failed operation", async () => {
  const { requests, options } = replay({ status: "Failed" });
  await assert.rejects(convert(mp4, options), { code: "convert_failed" });
  assert.equal(requests.length, 3);
});
