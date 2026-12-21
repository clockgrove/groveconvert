import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { memoryCache } from "../../src/cache.ts";
import { convert } from "../../src/convert.ts";
import { jinaReaderConverter } from "../../src/converters/jina.ts";
import { ConvertError } from "../../src/errors.ts";
import { estimate } from "../../src/estimate.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { validate } from "../support/json-schema.ts";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url));
const pdf = fixture("pdf/scanned.pdf");
// Reader JSON mode and response fields: https://r.jina.ai/docs
const reply = fixture("hosted/jina-reader.json");
const keyEnv = "JINA_READER_TEST_KEY";
const saved = process.env[keyEnv];
afterEach(() => {
  if (saved === undefined) delete process.env[keyEnv];
  else process.env[keyEnv] = saved;
});

function reader(fetch: typeof globalThis.fetch) {
  const converter = jinaReaderConverter({ retention: "provider-terms", keyEnv, fetch });
  return { converters: [converter], converter: converter.id, cache: memoryCache() };
}

test("Reader uploads only the scanned PDF and returns canonical Markdown and metadata", async () => {
  process.env[keyEnv] = "reader-test";
  const requests: Request[] = [];
  const options = reader(async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(reply, { headers: { "content-type": "application/json" } });
  });
  const document = await convert(pdf, options);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://r.jina.ai/");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.get("authorization"), "Bearer reader-test");
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.equal(request.headers.get("accept"), "application/json");
  assert.equal(request.headers.get("x-respond-with"), "markdown");
  assert.deepEqual(await request.json(), { pdf: pdf.toString("base64") });

  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(document))), []);
  assert.equal(document.producer.converter, "jina-reader@1");
  assert.equal(document.producer.leavesMachine, true);
  assert.equal(document.producer.retention, "provider-terms");
  assert.equal(document.metadata.mediaType, "application/pdf");
  assert.equal(document.metadata.title, "Quarterly report");
  assert.deepEqual(document.metadata.properties, { description: "Totals by region" });
  assert.equal(
    document.markdown,
    "# Revenue\n\n| Region | Total |\n| ------ | ----: |\n| North  |   420 |\n",
  );
  assert.deepEqual(document.assets, []);
  assert.deepEqual(document.anchors, []);
});

test("Reader keyEnv alone defaults to provider terms", () => {
  assert.equal(jinaReaderConverter({ keyEnv }).retention, "provider-terms");
});

// https://github.com/jina-ai/reader/blob/main/cookbooks.md#pdf-and-office-files
test("Reader uploads DOCX bytes", async () => {
  process.env[keyEnv] = "reader-test";
  const docx = fixture("office/report.docx");
  const requests: Request[] = [];
  const options = reader(async (url, init) => {
    requests.push(new Request(url, init));
    return new Response(reply, { headers: { "content-type": "application/json" } });
  });
  const document = await convert(docx, options);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://r.jina.ai/");
  assert.equal(request.method, "POST");
  const form = await request.formData();
  assert.deepEqual([...form.keys()], ["file"]);
  const file = form.get("file");
  assert.ok(file instanceof File);
  assert.equal(file.name, "document.docx");
  assert.equal(
    file.type,
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), docx);
  assert.equal(document.metadata.mediaType, file.type);
  assert.equal(document.metadata.title, "Quarterly report");
});

test("Reader rejects zero retention and estimates pages locally without credentials", async () => {
  delete process.env[keyEnv];
  assert.throws(() => jinaReaderConverter({ keyEnv, retention: "zero" }), {
    code: "invalid_input",
  });
  let requests = 0;
  const options = reader(async () => {
    requests++;
    throw new Error("unexpected upload");
  });
  const report = fixture("pdf/report.pdf");
  const forecast = await estimate(report, options);
  assert.equal(forecast.pages, 2);
  assert.equal(forecast.pagesExact, true);
  assert.equal(forecast.calls, 1);
  assert.equal(forecast.price, "unknown");
  await assert.rejects(convert(report, options), { code: "credential_missing" });
  assert.equal(requests, 0);
});

test("Reader rejects malformed replies and maps failures without exposing the key", async () => {
  const key = "reader-private-value";
  process.env[keyEnv] = key;
  const unauthorized = () => new Response(key, { status: 401 });
  for (const reply of [
    unauthorized,
    () => Response.json({ data: { content: [] } }),
    () => {
      throw new Error(key);
    },
  ]) {
    let requests = 0;
    const options = reader(async () => {
      requests++;
      return reply();
    });
    await assert.rejects(convert(pdf, options), (error) => {
      assert.ok(error instanceof ConvertError);
      assert.equal(error.code, "convert_failed");
      assert.ok(!JSON.stringify(error).includes(key));
      assert.ok(!error.message.includes(key));
      if (reply === unauthorized) {
        assert.equal(error.details.status, 401);
        assert.equal(error.details.reason, "credential_rejected");
      }
      return true;
    });
    assert.equal(requests, 1);
  }
});
