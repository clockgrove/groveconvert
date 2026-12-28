import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { convert } from "../../src/convert.ts";
import { azureDocumentIntelligenceConverter } from "../../src/converters/azure-document-intelligence.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

// Reduced from Microsoft's Get Analyze Result example, adapted to layout Markdown and figure spans.
const fixture = readFileSync(
  new URL("../fixtures/hosted/azure-layout.json", import.meta.url),
  "utf8",
);
const pdf = readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const endpoint = "https://layout.example.com";
const base = "/documentintelligence/documentModels/prebuilt-layout";
const result = base + "/analyzeResults/job-1";

function replay(t: TestContext, responses: Response[], operationId?: string) {
  const endpointEnv = "GC_TEST_LAYOUT_ENDPOINT";
  const keyEnv = "GC_TEST_LAYOUT_KEY";
  process.env[endpointEnv] = endpoint + "/";
  process.env[keyEnv] = "layout-test";
  t.after(() => {
    delete process.env[endpointEnv];
    delete process.env[keyEnv];
  });
  const ids: string[] = [];
  const calls: { url: URL; init: RequestInit }[] = [];
  const c = azureDocumentIntelligenceConverter({
    endpointEnv,
    keyEnv,
    retention: "provider-terms",
    operationId,
    onOperationId: (id) => ids.push(id),
    async fetch(url, init = {}) {
      calls.push({ url: new URL(String(url)), init });
      const response = responses.shift();
      assert.ok(response);
      return response;
    },
  });
  return { ids, calls, options: { converters: [c], converter: c.id, force: true } };
}

test("layout SDK submits Markdown, polls and maps UTF-16 spans, tables and figure bytes", async (t) => {
  const { ids, calls, options } = replay(t, [
    new Response(null, {
      status: 202,
      headers: {
        "Operation-Location": endpoint + result + "?api-version=2024-11-30",
        "Retry-After": "0",
      },
    }),
    Response.json({ status: "running" }, { headers: { "Retry-After": "0" } }),
    new Response(fixture, { headers: { "content-type": "application/json" } }),
    new Response(png, { headers: { "content-type": "image/png" } }),
  ]);
  const { document, assets } = await convert(pdf, { ...options, assets: true });
  assert.deepEqual(ids, ["job-1"]);
  assert.deepEqual(
    calls.map(({ url, init }) => [init.method, url.pathname]),
    [
      ["POST", base + ":analyze"],
      ["GET", result],
      ["GET", result],
      ["GET", result + "/figures/2.1"],
    ],
  );
  for (const { url, init } of calls) {
    assert.equal(url.origin, endpoint);
    assert.equal(url.searchParams.get("api-version"), "2024-11-30");
    assert.equal(new Headers(init.headers).get("Ocp-Apim-Subscription-Key"), "layout-test");
    assert.equal(init.redirect, "error");
  }
  const first = calls[0]!;
  assert.deepEqual(first.init.body, pdf);
  assert.equal(first.url.searchParams.get("outputContentFormat"), "markdown");
  assert.equal(first.url.searchParams.get("stringIndexType"), "utf16CodeUnit");
  assert.equal(first.url.searchParams.get("output"), "figures");
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(document))), []);
  assert.equal(document.producer.converter, "azure-document-intelligence@3");
  assert.equal(document.producer.retention, "provider-terms");
  assert.equal(document.metadata.pageCount, 2);
  assert.equal(document.markdown, JSON.parse(fixture).analyzeResult.content + "\n");
  assert.deepEqual(document.anchors, [
    { id: "a1", page: 1 },
    { id: "a2", page: 2 },
    { id: "a3", page: 1, bbox: [72, 144, 288, 216] },
    { id: "a4", page: 2, bbox: [72, 72, 288, 288] },
  ]);
  assert.deepEqual(document.segments, [
    { start: 0, end: 17, anchors: ["a1"] },
    { start: 19, end: 59, anchors: ["a1", "a3"] },
    { start: 61, end: 82, anchors: ["a2", "a4"] },
  ]);
  const sha256 = createHash("sha256").update(png).digest("hex");
  assert.deepEqual(document.assets, [
    {
      id: "2.1",
      name: "figure-2.1.png",
      mediaType: "image/png",
      anchor: "a4",
      byteLength: png.length,
      sha256,
    },
  ]);
  assert.deepEqual(assets.get(sha256), new Uint8Array(png));
});

