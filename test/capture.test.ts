import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { type CaptureOptions, contextDevCapture } from "../src/capture.ts";
import { ConvertError, convert } from "../src/index.ts";

/** Replies of the service from December 2026, cut to the fields that are read; the page's picture is a stand-in. */
const replies = JSON.parse(
  readFileSync(new URL("./fixtures/hosted/context-capture.json", import.meta.url), "utf8"),
);
const keyEnv = "CONTEXT_DEV_CAPTURE_TEST_KEY";
afterEach(() => {
  delete process.env[keyEnv];
});

function service(reply: unknown, init?: ResponseInit) {
  process.env[keyEnv] = "test-key-123";
  const requests: Request[] = [];
  const pages = contextDevCapture({
    keyEnv,
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return typeof reply === "string" ? new Response(reply, init) : Response.json(reply, init);
    },
  });
  return { pages, requests };
}

async function failure(
  reply: unknown,
  init?: ResponseInit,
  url = "https://example.com/",
  options?: CaptureOptions,
) {
  const { pages, requests } = service(reply, init);
  const error = await pages.capture(url, options).then(
    () => assert.fail("it did not fail"),
    (e: unknown) => e,
  );
  assert.ok(error instanceof ConvertError);
  return { code: error.code, message: error.message, details: error.details, requests };
}

test("a page comes back as HTML that converts, with its picture and what it cost", async () => {
  const { pages, requests } = service(replies.page);
  assert.deepEqual(
    [pages.id, pages.leavesMachine, pages.paid, pages.retention, pages.price],
    ["context-dev", true, true, "provider-terms", "unknown"],
  );
  const page = await pages.capture("https://example.com/#more", {
    picture: "page",
    viewport: { width: 900, height: 700 },
    maxAgeS: 60,
    country: "DE",
    timeoutMs: 9000,
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://api.context.dev/v1/web/scrape");
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.get("authorization"), "Bearer test-key-123");
  assert.deepEqual(await request.json(), {
    url: "https://example.com/#more",
    formats: { html: true, bytes: true, screenshot: true },
    screenshotParams: { area: "fullPage", format: "png" },
    sharedParams: { viewport: { width: 900, height: 700 }, country: "de" },
    maxAgeMs: 60_000,
    timeoutOpts: { milliseconds: 9000, behavior: "fail" },
  });
  // The part after # is kept, though no server sees it.
  assert.equal(page.url, "https://example.com/#more");
  assert.deepEqual(page.hints, { mediaType: "text/html", encoding: "utf-8", url: page.url });
  assert.equal(page.title, "Example Domain");
  assert.equal(page.credits, 1);
  assert.deepEqual(page.warnings, []);
  assert.deepEqual(Buffer.from(page.picture ?? []).subarray(1, 4), Buffer.from("PNG"));
  const doc = await convert(page.bytes, { hints: page.hints });
  assert.match(doc.markdown, /^This domain is for use in documentation examples/);
});

test("a file comes back as it is, not as the page the service makes of it", async () => {
  const { pages, requests } = service(replies.pdf);
  const file = await pages.capture("https://example.com/dummy.pdf");
  assert.deepEqual(await requests[0]?.json(), {
    url: "https://example.com/dummy.pdf",
    formats: { html: true, bytes: true },
    sharedParams: { viewport: { width: 1280, height: 800 } },
    maxAgeMs: 0,
    timeoutOpts: { milliseconds: 120_000, behavior: "fail" },
  });
  assert.equal(file.hints.mediaType, "application/pdf");
  assert.equal(file.picture, undefined);
  const doc = await convert(file.bytes, { hints: file.hints });
  assert.match(doc.markdown, /Dummy PDF file/);

  const lost = { ...replies.pdf, bytes: { success: false, message: "no bytes" } };
  assert.equal((await failure(lost)).code, "service_failed");
});

test("the page's own encoding does not matter: the bytes are UTF-8", async () => {
  const html = '<html><head><meta charset="iso-8859-1"></head><body><p>é €</p></body></html>';
  const { pages } = service({ url: "https://example.com/", html: { success: true, data: html } });
  const page = await pages.capture("https://example.com/");
  assert.equal((await convert(page.bytes, { hints: page.hints })).markdown, "é €\n");
});

test("a picture that failed is a warning", async () => {
  const shot = { success: false, data: null, message: "It did not load for test-key-123" };
  const { pages } = service({ ...replies.page, screenshot: shot });
  const page = await pages.capture("https://example.com/", { picture: "screen" });
  assert.equal(page.picture, undefined);
  assert.deepEqual(page.warnings, [
    { code: "picture_failed", message: "It did not load for [redacted]" },
  ]);
  const failed = await failure({ html: { ...shot, error_code: "NOT_FOUND" } });
  assert.equal(failed.message, "It did not load for [redacted]");
});

test("the page's faults and the service's are told apart", async () => {
  const at = async (reply: unknown, init?: ResponseInit, options?: CaptureOptions) => {
    const { code, details } = await failure(reply, init, undefined, options);
    assert.equal(details.service, "context-dev");
    const { reason, status, credits, retryAfterS } = details;
    return [code, reason, status, credits, retryAfterS];
  };
  const no = undefined;
  assert.deepEqual(await at(replies.notFound), ["page_failed", "not_found", 404, 1, no]);
  assert.deepEqual(await at(replies.blockedWithPicture), ["page_failed", "blocked", no, 1, no]);
  assert.deepEqual(await at(replies.noHost), ["page_failed", "no_such_host", no, 0, no]);
  assert.deepEqual(await at(replies.timeout), ["service_failed", "timeout", no, 0, no]);
  assert.deepEqual(await at(replies.badCountry, { status: 400 }), [
    "invalid_input",
    no,
    400,
    0,
    no,
  ]);
  assert.deepEqual(
    await at(
      { message: "Slow down" },
      { status: 429, headers: { "retry-after": "7" } },
      { timeoutMs: 1000 },
    ),
    ["service_failed", "over_quota", 429, no, 7],
  );
  assert.deepEqual(await at("<h1>Bad gateway</h1>", { status: 502 }), [
    ...["service_failed", "unavailable", 502, no, no],
  ]);
  assert.deepEqual(await at({}), ["service_failed", "unavailable", 200, no, no]);
  const { requests } = service(replies.page);
  const busy = contextDevCapture({
    keyEnv,
    fetch: async (url, init) =>
      requests.push(new Request(url, init)) < 3
        ? Response.json({}, { status: 429, headers: { "retry-after": "0" } })
        : Response.json(replies.page),
  });
  assert.equal((await busy.capture("https://example.com/")).title, "Example Domain");
  assert.equal(requests.length, 3);
  const key = await failure({ message: "test-key-123 is wrong" }, { status: 401 });
  assert.equal(key.details.reason, "credential_rejected");
  assert.match(key.message, new RegExp(keyEnv));
  const echoed = await failure({ message: "test-key-123 failed" }, { status: 500 });
  assert.doesNotMatch(echoed.message, /test-key/);
  const large = await failure(replies.page, {}, "https://example.com/", { maxBytes: 10 });
  assert.deepEqual([large.code, large.details.reason], ["page_failed", "too_large"]);
  const file = await failure(replies.pdf, {}, "https://example.com/", { maxBytes: 13_000 });
  assert.deepEqual([file.details.reason, file.details.bytes], ["too_large", 13_264]);
});

test("a reply far over the limit is not read to its end", async () => {
  process.env[keyEnv] = "test-key-123";
  let sent = 0;
  const pages = contextDevCapture({
    keyEnv,
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull(stream) {
            sent += 2 ** 16;
            stream.enqueue(new Uint8Array(2 ** 16).fill(32));
          },
        }),
      ),
  });
  await assert.rejects(pages.capture("https://example.com/", { maxBytes: 1000 }), {
    code: "page_failed",
    details: { service: "context-dev", reason: "too_large" },
  });
  assert.ok(sent < 2 ** 21, `${sent} bytes were read`);
});

