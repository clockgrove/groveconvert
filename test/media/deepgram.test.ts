import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { convert, estimate } from "../../src/index.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";
import { type DeepgramTranscriberOptions, deepgramTranscriber } from "../../src/media/deepgram.ts";

/** Replies copied from the service's documentation; see `_source`. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/deepgram.json", import.meta.url), "utf8"),
);
const keyEnv = "DEEPGRAM_TEST_KEY";
const key = "test-key-789";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function deepgram(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<DeepgramTranscriberOptions>,
) {
  process.env[keyEnv] = key;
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

test("a recording goes to Deepgram as it is, and comes back with times and language", async () => {
  const { transcriber, requests } = deepgram(replies.documented);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["deepgram", "1-nova-3-speakers", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 25.933313,
    warnings: [],
    segments: [
      { startS: 0.08, endS: 0.32, text: "Yeah." },
      { startS: 0.32, endS: 0.79999995, text: "As" },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.method, "POST");
  const url = new URL(request.url);
  assert.equal(url.origin + url.pathname, "https://api.deepgram.com/v1/listen");
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    model: "nova-3",
    smart_format: "true",
    diarize_model: "latest",
    language: "en",
  });
  assert.equal(request.headers.get("authorization"), `Token ${key}`);
  assert.deepEqual(new Uint8Array(await request.arrayBuffer()), wav);
});

test("voices are numbered as they are first heard, and one voice is not named", async () => {
  const words = [
    { word: "hello", punctuated_word: "Hello.", start: 1, end: 1.5, speaker: 4 },
    { word: "good", punctuated_word: "Good", start: 2, end: 2.4, speaker: 2 },
    { word: "day", punctuated_word: "day", start: 2.5, end: 3, speaker: 2 },
  ];
  const reply = (list: unknown[]) => ({
    metadata: { duration: 9 },
    results: { channels: [{ detected_language: "de", alternatives: [{ words: list }] }] },
  });
  const { transcriber, requests } = deepgram(reply(words), {}, { retention: "zero" });
  assert.deepEqual(await transcribe({ bytes: wav }, { transcriber }), {
    language: "de",
    audioS: 9,
    warnings: [],
    segments: [
      { startS: 1, endS: 1.5, text: "Hello.", speaker: "Speaker 1" },
      { startS: 2, endS: 3, text: "Good day", speaker: "Speaker 2" },
    ],
  });
  const query = new URL(requests[0]?.url ?? "").searchParams;
  assert.deepEqual(
    [query.get("mip_opt_out"), query.get("detect_language"), query.get("language")],
    ["true", "true", null],
  );
  const one = deepgram(reply(words.slice(1))).transcriber;
  const { segments } = await transcribe({ bytes: wav }, { transcriber: one });
  assert.deepEqual(segments, [{ startS: 2, endS: 3, text: "Good day" }]);

  const plain = deepgram(replies.diarized, {}, { speakers: false });
  await transcribe({ bytes: wav }, { transcriber: plain.transcriber });
  assert.equal(new URL(plain.requests[0]?.url ?? "").searchParams.has("diarize_model"), false);
  assert.equal(plain.transcriber.revision, "1-nova-3");
  assert.throws(() => deepgramTranscriber({ keyEnv, retention: "none" as "zero" }), {
    code: "invalid_input",
  });
});

test("convert names the service, and estimate gives its duration without a request", async () => {
  const { transcriber, requests } = deepgram(replies.documented);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual([plan.durationS, plan.calls, plan.price], [9, 1, "unknown"]);
  assert.equal(transcriber.price, undefined);
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /^Yeah\.\n\nAs/);
  assert.equal(doc.producer.retention, "provider-terms");
});

test("a missing key, a refused key, a spent account, a rate limit and a large file are told apart", async () => {
  const at = async (reply: unknown, status: number, headers?: Record<string, string>) => {
    const { transcriber } = deepgram(reply, { status, ...(headers ? { headers } : {}) });
    const e = await transcribe({ bytes: wav }, { transcriber, timeoutMs: 1000 }).catch((x) => x);
    assert.ok(!e.message.includes(key));
    assert.ok(!JSON.stringify(e.details).includes(key));
    return e;
  };
  const summary = (e: { code: string; details: Record<string, unknown> }) => [
    e.code,
    e.details.reason,
    e.details.serviceCode,
  ];
  const refused = await at(replies.invalidAuth, 401);
  assert.deepEqual(summary(refused), ["service_failed", "credential_rejected", "INVALID_AUTH"]);
  assert.match(refused.message, /Invalid credentials\./);
  assert.deepEqual(summary(await at(replies.modelNotAllowed, 403)).slice(0, 2), [
    "service_failed",
    "credential_rejected",
  ]);
  assert.deepEqual(summary(await at(replies.noCredits, 402)), [
    "service_failed",
    "over_quota",
    "ASR_PAYMENT_REQUIRED",
  ]);
  const limited = await at(replies.tooManyRequests, 429, { "retry-after": "7" });
  assert.deepEqual([limited.details.reason, limited.details.retryAfterS], ["over_quota", 7]);
  assert.deepEqual(summary(await at(replies.tooLarge, 413)), [
    "input_refused",
    "too_large",
    "PAYLOAD_TOO_LARGE",
  ]);
  const echoed = await at({ err_code: "X", err_msg: `bad key ${key}` }, 401);
  assert.ok(!echoed.message.includes(key));

  delete process.env[keyEnv];
  const silent = deepgramTranscriber({ keyEnv });
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: silent }), {
    code: "credential_missing",
  });
  assert.deepEqual(summary(await at({ results: { channels: [] } }, 200)).slice(0, 2), [
    "service_failed",
    "unavailable",
  ]);
});
