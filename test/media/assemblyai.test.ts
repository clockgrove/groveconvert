import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, mock, test } from "node:test";
import { type ConvertError, convert, estimate } from "../../src/index.ts";
import {
  type AssemblyAiTranscriberOptions,
  assemblyAiTranscriber,
} from "../../src/media/assemblyai.ts";
import { encodeWav, transcribe, transcriptionConverter } from "../../src/media.ts";

/** Replies copied from the documentation; the refusals are as it words them. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/assemblyai.json", import.meta.url), "utf8"),
);
const keyEnv = "ASSEMBLYAI_TEST_KEY";
const key = "test-key-789";
afterEach(() => {
  delete process.env[keyEnv];
  mock.timers.reset();
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

type Answer = { body: unknown; init?: ResponseInit } | unknown;
const answer = (a: Answer) =>
  a && typeof a === "object" && "body" in a && "init" in a
    ? Response.json((a as { body: unknown }).body, (a as { init?: ResponseInit }).init)
    : Response.json(a);

/** Each request is answered by `upload`, `submit` and then each of `polls` in turn. */
function assembly(
  polls: Answer[],
  options?: Partial<AssemblyAiTranscriberOptions> & { upload?: Answer; submit?: Answer },
) {
  process.env[keyEnv] = key;
  const requests: Request[] = [];
  const bodies: string[] = [];
  const { upload = replies.upload, submit = replies.submitted, ...rest } = options ?? {};
  let polled = 0;
  const transcriber = assemblyAiTranscriber({
    keyEnv,
    fetch: async (url, request) => {
      const made = new Request(url, request);
      requests.push(made);
      bodies.push(await made.clone().text());
      const { pathname } = new URL(made.url);
      if (pathname === "/v2/upload") return answer(upload);
      if (made.method === "POST") return answer(submit);
      return answer(polls[Math.min(polled++, polls.length - 1)]);
    },
    ...rest,
  });
  return { transcriber, requests, bodies };
}

const word = (text: string, start: number, end: number, speaker: string | null) => ({
  text,
  start,
  end,
  speaker,
});
const completed = (words: unknown[], extra = {}) => ({
  ...replies.documented,
  text: null,
  words,
  audio_duration: 9,
  ...extra,
});

test("Chinese words are joined without spaces, as in the reply's text", async () => {
  const words = ["今天", "天气", "很", "好。"].map((w, i) => word(w, i * 500, i * 500 + 400, "A"));
  const { transcriber } = assembly([completed(words, { text: "今天天气很好。" })]);
  const { segments } = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(
    segments.map((s) => s.text),
    ["今天天气很好。"],
  );
});

test("a recording is uploaded, submitted, read back and made into sentences with times", async () => {
  // The documentation cuts its list of words short, so its text is cut to them.
  const said = replies.documented.words.map((w: { text: string }) => w.text).join(" ");
  const { transcriber, requests, bodies } = assembly([{ ...replies.documented, text: said }]);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["assemblyai", "2-assemblyai-stt-3-7-speakers", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.equal(out.language, "en-US");
  assert.equal(out.audioS, replies.documented.audio_duration);
  assert.equal(out.segments[0]?.startS, 0.25);
  assert.equal(out.segments[0]?.speaker, undefined);
  assert.equal(
    out.segments.map((s) => s.text).join(" "),
    replies.documented.words.map((w: { text: string }) => w.text).join(" "),
  );
  assert.deepEqual(
    requests.map((r) => [r.method, r.url]),
    [
      ["POST", "https://api.assemblyai.com/v2/upload"],
      ["POST", "https://api.assemblyai.com/v2/transcript"],
      ["GET", `https://api.assemblyai.com/v2/transcript/${replies.submitted.id}`],
    ],
  );
  for (const r of requests) assert.equal(r.headers.get("authorization"), key);
  assert.equal(requests[0]?.headers.get("content-type"), "application/octet-stream");
  assert.equal(requests[1]?.headers.get("content-type"), "application/json");
  assert.equal(bodies[0]?.length, wav.length);
  assert.deepEqual(JSON.parse(bodies[1] ?? ""), {
    audio_url: replies.upload.upload_url,
    speech_models: ["assemblyai-stt-3-7"],
    speaker_labels: true,
    language_detection: true,
  });
});

test("a language asked for is sent as it is, and voices are numbered as they are first heard", async () => {
  const words = [
    word("Hallo.", 1000, 1500, "B"),
    word("Guten", 2000, 2400, "A"),
    word("Tag.", 2500, 3000, "A"),
  ];
  const { transcriber, bodies } = assembly([completed(words, { language_code: "de" })], {
    speakers: false,
  });
  const out = await transcribe({ bytes: wav }, { transcriber, language: "de-DE" });
  assert.deepEqual(JSON.parse(bodies[1] ?? ""), {
    audio_url: replies.upload.upload_url,
    speech_models: ["assemblyai-stt-3-7"],
    speaker_labels: false,
    language_code: "de",
  });
  assert.equal(transcriber.revision, "2-assemblyai-stt-3-7");
  assert.deepEqual(
    out.segments.map((s) => s.speaker),
    ["Speaker 1", "Speaker 2"],
  );
  assert.deepEqual(out.segments[1], {
    startS: 2,
    endS: 3,
    text: "Guten Tag.",
    speaker: "Speaker 2",
  });
  const one = assembly([completed([word("Hi.", 0, 400, "A")])]);
  const alone = await transcribe({ bytes: wav }, { transcriber: one.transcriber });
  assert.deepEqual(alone.segments, [{ startS: 0, endS: 0.4, text: "Hi." }]);
});

test("a language with no two-letter code, or with a region, keeps its meaning", async () => {
  for (const [asked, sent, heard] of [
    ["yue", "yue", "yue"],
    ["haw", "haw", "haw"],
    ["en-GB", "en_uk", "en_uk"],
    ["pt-BR", "pt", "pt"],
  ]) {
    const { transcriber, bodies } = assembly([completed([], { language_code: heard })]);
    const out = await transcribe({ bytes: wav }, { transcriber, language: asked });
    assert.equal(JSON.parse(bodies[1] ?? "").language_code, sent, asked);
    assert.equal(out.language, heard === "en_uk" ? "en-GB" : heard, asked);
  }
});

test("a transcript still processing is asked for again after 3 seconds", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const { transcriber, requests } = assembly([replies.submitted, replies.documented]);
  const running = transcribe({ bytes: wav }, { transcriber });
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 20 && requests.length < 3; i++) await new Promise((r) => setImmediate(r));
  assert.equal(requests.length, 3);
  mock.timers.tick(2999);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 3);
  mock.timers.tick(1);
  const out = await running;
  assert.equal(requests.length, 4);
  assert.equal(out.audioS, replies.documented.audio_duration);
});