test("a private address, or one with a password, is not sent", async () => {
  for (const url of [
    "example.com",
    "file:///etc/passwd",
    "https://user:secret@example.com/",
    "http://localhost:3000/",
    "http://intranet/",
    "http://printer.local./",
    "http://127.1/",
    "http://10.0.0.8/",
    "http://169.254.169.254/latest",
    "http://[::1]/",
    "http://[::ffff:192.168.0.1]/",
    "http://[fd00::1]/",
  ]) {
    const { code, details, message, requests } = await failure(replies.page, {}, url);
    assert.deepEqual([code, details.option, requests.length], ["invalid_input", "url", 0], url);
    assert.doesNotMatch(message, /secret/);
  }
  for (const options of [
    { picture: "all" as "page" },
    { viewport: { width: 0, height: 800 } },
    { maxAgeS: -1 },
    { country: "Germany" },
    { timeoutMs: 1.5 },
  ]) {
    const bad = await failure(replies.page, {}, "https://example.com/", options);
    assert.deepEqual([bad.code, bad.requests.length], ["invalid_input", 0]);
  }
});

test("without a key nothing is sent, and a caller can stop a call", async () => {
  const { pages, requests } = service(replies.page);
  await assert.rejects(pages.capture("https://example.com/", { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  delete process.env[keyEnv];
  await assert.rejects(pages.capture("https://example.com/"), {
    code: "credential_missing",
    details: { converter: "context-dev", keyEnv },
  });
  assert.equal(requests.length, 0);
  assert.throws(() => contextDevCapture({ keyEnv, retention: "zero" }), { code: "invalid_input" });
});