test("layout lists an oversized OCR picture with requested bytes", async (t) => {
  const { options } = replay(
    t,
    [Response.json(JSON.parse(fixture)), new Response(Buffer.concat([png, png]))],
    "job-1",
  );
  const { document, assets } = await convert(png, {
    ...options,
    assets: true,
    limits: { maxBytes: png.length },
  });
  assert.deepEqual(
    document.assets.map((a) => [a.id, a.name]),
    [["2.1", "figure-2.1.png"]],
  );
  assert.equal(assets.size, 0);
  assert.deepEqual(
    document.warnings.map((w) => [w.code, w.asset]),
    [["asset_over_limit", "2.1"]],
  );
});

test("layout lists an oversized OCR picture without requested bytes silently", async (t) => {
  const { options, calls } = replay(t, [Response.json(JSON.parse(fixture))], "job-1");
  const document = await convert(png, { ...options, limits: { maxBytes: png.length } });
  assert.deepEqual(document.warnings, []);
  assert.deepEqual(
    document.assets.map((a) => a.id),
    ["2.1"],
  );
  assert.equal(calls.length, 1);
});

test("layout charges repeated figure bytes once at the inflated byte limit", async (t) => {
  const body = JSON.parse(fixture);
  const figures = body.analyzeResult.figures;
  figures.push({ ...figures[0], id: "2.2" });
  const { options } = replay(
    t,
    [Response.json(body), new Response(png), new Response(png)],
    "job-1",
  );
  const { document, assets } = await convert(png, {
    ...options,
    assets: true,
    limits: { maxInflatedBytes: png.length },
  });
  const hash = createHash("sha256").update(png).digest("hex");
  assert.deepEqual(
    document.assets.map(({ id, sha256 }) => [id, sha256]),
    [
      ["2.1", hash],
      ["2.2", hash],
    ],
  );
  assert.deepEqual(document.warnings, []);
  assert.equal(assets.size, 1);
  assert.deepEqual(assets.get(hash), new Uint8Array(png));
});

test("layout resumes by id without submitting or downloading unrequested bytes", async (t) => {
  const { ids, calls, options } = replay(t, [Response.json(JSON.parse(fixture))], "job-1");
  const doc = await convert(pdf, options);
  assert.deepEqual(ids, []);
  assert.deepEqual(
    calls.map(({ url, init }) => [init.method, url.pathname]),
    [["GET", result]],
  );
  assert.deepEqual(doc.assets, [
    { id: "2.1", name: "figure-2.1.png", mediaType: "image/png", anchor: "a4" },
  ]);
});

test("layout terminates on failure and refuses excess returned pages", async (t) => {
  for (const [body, code] of [
    [{ status: "failed" }, "convert_failed"],
    [JSON.parse(fixture), "input_refused"],
  ] as const) {
    const { calls, options } = replay(t, [Response.json(body)], "job-1");
    await assert.rejects(convert(png, { ...options, limits: { maxPages: 1 } }), { code });
    assert.equal(calls.length, 1);
  }
});

test("layout SDK rejects redirects and never retries a submission", async (t) => {
  for (const status of [307, 503]) {
    const { calls, options } = replay(t, [
      new Response(null, {
        status,
        headers: { location: "https://elsewhere.example.com/", "Retry-After": "0" },
      }),
    ]);
    await assert.rejects(convert(png, options), {
      code: "convert_failed",
      details: { converter: "azure-document-intelligence", status },
    });
    assert.equal(calls.length, 1);
  }
});
