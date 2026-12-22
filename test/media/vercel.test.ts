import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { convert, estimate } from "../../src/index.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";
import { type VercelTranscriberOptions, vercelTranscriber } from "../../src/media/vercel.ts";

const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/vercel.json", import.meta.url), "utf8"),
);
const keyEnv = "VERCEL_TEST_KEY";
const key = "test-key-789";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function gateway(reply: unknown, init?: ResponseInit, options?: Partial<VercelTranscriberOptions>) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const transcriber = vercelTranscriber({
    keyEnv,
    model: "openai/whisper-1",
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return Response.json(reply, init);
    },
    ...options,
  });
  return { transcriber, requests };
}

test("a recording goes to the gateway as base64 and the times come from its segments", async () => {
  const { transcriber, requests } = gateway(replies.fromSchema);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["vercel-ai-gateway", "1-openai/whisper-1", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 4.2,
    warnings: [],
    segments: [
      { startS: 0.2, endS: 1.9, text: "Welcome to the meeting." },
      { startS: 2.4, endS: 4.1, text: "Let's get started." },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://ai-gateway.vercel.sh/v4/ai/transcription-model");
  assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
  assert.equal(request.headers.get("ai-gateway-protocol-version"), "0.0.1");
  assert.equal(request.headers.get("ai-transcription-model-specification-version"), "4");
  assert.equal(request.headers.get("ai-model-id"), "openai/whisper-1");
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.deepEqual(await request.json(), {
    audio: Buffer.from(wav).toString("base64"),
    mediaType: "audio/wav",
  });
});

test("a reply with no times is one segment with a warning, and words make sentences", async () => {
  const { transcriber } = gateway(replies.documented);
  assert.deepEqual(await transcribe({ bytes: wav }, { transcriber }), {
    language: "en",
    audioS: 4.2,
    segments: [{ startS: 0, endS: 4.2, text: replies.documented.text }],
    warnings: [
      {
        code: "no_timestamps",
        message:
          "vercel-ai-gateway: the model gave no times, so the transcript is one segment for the whole recording.",
      },
    ],
  });
  const words = gateway(replies.fromSchemaWords).transcriber;
  assert.deepEqual(await transcribe({ bytes: wav }, { transcriber: words }), {
    language: "en",
    audioS: 3,
    warnings: [],
    segments: [
      { startS: 0, endS: 1, text: "Hello there." },
      { startS: 2, endS: 3, text: "Good day." },
    ],
  });
});

test("zero retention is asked for in providerOptions, and a model is required", async () => {
  const { transcriber, requests } = gateway(replies.fromSchema, {}, { retention: "zero" });
  assert.equal(transcriber.retention, "zero");
  await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(
    ((await requests[0]?.json()) as { providerOptions: unknown } | undefined)?.providerOptions,
    {
      gateway: { zeroDataRetention: true },
    },
  );
  assert.throws(() => vercelTranscriber({ keyEnv, model: "x", retention: "none" as "zero" }), {
    code: "invalid_input",
  });
  for (const model of ["", "  ", undefined as unknown as string]) {
    assert.throws(() => vercelTranscriber({ keyEnv, model }), { code: "invalid_input" });
  }
});

test("convert names the service, and estimate gives no price without a request", async () => {
  const { transcriber, requests } = gateway(replies.fromSchema);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual([plan.durationS, plan.calls, plan.price], [9, 1, "unknown"]);
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /Welcome to the meeting\./);
  assert.equal(transcriber.price, undefined);
});

test("a missing key, a refused key, a spent account and a rate limit are told apart", async () => {
  const at = async (reply: unknown, status: number, headers?: Record<string, string>) => {
    const { transcriber } = gateway(reply, { status, ...(headers ? { headers } : {}) });
    const e = await transcribe({ bytes: wav }, { transcriber, timeoutMs: 1000 }).catch((x) => x);
    return e;
  };
  const refused = await at(replies.invalidRequest, 401);
  assert.deepEqual(
    [refused.code, refused.details.reason, refused.details.serviceCode],
    ["service_failed", "credential_rejected", "invalid_request_error"],
  );
  const limited = await at(replies.rateLimited, 429, { "retry-after": "7" });
  assert.deepEqual(
    [
      limited.code,
      limited.details.reason,
      limited.details.retryAfterS,
      limited.details.serviceCode,
    ],
    ["service_failed", "over_quota", 7, "rate_limit_exceeded"],
  );
  for (const reply of [replies.noCredit, replies.budget]) {
    const e = await at(reply, 402);
    assert.deepEqual([e.code, e.details.reason], ["service_failed", "over_quota"]);
    assert.equal(e.details.serviceCode, reply.error.type);
  }
  const unverified = await at(replies.unverified, 403);
  assert.deepEqual(
    [unverified.code, unverified.details.reason, unverified.message],
    ["convert_failed", "request_refused", "vercel-ai-gateway: Customer verification required"],
  );
  const big = await at(replies.tooLarge, 413);
  assert.deepEqual([big.code, big.details.reason], ["input_refused", "too_large"]);
  const none = await at({ segments: [] }, 200);
  assert.deepEqual([none.code, none.details.reason], ["service_failed", "unavailable"]);

  const { transcriber } = gateway(replies.fromSchema);
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), { code: "credential_missing" });
});

test("the key appears in no error, even when the service echoes it", async () => {
  for (const status of [401, 402, 403, 413, 429, 500]) {
    const echo = { error: { message: `bad key ${key}`, type: `t-${key}` } };
    const { transcriber } = gateway(echo, { status });
    const e = await transcribe({ bytes: wav }, { transcriber, timeoutMs: 1000 }).catch((x) => x);
    assert.ok(e.code);
    assert.ok(!e.message.includes(key), e.message);
    assert.ok(e.message.includes("[redacted]") || status === 500);
  }
});
