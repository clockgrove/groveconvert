import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import { convert } from "../../src/convert.ts";
import { textractConverter } from "../../src/converters/textract.ts";
import { canonicalDocumentSchema, estimate } from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const bytes = readFileSync(new URL("../fixtures/pdf/scanned.pdf", import.meta.url));
const reply = readFileSync(new URL("../fixtures/hosted/textract.json", import.meta.url), "utf8");
const options = {
  region: "us-west-2",
  retention: "provider-terms",
  accessKeyIdEnv: "GC_TEST_ACCESS",
  secretAccessKeyEnv: "GC_TEST_SECRET",
  sessionTokenEnv: "GC_TEST_SESSION",
} as const;
const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
});

function route(fetch: typeof globalThis.fetch) {
  const c = textractConverter({ ...options, fetch });
  return { converters: [c], converter: c.id, cache: memoryCache() };
}

test("AnalyzeDocument signs the layout and table request and anchors each block once", async () => {
  const requests: Request[] = [];
  const opts = route(async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(reply, { headers: { "content-type": "application/x-amz-json-1.1" } });
  });
  assert.equal((await estimate(bytes, opts)).price, "unknown");
  assert.equal(requests.length, 0);
  Object.assign(process.env, {
    GC_TEST_ACCESS: "named",
    GC_TEST_SECRET: "key",
    GC_TEST_SESSION: "temporary",
    AWS_ACCESS_KEY_ID: "ambient",
    AWS_SECRET_ACCESS_KEY: "unused",
  });
  const doc = await convert(bytes, opts);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://textract.us-west-2.amazonaws.com/");
  assert.match(request.headers.get("authorization") ?? "", /Credential=named\//);
  assert.equal(request.headers.get("x-amz-security-token"), "temporary");
  assert.equal(request.headers.get("x-amz-target"), "Textract.AnalyzeDocument");
  assert.deepEqual(await request.json(), {
    Document: { Bytes: bytes.toString("base64") },
    FeatureTypes: ["LAYOUT", "TABLES"],
  });
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);
  assert.equal(doc.markdown, "# Crops\n\n| Crop | Area |\n| ---- | ---- |\n| Rice | 30   |\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1, bbox: [0.25, 0, 0.75, 0.125] },
    { id: "a2", page: 1, bbox: [0.25, 0.5, 0.75, 0.75] },
  ]);
  assert.deepEqual(
    doc.segments.map((s) => s.anchors),
    [["a1"], ["a2"]],
  );
});

test("missing named credentials never use AWS defaults", async () => {
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: "ambient",
    AWS_SECRET_ACCESS_KEY: "unused",
    AWS_SESSION_TOKEN: "ambient",
  });
  let calls = 0;
  const opts = route(async () => {
    calls++;
    return new Response(reply);
  });
  for (const key of [options.accessKeyIdEnv, options.secretAccessKeyEnv, options.sessionTokenEnv]) {
    delete process.env[key];
    await assert.rejects(convert(bytes, opts), {
      code: "credential_missing",
      details: { converter: "textract", keyEnv: key },
    });
    process.env[key] = "named";
  }
  assert.equal(calls, 0);
});

test("Textract requires explicit retention and never echoes service errors", async () => {
  assert.throws(() => textractConverter({ ...options, retention: "zero" }), {
    code: "invalid_input",
  });
  Object.assign(process.env, {
    GC_TEST_ACCESS: "named",
    GC_TEST_SECRET: "sensitive",
    GC_TEST_SESSION: "temporary",
  });
  let calls = 0;
  const opts = route(async () => {
    calls++;
    return new Response('{"message":"sensitive temporary"}', { status: 403 });
  });
  await assert.rejects(convert(bytes, opts), (error: Error) => {
    assert.doesNotMatch(error.message, /sensitive|temporary/);
    assert.match(error.message, /HTTP 403/);
    return true;
  });
  assert.equal(calls, 1);
});

function replay(response: unknown) {
  Object.assign(process.env, {
    GC_TEST_ACCESS: "named",
    GC_TEST_SECRET: "key",
    GC_TEST_SESSION: "temporary",
  });
  return convert(
    bytes,
    route(async () => Response.json(response)),
  );
}

const child = (...Ids: string[]) => [{ Type: "CHILD", Ids }];
const box = (Top: number) => ({
  BoundingBox: { Left: 0, Top, Width: 0.5, Height: 0.125 },
});

test("Textract matches only related tables and retains unmatched layout text", async () => {
  const doc = await replay({
    Blocks: [
      { BlockType: "LAYOUT_TABLE", Geometry: box(0), Relationships: child("first") },
      { BlockType: "LINE", Id: "first", Text: "Unmatched" },
      { BlockType: "LAYOUT_TABLE", Geometry: box(0.25), Relationships: child("second") },
      { BlockType: "LINE", Id: "second", Text: "Tea" },
      { BlockType: "LAYOUT_TABLE", Relationships: child("third") },
      { BlockType: "LINE", Id: "third", Text: "Coffee", Relationships: child("word") },
      { BlockType: "TABLE", Relationships: child("coffee") },
      { BlockType: "CELL", Id: "coffee", Relationships: child("word") },
      { BlockType: "WORD", Id: "word", Text: "Coffee" },
      { BlockType: "TABLE", Geometry: box(0.25), Relationships: child("tea") },
      { BlockType: "CELL", Id: "tea", Text: "Tea" },
    ],
  });
  assert.equal(doc.markdown, "Unmatched\n\n| Tea |\n| --- |\n\n| Coffee |\n| ------ |\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1, bbox: [0, 0, 0.5, 0.125] },
    { id: "a2", page: 1, bbox: [0, 0.25, 0.5, 0.375] },
    { id: "a3", page: 1 },
  ]);
});

test("Textract anchors each nested list item once", async () => {
  const doc = await replay({
    Blocks: [
      { BlockType: "LAYOUT_LIST", Relationships: child("a", "b") },
      { BlockType: "LAYOUT_TEXT", Id: "a", Geometry: box(0), Relationships: child("l1") },
      { BlockType: "LAYOUT_TEXT", Id: "b", Geometry: box(0.25), Relationships: child("l2") },
      { BlockType: "LINE", Id: "l1", Text: "Tea" },
      { BlockType: "LINE", Id: "l2", Text: "Coffee" },
    ],
  });
  assert.equal(doc.markdown, "- Tea\n- Coffee\n");
  assert.deepEqual(doc.anchors, [
    { id: "a1", page: 1, bbox: [0, 0, 0.5, 0.125] },
    { id: "a2", page: 1, bbox: [0, 0.25, 0.5, 0.375] },
  ]);
  assert.deepEqual(
    doc.segments.map((s) => s.anchors),
    [["a1", "a2"]],
  );
});

test("Textract rejects successful responses missing Blocks", async () => {
  await assert.rejects(replay({}), { code: "convert_failed", details: { converter: "textract" } });
});
