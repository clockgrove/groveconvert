import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConverterInput } from "../src/converter.ts";
import { ConvertError } from "../src/errors.ts";
import {
  checkKeyEnv,
  countPages,
  dataUrl,
  hostedFailure,
  hostedFetch,
  providerTerms,
  quote,
  quoteFrom,
  readKey,
  uploadEstimate,
} from "../src/hosted.ts";
import { defaultLimits } from "../src/limits.ts";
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
  raw.statusCode = 500;
  const e = hostedFailure("mistral-ocr", SECRET, "MISTRAL_API_KEY", raw);
  assert.equal(e.code, "convert_failed");
  assert.equal(e.message, "mistral-ocr request failed: 401 for Bearer [redacted] ([redacted])");
  assert.deepEqual(e.details, { converter: "mistral-ocr", status: 500 });
  assert.equal(e.cause, undefined);
  const passed = hostedFailure(
    "x",
    SECRET,
    "K",
    new ConvertError("input_refused", `bad ${SECRET}`, { limit: "maxPages" }),
  );
  assert.equal(passed.code, "input_refused");
  assert.equal(passed.message, "bad [redacted]");
  assert.equal(hostedFailure("x", SECRET, "K", "plain").details.status, undefined);
});

test("a keyEnv that is not a conventional name is never echoed when it is unset", () => {
  const fake = "vck_FAKE0123456789abcdefFAKE0123456789abcdef";
  delete process.env[fake];
  const e = thrown(() => readKey("vision", checkKeyEnv("vision", fake)));
  assert.equal(e.code, "credential_missing");
  assert.ok(!JSON.stringify({ m: e.message, d: e.details }).includes("FAKE0123"));
  assert.match(e.message, /the given keyEnv is not a set environment variable/);
  const rejected = hostedFailure(
    "vision",
    "k",
    fake,
    Object.assign(new Error("x"), { statusCode: 401 }),
  );
  assert.ok(!JSON.stringify({ m: rejected.message, d: rejected.details }).includes("FAKE0123"));
});

test("a 401 or 403 names the caller's keyEnv, not the service's message", () => {
  for (const statusCode of [401, 403]) {
    const raw = Object.assign(new Error("set OPENAI_COMPATIBLE_API_KEY"), { statusCode });
    const e = hostedFailure("vision", SECRET, "MY_ROUTE_KEY", raw);
    assert.equal(e.code, "convert_failed");
    assert.deepEqual(e.details, {
      converter: "vision",
      status: statusCode,
      reason: "credential_rejected",
      keyEnv: "MY_ROUTE_KEY",
    });
    assert.match(e.message, /refused the key in MY_ROUTE_KEY/);
    assert.ok(!e.message.includes("OPENAI_COMPATIBLE_API_KEY"));
  }
});

test("Mistral OCR is priced from the vendor page; vision and unlisted models are unknown", () => {
  assert.deepEqual(quote("mistral-ocr", "mistral-ocr-latest", 3), {
    usd: 0.012,
    source: "https://docs.mistral.ai/inference/pricing",
    read: "2026-12-20",
  });
  assert.equal((quote("mistral-ocr", "mistral-ocr-4-1", 3) as { usd: number }).usd, 0.012);
  assert.equal(quote("mistral-ocr", "some-other-model", 3), "unknown");
  assert.equal(quote("vision:openrouter", "any/model", 3), "unknown");
  assert.equal(quote("vision:vercel-ai-gateway", "any/model", 3), "unknown");
  assert.equal(quote("nothing", "x", 3), "unknown");
});

test("Context.dev and Jina Reader have explicit unknown per-page prices", () => {
  for (const [converter, source] of [
    ["context-dev", "https://docs.context.dev/parse/overview"],
    ["jina-reader", "https://r.jina.ai/docs"],
  ] as const) {
    assert.deepEqual(priceFor(converter, "*"), {
      converter,
      model: "*",
      usdPerPage: "unknown",
      source,
    });
    assert.equal(quote(converter, "*", 3), "unknown");
  }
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

test("provider terms reject unsupported retention values without accepting null as omitted", () => {
  for (const value of ["zero", "other", null]) {
    const error = thrown(() => providerTerms("context-dev", value));
    assert.equal(error.code, "invalid_input");
    assert.deepEqual(error.details, { converter: "context-dev", option: "retention" });
  }
});

test("an Office upload estimates one request without claiming an exact page count", async () => {
  const bytes = readFileSync(new URL("./fixtures/office/report.docx", import.meta.url));
  const mediaType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const input = { mediaType, bytes, hints: {}, depth: 0, limits: defaultLimits };
  assert.deepEqual(await uploadEstimate(input, "jina-reader"), {
    mediaType,
    bytes: bytes.byteLength,
    pages: 1,
    pagesExact: false,
    calls: 1,
    price: "unknown",
  });
});

test("a busy service is asked again: 429 always, 503 only for a request that reads", async () => {
  const input = {
    bytes: new Uint8Array(),
    mediaType: "application/pdf",
    limits: { ...defaultLimits, timeoutMs: 5000 },
  } as unknown as ConverterInput;
  const sent = async (statuses: number[], method: string, wait = "0") => {
    let calls = 0;
    const send = (async () => {
      const status = statuses[calls++] ?? 200;
      return new Response("", { status, headers: { "retry-after": wait } });
    }) as typeof fetch;
    const reply = await hostedFetch(input, send)("https://service.example/", { method });
    return [calls, reply.status];
  };
  assert.deepEqual(await sent([429, 429], "POST"), [3, 200]);
  assert.deepEqual(await sent([503], "POST"), [1, 503]);
  assert.deepEqual(await sent([503], "GET"), [2, 200]);
  assert.deepEqual(await sent([500], "GET"), [1, 500]);
  assert.deepEqual(await sent([429, 429, 429, 429, 429], "POST"), [4, 429]);
  // Waiting as asked would pass the deadline.
  assert.deepEqual(await sent([429], "POST", "60"), [1, 429]);
});
