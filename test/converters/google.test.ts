import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import { convert } from "../../src/convert.ts";
import { googleDocumentAiConverter } from "../../src/converters/google.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

const pdf = readFileSync(new URL("../fixtures/pdf/report.pdf", import.meta.url));
const reply = readFileSync(new URL("../fixtures/hosted/google.json", import.meta.url), "utf8");
const config = {
  keyEnv: "GC_TEST_LAYOUT_TOKEN",
  processor: "projects/example/locations/eu/processors/abc",
  retention: "provider-terms",
} as const;

function run(fetch: typeof globalThis.fetch) {
  const c = googleDocumentAiConverter({ ...config, fetch });
  return convert(pdf, { converters: [c], converter: c.id, cache: memoryCache() });
}

test("Document AI requests layout boxes and anchors nested text and a table", async (t) => {
  process.env[config.keyEnv] = "test-token";
  t.after(() => {
    delete process.env[config.keyEnv];
  });
  const requests: Request[] = [];
  const doc = await run(async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(reply, { headers: { "content-type": "application/json" } });
  });
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.ok(req);
  assert.equal(req.method, "POST");
  assert.equal(req.headers.get("authorization"), "Bearer test-token");
  const url = new URL(req.url);
  assert.equal(url.origin, "https://eu-documentai.googleapis.com");
  assert.equal(url.pathname, `/v1/${config.processor}:process`);
  const body = (await req.json()) as Record<string, unknown>;
  assert.deepEqual(body.rawDocument, {
    mimeType: "application/pdf",
    content: pdf.toString("base64"),
  });
  assert.deepEqual(body.processOptions, { layoutConfig: { returnBoundingBoxes: true } });
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);
  assert.equal(doc.metadata.pageCount, 2);
  assert.deepEqual(doc.segments.at(-1)?.anchors, ["a2"]);
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1, bbox: [0, 0, 0.8, 0.1] },
    { id: "a2", page: 2, bbox: [0.1, 0.2, 0.9, 0.7] },
  ]);
  assert.equal(
    doc.markdown,
    "# Report\n\nBy quarter\n\n| Item | Q1 |\n| ---- | -- |\n| Tea  | 12 |\n",
  );
});

test("Document AI requires the named token before transport", async () => {
  delete process.env[config.keyEnv];
  let calls = 0;
  await assert.rejects(
    run(async () => {
      calls++;
      return new Response(reply);
    }),
    { code: "credential_missing" },
  );
  assert.equal(calls, 0);
  assert.throws(() => googleDocumentAiConverter({ ...config, processor: "https://example.com" }), {
    code: "invalid_input",
  });
  assert.throws(() => googleDocumentAiConverter({ ...config, retention: "zero" }), {
    code: "invalid_input",
  });
});

test("Document AI does not refresh or echo a refused OAuth token", async (t) => {
  process.env[config.keyEnv] = "rejected-token";
  t.after(() => {
    delete process.env[config.keyEnv];
  });
  let calls = 0;
  await assert.rejects(
    run(async () => {
      calls++;
      return Response.json(
        { error: { code: 401, status: "UNAUTHENTICATED", message: "rejected-token" } },
        { status: 401 },
      );
    }),
    {
      code: "convert_failed",
      message: /service refused the key in GC_TEST_LAYOUT_TOKEN \(HTTP 401\)/,
    },
  );
  assert.equal(calls, 1);
});

async function replay(blocks: unknown[]) {
  process.env[config.keyEnv] = "test-token";
  try {
    return await run(async () => Response.json({ document: { documentLayout: { blocks } } }));
  } finally {
    delete process.env[config.keyEnv];
  }
}

test("Document AI preserves heading levels", async () => {
  const doc = await replay(
    [1, 2, 3, 4, 5].map((n) => ({ textBlock: { type: `heading-${n}`, text: `Level ${n}` } })),
  );
  assert.equal(
    doc.markdown,
    "# Level 1\n\n## Level 2\n\n### Level 3\n\n#### Level 4\n\n##### Level 5\n",
  );
});

const cell = (text: string) => ({ blocks: [{ textBlock: { text } }] });

test("Document AI keeps amounts aligned across column and row spans", async () => {
  const doc = await replay([
    {
      tableBlock: {
        headerRows: [{ cells: [cell("Item"), cell("Qty"), cell("Cost")] }],
        bodyRows: [
          { cells: [{ ...cell("Tea"), rowSpan: 2 }, cell("1"), cell("2")] },
          { cells: [cell("2"), cell("4")] },
          { cells: [{ ...cell("Total"), colSpan: 2 }, cell("6")] },
        ],
      },
    },
  ]);
  assert.equal(
    doc.markdown,
    "| Item  | Qty | Cost |\n| ----- | --- | ---- |\n| Tea   | 1   | 2    |\n|       | 2   | 4    |\n| Total |     | 6    |\n",
  );
});

test("Document AI anchors image OCR and table captions", async () => {
  const doc = await replay([
    { imageBlock: { imageText: "Sales chart" }, boundingBox: { vertices: [{}, { x: 8, y: 4 }] } },
    {
      tableBlock: { caption: "Annual totals", headerRows: [{ cells: [cell("Year")] }] },
      boundingBox: { vertices: [{ y: 5 }, { x: 8, y: 9 }] },
    },
  ]);
  assert.equal(doc.markdown, "Sales chart\n\nAnnual totals\n\n| Year |\n| ---- |\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1, bbox: [0, 0, 8, 4] },
    { id: "a2", page: 1, bbox: [0, 5, 8, 9] },
  ]);
});