test("a job that does not finish in time is a timeout, naming no key", async () => {
  const { transcriber } = assembly([replies.submitted]);
  await assert.rejects(
    transcribe({ bytes: wav }, { transcriber, timeoutMs: 50 }),
    (e: ConvertError) => {
      assert.deepEqual([e.code, e.details.reason], ["service_failed", "timeout"]);
      assert.equal(e.message, "assemblyai: no reply in 50 ms");
      return true;
    },
  );
});

test("convert names the service, and estimate gives its price without a request", async () => {
  const { transcriber, requests } = assembly([replies.documented]);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual(
    [plan.durationS, plan.calls, plan.price],
    [9, 1, { usd: 0.000575, source: "https://www.assemblyai.com/pricing", read: "2026-12-22" }],
  );
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /^Smoke from hundreds of wildfires/);
  assert.equal(doc.producer.retention, "provider-terms");
  assert.equal(assembly([], { model: "other", speakers: false }).transcriber.price, undefined);
  assert.throws(
    () => assemblyAiTranscriber({ keyEnv, retention: "zero" }),
    (e: ConvertError) => {
      assert.equal(e.code, "invalid_input");
      assert.match(e.message, /no per-request way to keep nothing/);
      return true;
    },
  );
});

test("a missing key, a refused key, a limit and a spent account are told apart", async () => {
  const fail = async (
    polls: Answer[],
    options?: Parameters<typeof assembly>[1],
    timeoutMs?: number,
  ) => {
    const { transcriber, requests } = assembly(polls, options);
    const e = await transcribe(
      { bytes: wav },
      { transcriber, ...(timeoutMs ? { timeoutMs } : {}) },
    ).catch((x) => x);
    return { e, requests };
  };
  const refuse = (body: unknown, status: number, headers?: Record<string, string>) => ({
    body,
    init: { status, ...(headers ? { headers } : {}) },
  });
  const seen = (e: ConvertError) => [e.code, e.details.reason, e.message];

  const missing = assembly([]);
  delete process.env[keyEnv];
  await assert.rejects(transcribe({ bytes: wav }, { transcriber: missing.transcriber }), {
    code: "credential_missing",
  });
  assert.equal(missing.requests.length, 0);

  const refused = await fail([], { upload: refuse(replies.unauthorized, 401) });
  assert.deepEqual(seen(refused.e), [
    "service_failed",
    "credential_rejected",
    `assemblyai: the service refused the key in ${keyEnv} (HTTP 401); ${replies.unauthorized.error}`,
  ]);

  // With less time left than the 7 seconds it names, the service is not asked again.
  const limited = await fail(
    [],
    { upload: refuse(replies.tooManyRequests, 429, { "retry-after": "7" }) },
    5000,
  );
  assert.deepEqual(
    [limited.e.code, limited.e.details.reason, limited.e.details.retryAfterS],
    ["service_failed", "over_quota", 7],
  );
  assert.equal(limited.requests.length, 1);

  const spent = await fail([], { submit: refuse(replies.negativeBalance, 400) });
  assert.deepEqual(seen(spent.e), [
    "service_failed",
    "over_quota",
    `assemblyai: ${replies.negativeBalance.error}`,
  ]);

  const other = await fail([], { submit: refuse(replies.unsupportedLanguage, 400) });
  assert.deepEqual(seen(other.e).slice(0, 2), ["convert_failed", "request_refused"]);

  const large = await fail([replies.tooLarge]);
  assert.deepEqual(seen(large.e), [
    "input_refused",
    "too_large",
    `assemblyai: ${replies.tooLarge.error}`,
  ]);
  const silent = await fail([replies.noAudio]);
  assert.deepEqual(seen(silent.e), [
    "convert_failed",
    "request_refused",
    `assemblyai: ${replies.noAudio.error}`,
  ]);

  const echoed = await fail([{ status: "error", error: `Bad key ${key}` }]);
  assert.equal(echoed.e.message, "assemblyai: Bad key [redacted]");

  const none = await fail([{ status: "completed", words: null }]);
  assert.deepEqual(seen(none.e).slice(0, 2), ["service_failed", "unavailable"]);
});

test("the key is in no error, even when the service echoes it", async () => {
  process.env[keyEnv] = key;
  const echo = { error: `Bad key ${key}` };
  const { transcriber } = assembly([], {
    upload: { body: echo, init: { status: 401 } },
  });
  const e = (await transcribe({ bytes: wav }, { transcriber }).catch((x) => x)) as ConvertError;
  assert.equal(e.code, "service_failed");
  assert.ok(!e.message.includes(key));
  assert.ok(!JSON.stringify(e.details).includes(key));
  assert.match(e.message, /Bad key \[redacted\]/);
});
