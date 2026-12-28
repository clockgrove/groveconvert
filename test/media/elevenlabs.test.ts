import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { type ConvertError, convert, estimate, memoryCache } from "../../src/index.ts";
import {
  type ElevenLabsTranscriberOptions,
  elevenLabsTranscriber,
  encodeWav,
  serviceTranscriber,
  speechSegments,
  transcribe,
  transcriptionConverter,
} from "../../src/media.ts";
import { scribeWords, speakerNames } from "../../src/media/service.ts";
import { ffmpeg, skip } from "../support/media.ts";

/** `documented` is the reply shown in the service's guide; the refusals are what it answered in December 2026. */
const replies = JSON.parse(
  readFileSync(new URL("../fixtures/hosted/elevenlabs.json", import.meta.url), "utf8"),
);
const keyEnv = "ELEVENLABS_TEST_KEY";
afterEach(() => {
  delete process.env[keyEnv];
});
const wav = encodeWav({ samples: new Float32Array(16000 * 9), sampleRate: 16000 });

function scribe(
  reply: unknown,
  init?: ResponseInit,
  options?: Partial<ElevenLabsTranscriberOptions>,
) {
  process.env[keyEnv] = "test-key-789";
  const requests: Request[] = [];
  const transcriber = elevenLabsTranscriber({
    keyEnv,
    fetch: async (url, request) => {
      requests.push(new Request(url, request));
      return Response.json(reply, init);
    },
    ...options,
  });
  return { transcriber, requests };
}

const word = (text: string, start: number, end: number, speaker_id = "speaker_0") => ({
  text,
  start,
  end,
  speaker_id,
  type: "word",
});
const space = { text: " ", start: 0, end: 0, type: "spacing" };

test("a recording goes to ElevenLabs as it is, and comes back as sentences with times", async () => {
  const { transcriber, requests } = scribe(replies.documented);
  const { id, revision, paid, leavesMachine, retention } = transcriber;
  assert.deepEqual(
    [id, revision, paid, leavesMachine, retention],
    ["elevenlabs", "1-scribe_v3-speakers", true, true, "provider-terms"],
  );
  const out = await transcribe({ bytes: wav }, { transcriber, language: "en-US" });
  assert.equal(out.language, "en");
  assert.equal(out.segments.map((s) => s.text).join(" "), replies.documented.text);
  assert.equal(out.segments[0]?.startS, 0.119);
  assert.equal(out.segments[0]?.speaker, undefined);
  const [request] = requests;
  assert.ok(request);
  assert.equal(request.url, "https://api.elevenlabs.io/v1/speech-to-text");
  assert.equal(request.headers.get("xi-api-key"), "test-key-789");
  const { file, ...fields } = Object.fromEntries(await request.formData());
  assert.deepEqual(fields, {
    model_id: "scribe_v3",
    diarize: "true",
    tag_audio_events: "false",
    language_code: "en",
  });
  assert.ok(file instanceof File);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()), wav);
});

test("equivalent speech hints reach ElevenLabs as language codes", async () => {
  for (const [language, code] of [
    ["pt_BR", "pt"],
    ["pt-BR", "pt"],
    ["eng", "en"],
    ["english", "en"],
    ["yue", "yue"],
    ["Romanian", "ro"],
    ["Yiddish", "yi"],
    ["Javanese", "jv"],
    ["Bengali", "bn"],
    ["Tagalog", "tl"],
  ] as const) {
    const { transcriber, requests } = scribe({ ...replies.documented, language_code: language });
    const out = await transcribe({ bytes: wav }, { transcriber, language });
    const form = await requests[0]?.formData();
    assert.equal(form?.get("language_code"), code, language);
    assert.equal(out.language, code, language);
  }
});

test("voices are numbered as they are first heard", async () => {
  const { transcriber, requests } = scribe(
    {
      language_code: "deu",
      audio_duration_secs: 9,
      words: [
        word("Hallo.", 1, 1.5, "speaker_7"),
        space,
        { text: "(laughter)", start: 1.6, end: 2, type: "audio_event", speaker_id: "speaker_9" },
        word("Guten", 2, 2.4, "speaker_3"),
        space,
        word("Tag", 2.5, 3, "speaker_3"),
      ],
    },
    {},
    { retention: "zero", speakers: true },
  );
  const out = await transcribe({ bytes: wav }, { transcriber });
  assert.deepEqual(out, {
    language: "de",
    audioS: 9,
    warnings: [],
    segments: [
      { startS: 1, endS: 1.5, text: "Hallo.", speaker: "Speaker 1" },
      { startS: 2, endS: 3, text: "Guten Tag", speaker: "Speaker 2" },
    ],
  });
  assert.equal(new URL(requests[0]?.url ?? "").search, "?enable_logging=false");
  assert.throws(() => elevenLabsTranscriber({ keyEnv, retention: "none" as "zero" }), {
    code: "invalid_input",
  });
});

