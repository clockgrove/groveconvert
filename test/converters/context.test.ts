import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import { convert } from "../../src/convert.ts";
import { contextDevConverter } from "../../src/converters/context.ts";
import { estimate } from "../../src/estimate.ts";
import { ConvertError } from "../../src/errors.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

const pdf = readFileSync(new URL("../fixtures/pdf/scanned.pdf", import.meta.url));
// https://docs.context.dev/parse/pdfs-and-ocr and context.dev 3.44.1 ParseHandleResponse
const reply = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/context-parse.json", import.meta.url), "utf8"),
);
const keyEnv = "CONTEXT_DEV_TEST_KEY";
const previous = process.env[keyEnv];
afterEach(() => {
  if (previous === undefined) delete process.env[keyEnv];
  else process.env[keyEnv] = previous;
});

function options(fetch: typeof globalThis.fetch) {
  const converter = contextDevConverter({ keyEnv, retention: "provider-terms", fetch });
  return { converter: converter.id, converters: [converter], cache: memoryCache() };
}

test("Context.dev sends raw PDF bytes for OCR and maps the GFM reply through convert", async () => {
  const requests: Request[] = [];
  const opts = options(async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json(reply);
  });
  const [converter] = opts.converters;
  assert.ok(converter);
  assert.equal(await converter.available(), true);
  assert.equal(await converter.unavailableReason?.(), undefined);
  const forecast = await estimate(pdf, opts);
  assert.equal(forecast.price, "unknown");
  assert.equal(forecast.calls, 1);
  assert.equal(requests.length, 0);
  process.env[keyEnv] = "test-context-key";
  const document = await convert(pdf, opts);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.context.dev/v1/parse?extension=pdf&ocr=true");
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.get("authorization"), "Bearer test-context-key");
  assert.equal(request.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(Buffer.from(await request.arrayBuffer()), pdf);
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(document))), []);
  assert.equal(document.producer.converter, "context-dev@1");
  assert.equal(document.producer.retention, "provider-terms");
  assert.equal(document.producer.leavesMachine, true);
  assert.deepEqual(document.metadata.properties, { type: "pdf" });
  assert.equal(
    document.markdown,
    "# Scanned invoice\n\n| Item  | Amount |\n| ----- | -----: |\n| Paper |     42 |\n",
  );
  assert.deepEqual(document.assets, []);
  assert.deepEqual(document.anchors, []);
});

test("Context uploads DOCX bytes", async () => {
  process.env[keyEnv] = "test-context-key";
  const docx = readFileSync(new URL("../fixtures/office/report.docx", import.meta.url));
  const requests: Request[] = [];
  const opts = options(async (url, init) => {
    requests.push(new Request(url, init));
    return Response.json({ ...reply, type: "docx" });
  });
  const document = await convert(docx, opts);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://api.context.dev/v1/parse?extension=docx&ocr=false");
  assert.deepEqual(Buffer.from(await request.arrayBuffer()), docx);
  assert.deepEqual(document.metadata.properties, { type: "docx" });
});

test("Context keyEnv alone defaults to provider terms", () => {
  assert.equal(contextDevConverter({ keyEnv }).retention, "provider-terms");
});

test("Context.dev rejects zero retention and requires a named key before upload", async () => {
  assert.throws(() => contextDevConverter({ keyEnv, retention: "zero" }), {
    code: "invalid_input",
  });
  delete process.env[keyEnv];
  let calls = 0;
  await assert.rejects(
    convert(
      pdf,
      options(async () => {
        calls++;
        return Response.json(reply);
      }),
    ),
    { code: "credential_missing" },
  );
  assert.equal(calls, 0);
});

test("Context.dev rejects malformed replies and redacts HTTP failures without retries", async () => {
  process.env[keyEnv] = "test-context-key";
  for (const status of [200, 401, 503]) {
    let calls = 0;
    const opts = options(async () => {
      calls++;
      return Response.json({ success: true, type: "pdf", error: "test-context-key" }, { status });
    });
    await assert.rejects(convert(pdf, opts), (error: unknown) => {
      assert.ok(error instanceof ConvertError);
      assert.doesNotMatch(error.message + JSON.stringify(error), /test-context-key/);
      assert.equal(error.code, "convert_failed");
      if (status === 401) assert.equal(error.details.reason, "credential_rejected");
      if (status !== 200) assert.equal(error.details.status, status);
      return true;
    });
    assert.equal(calls, 1);
  }
});
