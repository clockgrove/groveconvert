import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { type ConvertError, convert, estimate } from "../../src/index.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";
import {
  type CloudflareAiGatewayTranscriberOptions,
  cloudflareAiGatewayTranscriber,
} from "../../src/media/cloudflare.ts";

/** Replies copied from the service's documentation and schemas; the `Live` ones from the service itself, shortened. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/cloudflare-ai-gateway.json", import.meta.url), "utf8"),
);
const keyEnv = "CLOUDFLARE_TEST_TOKEN";
const key = "test-token-789";
const accountId = "abc123";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });
const scribe = "elevenlabs/scribe-v3";
const grok = "xai/grok-stt";
const whisper = "@cf/openai/whisper-large-v3-turbo";

function gateway(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<CloudflareAiGatewayTranscriberOptions>,
) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const transcriber = cloudflareAiGatewayTranscriber({
    keyEnv,
    accountId,
    model: scribe,
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return Response.json(reply, init);
    },
    ...options,
  });
  return { transcriber, requests };
}

const optionError = (option: string) => (e: ConvertError) => {
  assert.equal(e.code, "invalid_input");
  assert.deepEqual(e.details, { converter: "cloudflare-ai-gateway", option });
  return true;
};

const dataUri = `data:audio/wav;base64,${Buffer.from(wav).toString("base64")}`;

test("a recording goes to Scribe as a data URI, and the reply becomes segments with speakers", async () => {
  const { transcriber, requests } = gateway(replies.scribe, {}, { speakers: true });
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["cloudflare-ai-gateway", `1-${scribe}-speakers`, true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 9.5,
    warnings: [],
    segments: [
      { startS: 2.42, endS: 2.9, text: "Okay, I'm here.", speaker: "Speaker 1" },
      { startS: 3.3, endS: 3.9, text: "Hi, there.", speaker: "Speaker 2" },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run`);
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
  assert.equal(request.headers.get("content-type"), "application/json");
  assert.equal(request.headers.get("cf-aig-collect-log"), "false");
  assert.equal(request.headers.get("cf-aig-gateway-id"), "default");
  assert.deepEqual(await request.json(), {
    model: scribe,
    input: { file: dataUri, diarize: true, language_code: "en" },
  });
});

test("Grok takes no language, and its words become segments with a speaker as first heard", async () => {
  const { transcriber, requests } = gateway(
    replies.grok,
    {},
    { model: grok, speakers: true, gateway: "my-gw_1" },
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 6.4,
    warnings: [],
    segments: [
      { startS: 0, endS: 1.2, text: "Hello there.", speaker: "Speaker 1" },
      { startS: 1.5, endS: 3.1, text: "Hi, how are you?", speaker: "Speaker 2" },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.headers.get("cf-aig-gateway-id"), "my-gw_1");
  assert.deepEqual(await request.json(), {
    model: grok,
    input: { file: dataUri, diarize: true },
  });
});

test("a live reply, whose result has an envelope of its own, is read", async () => {
  for (const [model, reply] of [
    [scribe, replies.scribeLive],
    [grok, replies.grokLive],
  ]) {
    const { transcriber } = gateway(reply, {}, { model, speakers: true });
    const { segments, language, warnings } = await transcribe({ bytes: wav }, { transcriber });
    assert.equal(
      segments.map((s) => s.text.replaceAll('"', "")).join(" "),
      "Well, I don't wish to see",
    );
    // One voice alone gets no name.
    assert.deepEqual([segments[0]?.speaker, language, warnings], [undefined, "en", []]);
  }
  const failed = { success: true, result: { state: "Failed", result: null } };
  const { transcriber } = gateway(failed);
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), {
    message: "cloudflare-ai-gateway: the service did not complete the request",
  });
});

test("Whisper takes base64 audio, keeps its segments, and zero retention still turns logging off", async () => {
  const { transcriber, requests } = gateway(
    replies.whisper,
    {},
    { model: whisper, retention: "zero" },
  );
  assert.equal(transcriber.retention, "zero");
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 6.4,
    warnings: [],
    segments: [
      { startS: 0, endS: 1.2, text: "Hello there." },
      { startS: 1.5, endS: 3.1, text: "Hi, how are you?" },
    ],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.headers.get("cf-aig-collect-log"), "false");
  assert.equal(request.headers.get("cf-aig-skip-cache"), "true");
  assert.deepEqual(await request.json(), {
    model: whisper,
    input: { audio: Buffer.from(wav).toString("base64"), language: "en" },
  });
});

test("a reply with only text is one segment, with a warning", async () => {
  const { transcriber } = gateway(replies.textOnly, {}, { model: whisper });
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    audioS: 0,
    segments: [{ startS: 0, endS: 0, text: "Hello there. Hi, how are you?" }],
    warnings: [
      {
        code: "no_timestamps",
        message: "cloudflare-ai-gateway: the reply has no times, so the text is one segment",
      },
    ],
  });
  const none = gateway({ result: {} }).transcriber;
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: none }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["service_failed", "unavailable"]);
    return true;
  });
  const incomplete = gateway({ state: "Failed", result: null }).transcriber;
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: incomplete }), {
    code: "service_failed",
  });
  const unsuccessful = gateway({ success: false, errors: [{ message: "No" }] }).transcriber;
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: unsuccessful }), {
    code: "service_failed",
    message: "cloudflare-ai-gateway: No",
  });
  const echoed = gateway({ success: false, errors: [{ message: `bad token ${key}` }] });
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: echoed.transcriber }), {
    message: "cloudflare-ai-gateway: bad token [redacted]",
  });
  const silent = gateway({ result: { text: "", segments: [] } }, {}, { model: whisper });
  assert.deepEqual(await transcribe({ bytes: wav }, { transcriber: silent.transcriber }), {
    audioS: 0,
    segments: [],
    warnings: [],
  });
});

test("the options are checked at construction, with no request", () => {
  const make = (more: Partial<CloudflareAiGatewayTranscriberOptions>) => () =>
    cloudflareAiGatewayTranscriber({ keyEnv, accountId, model: scribe, ...more });
  for (const model of ["", "  ", undefined]) {
    assert.throws(make({ model: model as string }), { code: "invalid_input" });
  }
  assert.throws(make({ accountId: "a/b" }), optionError("accountId"));
  assert.throws(make({ gateway: "a b" }), optionError("gateway"));
  assert.throws(make({ retention: "none" as "zero" }), { code: "invalid_input" });
  assert.throws(make({ model: "openai/gpt-4o-transcribe" }), {
    code: "invalid_input",
    message: `cloudflare-ai-gateway does not take openai/gpt-4o-transcribe: its reply gives no times. It takes ${scribe}, ${grok} and ${whisper}`,
  });
  assert.throws(make({ model: "acme/unknown" }), /its schema is not known to give times/);
  for (const model of [scribe, grok]) {
    assert.throws(make({ model, retention: "zero" }), (e: ConvertError) => {
      assert.equal(e.code, "invalid_input");
      assert.equal(e.details.option, "retention");
      assert.match(e.message, /cannot promise zero retention for/);
      assert.match(e.message, /@cf\/openai\/whisper-large-v3-turbo/);
      return true;
    });
  }
  assert.throws(make({ model: whisper, speakers: true }), optionError("speakers"));
  assert.doesNotThrow(make({ model: whisper, retention: "zero" }));
});

test("convert names the service, and estimate gives a duration without a request", async () => {
  const { transcriber, requests } = gateway(replies.scribe);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.equal(plan.durationS, 9);
  assert.equal(plan.calls, 1);
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /Okay, I'm here\./);
  assert.equal(doc.producer.retention, "provider-terms");
});

test("a missing key, a refused key and a rate limit are told apart, and the key stays out", async () => {
  const at = async (reply: unknown, status: number, init: ResponseInit = {}) => {
    const { transcriber } = gateway(reply, { status, ...init });
    const e: ConvertError = await transcribe(
      { bytes: wav },
      { transcriber, timeoutMs: 1000 },
    ).catch((x) => x);
    assert.ok(!e.message.includes(key));
    assert.ok(!JSON.stringify(e.details).includes(key));
    return e;
  };
  const refused = await at(replies.error, 401);
  assert.deepEqual(
    [refused.code, refused.details.reason, refused.details.serviceCode, refused.message],
    [
      "service_failed",
      "credential_rejected",
      10000,
      `cloudflare-ai-gateway: the service refused the key in ${keyEnv} (HTTP 401); Authentication error`,
    ],
  );
  const limited = await at(replies.error, 429, { headers: { "retry-after": "7" } });
  assert.deepEqual(
    [limited.code, limited.details.reason, limited.details.retryAfterS],
    ["service_failed", "over_quota", 7],
  );
  const echoed = await at(
    { success: false, errors: [{ code: 10000, message: `bad token ${key}` }] },
    401,
  );
  assert.match(echoed.message, /bad token \[redacted\]/);

  const { transcriber, requests } = gateway(replies.scribe);
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), { code: "credential_missing" });
  assert.equal(requests.length, 0);
});

test("a file over the data URI limit is refused before it is sent", async () => {
  const { transcriber, requests } = gateway(replies.scribe);
  const big = { bytes: new Uint8Array(18_749_925 + 1) };
  await assert.rejects(transcribe(big, { transcriber }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["input_refused", "too_large"]);
    assert.equal(e.details.maxFileBytes, 18_749_925);
    return true;
  });
  assert.equal(requests.length, 0);
});