test("convert names the service, and estimate gives its price without a request", async () => {
  const { transcriber, requests } = scribe(replies.documented);
  const converter = transcriptionConverter({ transcriber });
  const plan = await estimate(wav, { converters: [converter], converter: converter.id });
  assert.deepEqual(
    [plan.durationS, plan.calls, plan.price],
    [9, 1, { usd: 0.0005, source: "https://elevenlabs.io/pricing/api", read: "2026-12-22" }],
  );
  await assert.rejects(convert(wav, { converters: [converter] }), { code: "hosted_not_named" });
  assert.equal(requests.length, 0);
  const doc = await convert(wav, { converters: [converter], converter: converter.id });
  assert.match(doc.markdown, /^With a soft and whispery American accent/);
  assert.equal(doc.producer.retention, "provider-terms");
  const other = scribe({}, {}, { model: "scribe_v9" }).transcriber;
  assert.equal(other.price, undefined);
});

test("a transcript made under other retention terms is not reused", async () => {
  const cache = memoryCache();
  const run = async (retention: "zero" | "provider-terms") => {
    const { transcriber, requests } = scribe(replies.phoebe, {}, { retention });
    const converter = transcriptionConverter({ transcriber });
    const doc = await convert(wav, { converters: [converter], converter: converter.id, cache });
    return [doc.producer.retention, requests.length];
  };
  assert.deepEqual(await run("provider-terms"), ["provider-terms", 1]);
  assert.deepEqual(await run("zero"), ["zero", 1]);
  assert.deepEqual(await run("zero"), ["zero", 0]);
});

test("a key without permission, a spent account and an unknown model are told apart", async () => {
  const at = async (reply: unknown, status: number) => {
    const { transcriber } = scribe(reply, { status });
    const e = await transcribe({ bytes: wav }, { transcriber }).catch((x) => x);
    return [e.code, e.details.reason, e.details.serviceCode, e.message];
  };
  assert.deepEqual(await at(replies.missingPermission, 401), [
    "service_failed",
    "credential_rejected",
    "missing_permissions",
    `elevenlabs: the service refused the key in ${keyEnv} (HTTP 401); ${replies.missingPermission.detail.message}`,
  ]);
  const spent = { detail: { status: "quota_exceeded", message: "No credits left" } };
  assert.deepEqual((await at(spent, 401)).slice(0, 2), ["service_failed", "over_quota"]);
  assert.deepEqual((await at(replies.unknownModel, 400)).slice(0, 3), [
    "convert_failed",
    "request_refused",
    "invalid_model_id",
  ]);
  const { transcriber } = scribe(replies.zeroRetention, { status: 403 }, { retention: "zero" });
  await assert.rejects(transcribe({ bytes: wav }, { transcriber }), (e: ConvertError) => {
    assert.deepEqual([e.code, e.details.reason], ["unavailable", "no_zero_retention"]);
    return true;
  });
  assert.deepEqual((await at({ words: null }, 200)).slice(0, 2), ["service_failed", "unavailable"]);
});

