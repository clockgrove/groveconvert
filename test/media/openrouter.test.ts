import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, test } from "node:test";
import { type ConvertError, convert, estimate } from "../../src/index.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";
import {
  type OpenRouterTranscriberOptions,
  openRouterTranscriber,
} from "../../src/media/openrouter.ts";

/** Replies copied from the service's documentation. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/openrouter.json", import.meta.url), "utf8"),
);
const keyEnv = "OPENROUTER_TEST_KEY";
const key = "test-key-789";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function router(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<OpenRouterTranscriberOptions>,
) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const transcriber = openRouterTranscriber({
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

test("a recording goes to OpenRouter as a form, and the diarized reply becomes segments", async () => {
  const { transcriber, requests } = router(
    // The documentation cuts its list of words short, so its text is cut to them.
    { ...replies.diarized, text: "Hello there." },
    {},
    { speakers: true },
  );
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["openrouter", "2-openai/whisper-1-speakers", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.deepEqual(out, {
    language: "en",
    audioS: 6.4,
    warnings: [],
    segments: [{ startS: 0, endS: 1.2, text: "Hello there." }],
  });
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://openrouter.ai/api/v1/audio/transcriptions");
  assert.equal(request.method, "POST");
  assert.equal(request.headers.get("authorization"), `Bearer ${key}`);
  const form = await request.formData();
  const { file, "timestamp_granularities[]": _last, ...fields } = Object.fromEntries(form);
  assert.deepEqual(fields, {
    model: "openai/whisper-1",
    response_format: "verbose_json",
    diarize: "true",
    language: "en",
  });
  assert.deepEqual(form.getAll("timestamp_granularities[]"), ["segment", "word"]);
  assert.ok(file instanceof File);
  assert.equal(file.name, "recording.wav");
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), wav);
});

test("without words, the segments are used and their voices are numbered as first heard", async () => {
  const { transcriber, requests } = router(
    { ...replies.diarized, words: undefined, language: "english" },
    {},
    { retention: "zero" },
  );
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out.segments, [
    { startS: 0, endS: 1.2, text: "Hello there.", speaker: "Speaker 1" },
    { startS: 1.5, endS: 3.1, text: "Hi, how are you?", speaker: "Speaker 2" },
  ]);
  assert.equal(out.language, "en");
  const fields = Object.fromEntries(await (requests[0] as Request).formData());
  assert.equal(fields.provider, '{"zdr":true}');
  assert.equal(fields.diarize, undefined);
  assert.equal(fields.language, undefined);
});

test("a reply with only text is one segment, with a warning", async () => {
  const { transcriber } = router(replies.basic);
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    audioS: 9.2,
    segments: [{ startS: 0, endS: 9.2, text: replies.basic.text }],
    warnings: [
      {
        code: "no_timestamps",
        message: "openrouter: the reply has no times, so the text is one segment",
      },
    ],
  });
  const none = router({ usage: {} }).transcriber;
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: none }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["service_failed", "unavailable"]);
    return true;
  });
});

test("words are joined as the reply's text joins them", async () => {
  const said = async (text: string | undefined, words: string[]) => {
    const timed = words.map((word, i) => ({ word, start: i / 2, end: i / 2 + 0.4 }));
    const { transcriber } = router({ text, words: timed, duration: 9 });
    return (await transcribe({ bytes: wav }, { transcriber })).segments.map((s) => s.text);
  };
  assert.deepEqual(await said("今天天气很好。", ["今天", "天气", "很", "好", "。"]), [
    "今天天气很好。",
  ]);
  assert.deepEqual(await said("Hello, world.", ["Hello", ",", " world", "."]), ["Hello, world."]);
  // Whisper's words have no punctuation; the text does, and its sentences are the segments.
  const whisper = `Well, I don't wish to see it any more," observed Phoebe. "It is like the portrait."`;
  const bare = "Well I don't wish to see it any more observed Phoebe It is like the portrait";
  assert.deepEqual(await said(whisper, bare.split(" ")), [
    `Well, I don't wish to see it any more," observed Phoebe.`,
    `"It is like the portrait."`,
  ]);
  // The text wins where a word differs, and nothing of it is lost.
  assert.deepEqual(
    await said("I paid 20 dollars, and left.", [
      "I",
      "paid",
      "twenty",
      "dollars",
      "a",
      "and",
      "left",
    ]),
    ["I paid 20 dollars, and left."],
  );
  assert.deepEqual(await said(undefined, ["so", "it", "goes"]), ["so it goes"]);
  assert.deepEqual(await said("quite another text", ["so", "it", "goes"]), ["so it goes"]);
});

test("a model that refuses times is asked again without them", async () => {
  process.env[keyEnv] = key;
  const refusal = { error: { code: 400, message: "not supported" } };
  const run = (fetches: Response[], speakers = false) => {
    const forms: Promise<FormData>[] = [];
    const transcriber = openRouterTranscriber({
      keyEnv,
      model: "openai/gpt-4o-transcribe",
      speakers,
      fetch: async (url, request) => {
        forms.push(new Request(url, request).formData());
        return fetches.shift() as Response;
      },
    });
    return { forms, out: transcribe({ bytes: wav }, { transcriber }) };
  };
  const no = () => Response.json(refusal, { status: 400 });
  const { forms, out } = run([no(), Response.json(replies.basic)]);
  const { segments, warnings, audioS } = await out;
  assert.equal(audioS, 9.2);
  assert.equal(segments[0]?.text, replies.basic.text);
  assert.deepEqual(
    warnings.map((w) => w.code),
    ["no_timestamps"],
  );
  const second = await (forms[1] as Promise<FormData>);
  assert.equal(second.get("response_format"), "json");
  assert.equal(second.has("timestamp_granularities[]"), false);
  // With no length in the reply, the recording's own header gives it.
  const unsaid = await run([no(), Response.json({ text: "Hello." })]).out;
  assert.deepEqual(unsaid.segments, [{ startS: 0, endS: 9, text: "Hello." }]);
  // Refused twice, or asked for voices, which need times: the refusal stands.
  const twice = run([no(), no()]);
  await assert.rejects(twice.out, { code: "convert_failed" });
  assert.equal(twice.forms.length, 2);
  const voices = run([no()], true);
  await assert.rejects(voices.out, { code: "convert_failed" });
  assert.equal(voices.forms.length, 1);
});

test("the model is required, and retention is checked", () => {
  for (const model of ["", "  ", undefined]) {
    assert.throws(() => openRouterTranscriber({ keyEnv, model: model as string }), {
      code: "invalid_input",
    });
  }
  assert.throws(
    () => openRouterTranscriber({ keyEnv, model: "m/x", retention: "none" as "zero" }),
    { code: "invalid_input" },
  );
});

test("convert names the service, and estimate gives a duration without a request", async () => {
  const { transcriber, requests } = router(replies.diarized);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual([plan.durationS, plan.calls, plan.price], [9, 1, "unknown"]);
  assert.equal(transcriber.price, undefined);
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /Hello there\./);
  assert.equal(doc.producer.retention, "provider-terms");
});

test("a missing key, a refused key, an empty account, a guardrail and a rate limit are told apart", async () => {
  const at = async (reply: unknown, status: number, init: ResponseInit = {}) => {
    const { transcriber } = router(reply, { status, ...init });
    const e: ConvertError = await transcribe(
      { bytes: wav },
      { transcriber, timeoutMs: 1000 },
    ).catch((x) => x);
    assert.ok(!e.message.includes(key));
    assert.ok(!JSON.stringify(e.details).includes(key));
    return e;
  };
  const refused = await at(replies.unauthorized, 401);
  assert.deepEqual(
    [refused.code, refused.details.reason, refused.details.serviceCode, refused.message],
    [
      "service_failed",
      "credential_rejected",
      401,
      `openrouter: the service refused the key in ${keyEnv} (HTTP 401); Missing Authentication header`,
    ],
  );
  const empty = await at(replies.noCredits, 402);
  assert.deepEqual([empty.code, empty.details.reason], ["service_failed", "over_quota"]);
  const blocked = await at(replies.forbidden, 403);
  assert.deepEqual(
    [blocked.code, blocked.details.reason, blocked.message],
    ["convert_failed", "request_refused", `openrouter: ${replies.forbidden.error.message}`],
  );
  const large = await at(replies.tooLarge, 413);
  assert.deepEqual([large.code, large.details.reason], ["input_refused", "too_large"]);
  const limited = await at(replies.rateLimited, 429, { headers: { "retry-after": "7" } });
  assert.deepEqual(
    [limited.code, limited.details.reason, limited.details.retryAfterS],
    ["service_failed", "over_quota", 7],
  );
  const echoed = await at({ error: { code: 401, message: `bad key ${key}` } }, 401);
  assert.match(echoed.message, /bad key \[redacted\]/);

  const { transcriber, requests } = router(replies.diarized);
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), { code: "credential_missing" });
  assert.equal(requests.length, 0);
});

test("a file over 25 MB is refused before it is sent", async () => {
  const { transcriber, requests } = router(replies.diarized);
  const big = { bytes: new Uint8Array(25_000_001) };
  await assert.rejects(transcribe(big, { transcriber }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["input_refused", "too_large"]);
    return true;
  });
  assert.equal(requests.length, 0);
});

test("a language with no two-letter code is sent as its own code, and a region is kept", async () => {
  const { transcriber, requests } = router({ ...replies.diarized, language: "zh-TW" });
  const out = await transcribe({ bytes: wav }, { transcriber, language: "yue" });
  const fields = Object.fromEntries(await (requests[0] as Request).formData());
  assert.equal(fields.language, "yue");
  assert.equal(out.language, "zh-TW");
});
