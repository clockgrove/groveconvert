import assert from "node:assert/strict";
import { test } from "node:test";
import { ConvertError } from "../src/errors.ts";
import {
  checkKeyEnv,
  countPages,
  dataUrl,
  hostedFailure,
  quote,
  quoteFrom,
  readKey,
} from "../src/hosted.ts";
import { priceFor, priceTable } from "../src/prices.ts";
import { readFileSync } from "node:fs";

const SECRET = "sk-test-secret-value";

function thrown(fn: () => unknown): ConvertError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ConvertError);
    return e;
  }
  throw new assert.AssertionError({ message: "expected a throw" });
}

test("readKey fails with credential_missing for an unset or empty variable", () => {
  delete process.env.GC_TEST_KEY;
  const unset = thrown(() => readKey("mistral-ocr", "GC_TEST_KEY"));
  assert.equal(unset.code, "credential_missing");
  assert.equal(unset.details.keyEnv, "GC_TEST_KEY");
  assert.equal(unset.details.converter, "mistral-ocr");
  process.env.GC_TEST_KEY = "";
  assert.equal(thrown(() => readKey("mistral-ocr", "GC_TEST_KEY")).code, "credential_missing");
  process.env.GC_TEST_KEY = SECRET;
  assert.equal(readKey("mistral-ocr", "GC_TEST_KEY"), SECRET);
  delete process.env.GC_TEST_KEY;
});

test("the key value is absent from the credential_missing error", () => {
  process.env.GC_TEST_KEY = "";
  const e = thrown(() => readKey("vision", "GC_TEST_KEY"));
  assert.ok(!JSON.stringify({ m: e.message, d: e.details }).includes(SECRET));
  delete process.env.GC_TEST_KEY;
});

test("checkKeyEnv accepts a variable name and refuses anything else", () => {
  assert.equal(checkKeyEnv("vision", "MY_KEY_1"), "MY_KEY_1");
  for (const bad of ["", "1X", "A B", "A=B", undefined, 3]) {
    assert.equal(thrown(() => checkKeyEnv("vision", bad)).code, "credential_missing");
  }
});

test("hostedFailure redacts the key, keeps the status and drops the cause", () => {
  const raw = Object.assign(new Error(`401 for Bearer ${SECRET} (${SECRET})`), {
    statusCode: 401,
    cause: { headers: { authorization: SECRET } },
  });
  const e = hostedFailure("mistral-ocr", SECRET, raw);
  assert.equal(e.code, "convert_failed");
  assert.equal(e.message, "mistral-ocr request failed: 401 for Bearer [redacted] ([redacted])");
  assert.deepEqual(e.details, { converter: "mistral-ocr", status: 401 });
  assert.equal(e.cause, undefined);
  const passed = hostedFailure(
    "x",
    SECRET,
    new ConvertError("input_refused", `bad ${SECRET}`, { limit: "maxPages" }),
  );
  assert.equal(passed.code, "input_refused");
  assert.equal(passed.message, "bad [redacted]");
  assert.equal(hostedFailure("x", SECRET, "plain").details.status, undefined);
});

test("Mistral OCR is priced from the vendor page; vision and unlisted models are unknown", () => {
  assert.deepEqual(quote("mistral-ocr", "mistral-ocr-latest", 3), {
    usd: 0.012,
    source: "https://docs.mistral.ai/inference/pricing",
    read: "2026-12-20",
  });
  assert.equal(quote("mistral-ocr", "some-other-model", 3), "unknown");
  assert.equal(quote("vision:openrouter", "any/model", 3), "unknown");
  assert.equal(quote("vision:vercel-ai-gateway", "any/model", 3), "unknown");
  assert.equal(quote("nothing", "x", 3), "unknown");
});

test("priceFor falls back to the converter's * row", () => {
  assert.equal(priceFor("vision:openrouter", "a/b")?.model, "*");
  assert.equal(priceFor("mistral-ocr", "other"), undefined);
});

test("quoteFrom multiplies pages by the rate and names the source", () => {
  const entry = {
    converter: "c",
    model: "m",
    usdPerPage: 0.001,
    source: "https://example.com/p",
    read: "2026-01-02",
  };
  assert.deepEqual(quoteFrom(entry, 3), {
    usd: 0.003,
    source: "https://example.com/p",
    read: "2026-01-02",
  });
  assert.equal(quoteFrom({ ...entry, read: undefined }, 3), "unknown");
  assert.equal(quoteFrom(undefined, 3), "unknown");
});

test("every price row cites an https source and, with a rate, the date it was read", () => {
  for (const row of priceTable) {
    assert.match(row.source, /^https:\/\//);
    if (typeof row.usdPerPage === "number") assert.match(row.read ?? "", /^\d{4}-\d{2}-\d{2}$/);
  }
});

test("countPages counts a PDF exactly and an image as one page", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/pdf/report.pdf", import.meta.url)));
  const base = { hints: {}, depth: 0 } as const;
  const limits = {} as never;
  assert.deepEqual(await countPages({ ...base, bytes, mediaType: "application/pdf", limits }), {
    pages: 2,
    pagesExact: true,
  });
  assert.deepEqual(
    await countPages({ ...base, bytes: new Uint8Array(1), mediaType: "image/png", limits }),
    { pages: 1, pagesExact: true },
  );
});

test("dataUrl is base64", () => {
  assert.equal(
    dataUrl("text/plain", new TextEncoder().encode("hi")),
    "data:text/plain;base64,aGk=",
  );
});