test("a video with no sound is told from a damaged file, when FFmpeg is there", {
  skip,
}, async () => {
  const { transcriber } = scribe(replies.damaged, { status: 400 });
  const dir = mkdtempSync(join(tmpdir(), "service-"));
  try {
    const path = join(dir, "silent.mp4");
    const video = ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=d=1", "-c:v", "mpeg4", path];
    execFileSync(ffmpeg, video);
    const out = await transcribe({ path }, { transcriber, ffmpeg });
    assert.deepEqual([out.segments, out.warnings.map((w) => w.code)], [[], ["no_audio"]]);
    for (const [source, options] of [
      [{ path }, {}],
      [{ bytes: wav }, { ffmpeg }],
      [{ bytes: Buffer.from("not audio") }, { ffmpeg }],
    ] as const) {
      await assert.rejects(transcribe(source, { transcriber, ...options }), {
        code: "convert_failed",
        message: "elevenlabs: File is corrupted. Please ensure it is playable audio.",
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a service of your own gets files as they are and decoded audio as a WAV", async () => {
  const dir = mkdtempSync(join(tmpdir(), "service-"));
  try {
    const path = join(dir, "a.wav");
    writeFileSync(path, wav);
    const files: Blob[] = [];
    const seen: unknown[] = [];
    const mine = serviceTranscriber({
      id: "mine",
      revision: "1",
      maxFileBytes: wav.length,
      async send(file, options) {
        files.push(file);
        seen.push(options);
        return { segments: [{ startS: 1, endS: 2, text: "Hi" }], audioS: 3, warnings: [] };
      },
    });
    await transcribe({ path }, { transcriber: mine, timeoutMs: 5000 });
    assert.deepEqual(seen, [{ timeoutMs: 5000 }]);
    assert.deepEqual(new Uint8Array((await files[0]?.arrayBuffer()) ?? []), wav);

    // Two pieces, the second a second after the first ends: 1 s of sound, 1 s of silence, 1 s of sound.
    const sound = new Float32Array(16000).fill(0.5);
    const out = await mine.transcribe([
      { samples: sound, sampleRate: 16000, startS: 60 },
      { samples: sound, sampleRate: 16000, startS: 62 },
    ]);
    assert.deepEqual(out.segments, [{ startS: 61, endS: 62, text: "Hi" }]);
    const joined = new Float32Array(48000).fill(0.5).fill(0, 16000, 32000);
    assert.deepEqual(
      Buffer.from((await files[1]?.arrayBuffer()) ?? new ArrayBuffer(0)),
      Buffer.from(encodeWav({ samples: joined, sampleRate: 16000 })),
    );
    const none = await mine.transcribe({ samples: new Float32Array(0), sampleRate: 16000 });
    assert.deepEqual([none.segments, none.audioS], [[], 0]);

    const big = { bytes: new Uint8Array(wav.length + 1) };
    const long = { samples: new Float32Array(16000 * 10), sampleRate: 16000 };
    for (const call of [transcribe(big, { transcriber: mine }), mine.transcribe(long)]) {
      await assert.rejects(call, (e: { code?: string; details?: { reason?: string } }) => {
        assert.deepEqual([e.code, e.details?.reason], ["input_refused", "too_large"]);
        return true;
      });
    }
    assert.equal(files.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("words become one segment for each sentence, voice or stretch between pauses", () => {
  const say = (text: string, startS: number, speaker?: string) => ({
    text,
    startS,
    endS: startS + 0.5,
    ...(speaker ? { speaker } : {}),
  });
  const texts = (words: Parameters<typeof speechSegments>[0]) =>
    speechSegments(words).map(({ startS, endS, text, speaker }) => [
      startS,
      endS,
      speaker ? `${speaker}: ${text}` : text,
    ]);
  assert.deepEqual(
    texts([
      say("Ask", 0),
      say(" Dr.", 1),
      say(" J.", 2),
      say(" Doe.", 3),
      say(" So", 4),
      say(" am", 5),
      say(" I.", 6),
      say(" No.", 7),
    ]),
    [
      [0, 3.5, "Ask Dr. J. Doe."],
      [4, 6.5, "So am I."],
      [7, 7.5, "No."],
    ],
  );
  assert.deepEqual(texts([say("one", 0), say(" two", 1), say(" three", 3.5)]), [
    [0, 1.5, "one two"],
    [3.5, 4, "three"],
  ]);
  assert.deepEqual(texts([say("yes", 0, "A"), say(" and", 0.5, "B"), say(" no", 1, "B")]), [
    [0, 0.5, "A: yes"],
    [0.5, 1.5, "B: and no"],
  ]);
  assert.deepEqual(texts([say("今日は。", 0), say("はい", 1)]), [
    [0, 0.5, "今日は。"],
    [1, 1.5, "はい"],
  ]);
  // Hindi's full stop and Arabic's question mark.
  assert.equal(speechSegments([say("यह है।", 0), say(" कब؟", 1), say(" x", 2)]).length, 3);
  assert.deepEqual(speechSegments([]), []);
});

test("Scribe's words are read once for every service that gives them", () => {
  const voices = speakerNames();
  const { words, endS } = scribeWords(
    [
      { text: "Hi", type: "word", start: 0, end: 0.4, speaker_id: "b" },
      { text: " ", type: "spacing", start: 0.4, end: 0.5, speaker_id: "b" },
      { text: "(laughs)", type: "audio_event", start: 0.5, end: 1, speaker_id: "c" },
      // Grok gives no type: it is a word, with its speaker.
      { text: "yes", start: 1.2, end: 1.6, speaker: 2 },
    ],
    voices.nameOf,
  );
  assert.equal(endS, 1.6);
  assert.deepEqual(words, [
    { text: "Hi", startS: 0, endS: 0.4, speaker: "Speaker 1" },
    { text: " ", startS: 0.4, endS: 0.5 },
    { text: "yes", startS: 1.2, endS: 1.6, speaker: "Speaker 2" },
  ]);
  assert.deepEqual(
    voices.settle(speechSegments(words)).map((s) => s.speaker),
    ["Speaker 1", "Speaker 2"],
  );
  // One voice names nobody.
  const one = speakerNames();
  const bare = scribeWords(
    [
      { text: "a", start: 0, end: 0.2, speaker: 1 },
      { text: " b", start: 0.3, end: 0.5, speaker: 1 },
    ],
    one.nameOf,
  );
  assert.deepEqual(one.settle(speechSegments(bare.words)), [{ startS: 0, endS: 0.5, text: "a b" }]);
});
