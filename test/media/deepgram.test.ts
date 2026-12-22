import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { convert, estimate } from "../../src/index.ts";
import {
  type DeepgramTranscriberOptions,
  deepgramTranscriber,
  encodeWav,
  transcribe,
  transcriptionConverter,
} from "../../src/media.ts";

/** Replies copied from the service's documentation; see `_source` in the fixture. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/deepgram.json", import.meta.url), "utf8"),
);
const keyEnv = "DEEPGRAM_TEST_KEY";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function deepgram(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<DeepgramTranscriberOptions>,
) {
  process.env[keyEnv] = "test-key-789";
  const requests: Request[] = [];
  const transcriber = deepgramTranscriber({
    keyEnv,
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return Response.json(reply, init);
    },
    ...options,
  });
  return { transcriber, requests };
}

const heard = (words: [string, number, number, number][], extra = {}) => ({
  metadata: { duration: 9 },
  results: {
    channels: [
      {
        ...extra,
        alternatives: [
          {
            transcript: words.map((w) => w[0]).join(" "),
            words: words.map(([word, start, end, speaker]) => ({ word, start, end, speaker })),
          },
        ],
      },
    ],
  },
});

test("a recording goes to Deepgram as it is, and comes back as a sentence with times", async () => {
  const { transcriber, requests } = deepgram(replies.documented);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["deepgram", "1-nova-3-speakers", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en-US",
    audioS: 25.933313,
    warnings: [],
    segments: [
      { startS: 0.08, endS: 0.32, text: "Yeah." },
      { startS: 0.32, endS: 2.4, text: "As as much as, it's worth celebrating." },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.method, "POST");
  assert.equal(
    request.url,
    "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&diarize_model=latest&language=en-US",
  );
  assert.equal(request.headers.get("authorization"), "Token test-key-789");
  assert.equal(request.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(new Uint8Array(await request.arrayBuffer()), wav);
});

test("voices are numbered as they are first heard, and a language is detected when none is given", async () => {
  const two = heard(
    [
      ["hallo", 1, 1.5, 4],
      ["guten", 2, 2.4, 2],
      ["tag", 2.5, 3, 2],
    ],
    { detected_language: "de" },
  );
  const { transcriber, requests } = deepgram(two);
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    language: "de",
    audioS: 9,
    warnings: [],
    segments: [
      { startS: 1, endS: 1.5, text: "hallo", speaker: "Speaker 1" },
      { startS: 2, endS: 3, text: "guten tag", speaker: "Speaker 2" },
    ],
  });
  assert.equal(
    requests[0]?.url,
    "https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&diarize_model=latest&detect_language=true",
  );
  const one = deepgram(heard([["hi", 0, 0.5, 0]])).transcriber;
  assert.equal(
    (await transcribe({ bytes: wav }, { transcriber: one })).segments[0]?.speaker,
    undefined,
  );
});

test("zero retention opts out of model improvement and gives no price", async () => {
  const { transcriber, requests } = deepgram(replies.documented, {}, { retention: "zero" });
  assert.equal(transcriber.retention, "zero");
  assert.equal(transcriber.price, undefined);
  await transcribe({ bytes: wav }, { transcriber });
  assert.match(requests[0]?.url ?? "", /&detect_language=true&mip_opt_out=true$/);
  assert.throws(() => deepgramTranscriber({ keyEnv, retention: "none" as "zero" }), {
    code: "invalid_input",
  });
});

test("convert names the service, and estimate gives its price without a request", async () => {
  const { transcriber, requests } = deepgram(replies.documented);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual(
    [plan.durationS, plan.calls, plan.price],
    [9, 1, { usd: 0.000645, source: "https://deepgram.com/pricing", read: "2026-12-22" }],
  );
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
});

test("a bad key, a spent account, a model without access and a damaged file are told apart", async () => {
  const at = async (reply: unknown, status: number) => {
    const { transcriber } = deepgram(reply, { status });
    const e = await transcribe({ bytes: wav }, { transcriber }).catch((x) => x);
    return [e.code, e.details.reason, e.details.serviceCode];
  };
  assert.deepEqual(await at(replies.invalidAuth, 401), [
    "service_failed",
    "credential_rejected",
    "INVALID_AUTH",
  ]);
  assert.deepEqual(await at(replies.noPayment, 402), [
    "service_failed",
    "over_quota",
    "ASR_PAYMENT_REQUIRED",
  ]);
  assert.deepEqual(await at(replies.noModel, 403), [
    "convert_failed",
    "request_refused",
    "INSUFFICIENT_PERMISSIONS",
  ]);
  assert.deepEqual(await at(replies.corrupt, 400), [
    "convert_failed",
    "request_refused",
    "Bad Request",
  ]);
  assert.deepEqual((await at({ results: { channels: [] } }, 200)).slice(0, 2), [
    "service_failed",
    "unavailable",
  ]);
  const { transcriber, requests } = deepgram({});
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), {
    code: "credential_missing",
  });
  assert.equal(requests.length, 0);
});

test("the key is in no error", async () => {
  const echo = { err_code: "INVALID_AUTH", err_msg: "Invalid credentials: test-key-789" };
  const { transcriber } = deepgram(echo, { status: 401 });
  const e = await transcribe({ bytes: wav }, { transcriber }).catch((x) => x);
  assert.equal(e.code, "service_failed");
  assert.ok(!e.message.includes("test-key-789"));
  assert.ok(!JSON.stringify(e.details).includes("test-key-789"));
});

test("text without words is one segment, with a warning", async () => {
  const { transcriber } = deepgram({
    metadata: { duration: 9 },
    results: { channels: [{ alternatives: [{ transcript: " Hello there. " }] }] },
  });
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out.segments, [{ startS: 0, endS: 9, text: "Hello there." }]);
  assert.deepEqual(
    out.warnings.map((w) => w.code),
    ["no_timestamps"],
  );
});
