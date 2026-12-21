import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import {
  canonicalDocumentSchema,
  convert,
  estimate,
  memoryCache,
  priceTable,
  reductoConverter,
} from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const pdf = readFileSync(new URL("../fixtures/pdf/scanned.pdf", import.meta.url));
// Figure example from https://docs.reducto.ai/configs/parse/settings with a shortened URL.
const parse = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/reducto-parse.json", import.meta.url), "utf8"),
);
const crop = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const keyEnv = "GC_REDUCTO_TEST_KEY";
const saved = process.env[keyEnv];
afterEach(() => {
  if (saved === undefined) delete process.env[keyEnv];
  else process.env[keyEnv] = saved;
});

function route(fetch: typeof globalThis.fetch) {
  const hosted = reductoConverter({ keyEnv, retention: "provider-terms", fetch });
  return { converters: [hosted], converter: hosted.id, cache: memoryCache() };
}

test("Reducto uploads only when named and maps Parse blocks, tables and figure crops", async () => {
  delete process.env[keyEnv];
  const requests: Request[] = [];
  const options = route(async (url, init) => {
    const request = new Request(url, init);
    requests.push(request);
    if (request.url.endsWith("/upload")) return Response.json({ file_id: "reducto://sample" });
    if (request.url.endsWith("/parse")) return Response.json(parse);
    return new Response(crop, { headers: { "content-type": "image/png" } });
  });
  const forecast = await estimate(pdf, options);
  assert.equal(forecast.calls, 2);
  assert.equal(forecast.price, "unknown");
  assert.equal(priceTable.find((row) => row.converter === "reducto")?.usdPerPage, "unknown");
  await assert.rejects(convert(pdf, options), { code: "credential_missing" });
  process.env[keyEnv] = "test-value";
  const local = await convert(pdf, { converters: options.converters });
  assert.equal(local.producer.leavesMachine, false);
  assert.equal(requests.length, 0);
  const { document, assets } = await convert(pdf, { ...options, assets: true });
  assert.deepEqual(
    requests.map((req) => [req.url, req.method, req.headers.get("authorization"), req.redirect]),
    [
      ["https://platform.reducto.ai/upload", "POST", "Bearer test-value", "error"],
      ["https://platform.reducto.ai/parse", "POST", "Bearer test-value", "error"],
      [parse.result.chunks[1].blocks[0].image_url, "GET", null, "error"],
    ],
  );
  const file = (await requests[0]?.formData())?.get("file");
  assert.ok(file instanceof File);
  assert.equal(file.type, "application/pdf");
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  assert.deepEqual(await requests[1]?.json(), {
    input: "reducto://sample",
    formatting: { table_output_format: "md" },
    settings: { return_images: ["figure"] },
  });
  assert.deepEqual(validate(canonicalDocumentSchema, document), []);
  assert.equal(document.producer.converter, "reducto@1");
  assert.equal(document.producer.retention, "provider-terms");
  assert.equal(document.metadata.pageCount, 1);
  assert.equal(
    document.markdown,
    "Quarterly results\n\n| Quarter | Revenue |\n| ------- | ------- |\n| Q1      | 75      |\n\nBar chart showing quarterly revenue growth from Q1 to Q4...\n\n![Figure](page-1-figure-1.png)\n",
  );
  assert.deepEqual(document.anchors, [
    { id: "a1", page: 1, bbox: [0, 0, 1, 0.1] },
    { id: "a2", page: 1, bbox: [0.25, 0.125, 0.75, 0.1875] },
    { id: "a3", page: 1, bbox: [0.1, 0.2, 0.9, 0.2 + 0.4] },
  ]);
  assert.deepEqual(
    document.segments.map((s) => s.anchors),
    [["a1"], ["a2"], ["a3"]],
  );
  const [asset] = document.assets;
  assert.equal(asset?.anchor, "a3");
  assert.ok(asset?.sha256);
  assert.deepEqual(Buffer.from(assets.get(asset.sha256) ?? []), crop);
});

test("Reducto requires explicit retention and reports rejected credentials without disclosing them", async () => {
  assert.throws(() => reductoConverter({ keyEnv }), { code: "invalid_input" });
  process.env[keyEnv] = "test-value";
  const options = route(async () => Response.json({ message: "test-value" }, { status: 401 }));
  await assert.rejects(convert(pdf, options), (error: Error) => {
    assert.match(error.message, /HTTP 401/);
    assert.doesNotMatch(error.message, /test-value/);
    return true;
  });
});

test("Reducto follows signed results without credentials and ignores unrelated image hosts", async () => {
  process.env[keyEnv] = "test-value";
  const result = structuredClone(parse.result);
  result.chunks[1].blocks[0].image_url = "https://example.org/crop";
  const signed = "https://storage.reducto.ai/results/sample";
  const requests: Request[] = [];
  const options = route(async (url, init) => {
    const req = new Request(url, init);
    requests.push(req);
    if (req.url.endsWith("/upload")) return Response.json({ file_id: "reducto://sample" });
    if (req.url.endsWith("/parse"))
      return Response.json({ ...parse, result: { type: "url", url: signed } });
    return Response.json(result.chunks);
  });
  const doc = await convert(pdf, options);
  assert.equal(requests.length, 3);
  assert.equal(requests[2]?.url, signed);
  assert.equal(requests[2]?.headers.get("authorization"), null);
  assert.equal(doc.warnings[0]?.code, "image_missing");
  assert.deepEqual(doc.assets, []);
});

test("Reducto lists oversized figures while omitting their bytes", async () => {
  process.env[keyEnv] = "test-value";
  for (const [limit, bytes] of [
    ["maxInflatedBytes", crop],
    ["maxBytes", Buffer.alloc(pdf.length + 1)],
  ] as const) {
    const options = route(async (url) => {
      if (String(url).endsWith("/upload")) return Response.json({ file_id: "reducto://sample" });
      if (String(url).endsWith("/parse")) return Response.json(parse);
      return new Response(bytes, { headers: { "content-type": "image/png" } });
    });
    const limits = { [limit]: bytes.length - 1 };
    const { document, assets } = await convert(pdf, { ...options, assets: true, limits });
    assert.equal(assets.size, 0);
    assert.deepEqual(document.assets, [
      {
        id: "figure-1",
        name: "page-1-figure-1.png",
        mediaType: "image/png",
        anchor: "a3",
        byteLength: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    ]);
    assert.deepEqual(
      document.warnings.map((w) => w.code),
      ["asset_over_limit"],
    );
    assert.match(document.warnings[0]?.message ?? "", new RegExp(limit));
    const bare = await convert(pdf, { ...options, limits });
    assert.deepEqual(bare.assets, document.assets);
    assert.deepEqual(bare.warnings, []);
  }
});
