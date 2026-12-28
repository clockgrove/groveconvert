import assert from "node:assert/strict";
import { test } from "node:test";
import { type AudioSamples, encodeWav, type Transcriber, transcribe } from "../../src/media.ts";
import { modelSession, pickProvider } from "../../src/media/device.ts";
import {
  type Decoded,
  parakeetTranscriber,
  type SherpaEngine,
  sentences,
} from "../../src/media/parakeet.ts";
import { type Heard, whisperTranscriber } from "../../src/media/whisper.ts";
import { ffmpeg, mediaFolder, skip } from "../support/media.ts";

const { make } = mediaFolder();
const about = { id: "model", revision: "r1" };
const sound = (seconds: number, startS?: number, value = 0.5): AudioSamples => ({
  samples: new Float32Array(Math.round(seconds * 16000)).fill(value),
  sampleRate: 16000,
  ...(startS === undefined ? {} : { startS }),
});

/** Hears what `script` gives for each window in turn, and records the windows' lengths. */
function whisper(script: Heard[][], language = "de", supported?: string[]) {
  const windows: number[] = [];
  const languages: (string | undefined)[] = [];
  let detections = 0;
  const transcriber = whisperTranscriber(about, {
    async transcribe(samples, given) {
      windows.push(samples.length / 16000);
      languages.push(given);
      return script[windows.length - 1] ?? [];
    },
    async supportsLanguage(code) {
      return supported?.includes(code) ?? true;
    },
    async detectLanguage() {
      detections++;
      return language;
    },
  });
  return { transcriber, windows, languages, detections: () => detections };
}

const multilingual = parakeetTranscriber(
  { ...about, languages: ["en", "pt", "ro"] },
  {
    async finder() {
      return { push: () => [], end: () => [] };
    },
    async decode() {
      throw new Error("No speech to decode");
    },
  },
);

test("equivalent speech hints reach Parakeet as supported codes", async () => {
  for (const [language, code] of [
    ["eng", "en"],
    ["english", "en"],
    ["en-GB", "en"],
    ["Romanian", "ro"],
    ["ron", "ro"],
    ["mo", "ro"],
    ["pt_BR", "pt"],
  ] as const) {
    const out = await multilingual.transcribe(sound(1), { language });
    assert.deepEqual([out.language, out.warnings], [code, []], language);
  }
});

test("equivalent speech hints reach Whisper as codes without detection", async () => {
  const { WhisperForConditionalGeneration } = await import("@huggingface/transformers");
  const model = WhisperForConditionalGeneration.prototype;
  for (const [language, code] of [
    ["eng", "en"],
    ["english", "en"],
    ["pt_BR", "pt"],
    ["jw", "jw"],
    ["jv", "jw"],
    ["Javanese", "jw"],
    ["Romanian", "ro"],
    ["Yiddish", "yi"],
    ["Bengali", "bn"],
    ["Tagalog", "tl"],
    ["Maori", "mi"],
    ["Nynorsk", "nn"],
    ["Myanmar", "my"],
    ["Hawaiian", "haw"],
    ["Castilian", "es"],
  ] as const) {
    const w = whisper([]);
    const out = await w.transcriber.transcribe(sound(1), { language });
    // Run the installed decoder’s language lookup without loading model weights.
    const config = model._prepare_generation_config(
      {
        language: w.languages[0],
        is_multilingual: true,
        lang_to_id: { [`<|${code}|>`]: 123 },
        task_to_id: {},
      },
      {},
    );
    assert.deepEqual(model._retrieve_init_tokens(config), [123], language);
    const said = code === "jw" ? "jv" : code;
    assert.deepEqual([w.languages, w.detections(), out.language], [[code], 0, said], language);
  }
});

test("equivalent speech hints warn before Whisper detects an unsupported language", async () => {
  for (const [language, code] of [
    ["Cantonese", "yue"],
    ["yue", "yue"],
    ["Esperanto", "eo"],
    ["eo", "eo"],
  ] as const) {
    const w = whisper([], "de", ["yue", "de"]);
    const out = await w.transcriber.transcribe(sound(1), { language });
    assert.deepEqual([w.languages, w.detections(), out.language], [["de"], 1, "de"]);
    assert.deepEqual(out.warnings, [
      {
        code: "language_unsupported",
        message: `model cannot transcribe with language "${code}", so it detects the language instead.`,
      },
    ]);
  }
});

test("equivalent speech hints warn identically for unsupported Parakeet languages", async () => {
  for (const [language, code] of [
    ["fr", "fr"],
    ["fra", "fr"],
    ["French", "fr"],
    ["fr_CA", "fr"],
    ["bn", "bn"],
    ["ben", "bn"],
    ["Bengali", "bn"],
    ["tl", "tl"],
    ["Tagalog", "tl"],
    ["yue", "yue"],
    ["Cantonese", "yue"],
    ["unknown name", "unknown name"],
  ] as const) {
    const out = await multilingual.transcribe(sound(1), { language });
    assert.equal(out.language, undefined);
    assert.deepEqual(
      out.warnings,
      [
        {
          code: "language_unsupported",
          message: `model transcribes only en, pt, ro, so speech in "${code}" is not read right.`,
        },
      ],
      language,
    );
  }
});

test("a sentence that a full window cuts off is heard again, whole", async () => {
  const w = whisper([
    [
      { startS: 1, endS: 20, text: "One." },
      { startS: 22, text: "Tw" },
    ],
    [
      { startS: 0, endS: 9, text: "Two." },
      { startS: 9, endS: 17.9, text: "Three." },
    ],
  ]);
  const progress: number[] = [];
  const { segments, language, audioS, warnings } = await w.transcriber.transcribe(sound(40), {
    onProgress: (p) => progress.push(p.audioS),
  });
  assert.deepEqual(w.windows, [30, 18]);
  assert.deepEqual(segments, [
    { startS: 1, endS: 20, text: "One." },
    { startS: 22, endS: 31, text: "Two." },
    { startS: 31, endS: 39.9, text: "Three." },
  ]);
  assert.deepEqual([language, audioS, warnings], ["de", 40, []]);
  assert.deepEqual(progress, [22, 40]);
  assert.equal(w.detections(), 1);
  assert.deepEqual(w.languages, ["de", "de"]);
});

test("speech that fills a window alone is kept, and the next window follows it", async () => {
  const w = whisper([[{ startS: 0, text: "Long" }], [{ startS: 0, endS: 5, text: "speech." }]]);
  const { segments } = await w.transcriber.transcribe(sound(35), { language: "en" });
  assert.deepEqual(w.windows, [30, 5]);
  assert.deepEqual(segments, [
    { startS: 0, endS: 30, text: "Long" },
    { startS: 30, endS: 35, text: "speech." },
  ]);
  assert.equal(w.detections(), 0);
});

test("the same audio gives the same windows however it is cut", async () => {
  const script = [[{ startS: 0, endS: 20, text: "a" }], [{ startS: 0, endS: 8, text: "b" }], []];
  const whole = whisper(script);
  const cut = whisper(script);
  const { samples } = sound(47);
  const pieces = Array.from({ length: 48 }, (_, i) => ({
    samples: samples.subarray(i * 16000, (i + 1) * 16000),
    sampleRate: 16000,
  }));
  assert.deepEqual(
    await cut.transcriber.transcribe(pieces),
    await whole.transcriber.transcribe(sound(47)),
  );
  assert.deepEqual(cut.windows, whole.windows);
});

test("silence is never given to the model, and a gap keeps its length", async () => {
  const w = whisper([[{ startS: 0, endS: 2, text: "Hi." }], [{ startS: 0, endS: 1, text: "Yo." }]]);
  const { segments, audioS } = await w.transcriber.transcribe([
    sound(60, 0, 0),
    sound(2, 60),
    sound(1, 100.5),
  ]);
  assert.deepEqual(segments, [
    { startS: 60, endS: 62, text: "Hi." },
    { startS: 100.5, endS: 101.5, text: "Yo." },
  ]);
  assert.equal(audioS, 63);
  assert.deepEqual(w.windows, [2, 1]);
  const silent = await w.transcriber.transcribe(sound(5, 0, 0));
  assert.deepEqual(silent, { segments: [], audioS: 5, warnings: [] });
  assert.equal(await w.transcriber.detectLanguage?.(sound(5, 0, 0)), undefined);
  assert.equal(await w.transcriber.detectLanguage?.(sound(5)), "de");
  const javanese = whisper([], "jw").transcriber;
  assert.equal(await javanese.detectLanguage?.(sound(5)), "jv");
  assert.equal((await javanese.transcribe(sound(1))).language, "jv");
});

test("pieces out of order and things that are not audio are refused", async () => {
  const { transcriber } = whisper([]);
  const invalid = { code: "invalid_input", details: { option: "audio" } };
  await assert.rejects(transcriber.transcribe([sound(2, 0), sound(2, 1)]), invalid);
  await assert.rejects(transcriber.transcribe([{ samples: [1], sampleRate: 1 }] as never), invalid);
});

test("a cancelled call stops before the next window", async () => {
  const cancel = new AbortController();
  const w = whisper(Array(9).fill([{ startS: 0, endS: 30, text: "x" }]));
  const reason = new Error("enough");
  await assert.rejects(
    w.transcriber.transcribe(sound(200), {
      language: "en",
      signal: cancel.signal,
      onProgress: () => cancel.abort(reason),
    }),
    reason,
  );
  assert.equal(w.windows.length, 1);
});

test("one segment for each sentence of a span, within it", () => {
  const span = { startS: 10, endS: 20 };
  const cases: [Decoded, ReturnType<typeof sentences>][] = [
    [
      {
        tokens: [" Hi", ".", " Go", " on", "?"],
        timestamps: [0, 0.5, 1, 1.4, 1.8],
        durations: [0.4, 0.1, 0.3, 0.3, 0.2],
      },
      [
        { startS: 10, endS: 10.6, text: "Hi." },
        { startS: 11, endS: 12, text: "Go on?" },
      ],
    ],
    [
      { tokens: [" a", ".", " b"], timestamps: [0, 1, 2] },
      [
        { startS: 10, endS: 12, text: "a." },
        { startS: 12, endS: 20, text: "b" },
      ],
    ],
    [
      { tokens: [" a", "."], timestamps: [-1, 9.5], durations: [1, 5] },
      [{ startS: 10, endS: 20, text: "a." }],
    ],
    [{ tokens: [" "], timestamps: [0] }, []],
    [{ tokens: [], timestamps: [] }, []],
  ];
  for (const [decoded, expected] of cases) assert.deepEqual(sentences(decoded, span), expected);
});

test("Parakeet places each stretch of speech, over pieces and gaps", async () => {
  let ended = 0;
  const engine: SherpaEngine = {
    async finder() {
      let heard = 0;
      return {
        push(samples) {
          heard += samples.length;
          return heard === 48000 && samples.length > 0
            ? [{ start: 16000, samples: new Float32Array(8000) }]
            : [];
        },
        end() {
          ended++;
          return heard < 48000 ? [{ start: 0, samples: new Float32Array(heard) }] : [];
        },
      };
    },
    decode: async () => ({ tokens: [" Hi", "."], timestamps: [0, 0.2], durations: [0.2, 0.1] }),
  };
  const transcriber = parakeetTranscriber({ ...about, languages: ["en"] }, engine);
  const out = await transcriber.transcribe([sound(2, 5), sound(1, 7), sound(1, 20)]);
  assert.deepEqual(
    out.segments.map((s) => [Number(s.startS.toFixed(3)), Number(s.endS.toFixed(3)), s.text]),
    [
      [6, 6.3, "Hi."],
      [20, 20.3, "Hi."],
    ],
  );
  assert.equal(ended, 2);
  assert.deepEqual([out.language, out.audioS, out.warnings], ["en", 4, []]);
  assert.equal(transcriber.detectLanguage, undefined);
  const french = await transcriber.transcribe(sound(1), { language: "fr" });
  assert.deepEqual(
    french.warnings.map((w) => w.code),
    ["language_unsupported"],
  );
  assert.deepEqual((await transcriber.transcribe(sound(1), { language: "en-GB" })).warnings, []);

  const several = parakeetTranscriber({ ...about, languages: ["en", "fr"] }, engine);
  for (const [language, expected, warned] of [
    [undefined, undefined, 0],
    ["fr-CA", "fr", 0],
    ["ja", undefined, 1],
  ] as const) {
    const said = await several.transcribe(sound(1), language ? { language } : {});
    assert.deepEqual([said.language, said.warnings.length], [expected, warned]);
  }
});

test("Parakeet warns when it is unsure of most words", async () => {
  const heard = async (sure: number, count: number) => {
    const engine: SherpaEngine = {
      finder: async () => ({
        push: () => [],
        end: () => [{ start: 0, samples: new Float32Array(16000) }],
      }),
      decode: async () => ({
        tokens: Array(count).fill(" a"),
        timestamps: Array(count).fill(0),
        ys_log_probs: Array(count).fill(sure),
      }),
    };
    const { warnings, segments } = await parakeetTranscriber(
      { ...about, languages: ["en"] },
      engine,
    ).transcribe(sound(1));
    assert.equal(segments.length, 1);
    return warnings.map((w) => w.code);
  };
  assert.deepEqual(await heard(-0.5, 20), ["language_unsupported"]);
  assert.deepEqual(await heard(-0.18, 20), []);
  assert.deepEqual(await heard(-0.5, 4), []);
});

test("transcribe hands the file to a service that takes files, and decodes for others", async () => {
  const source = { bytes: encodeWav({ samples: new Float32Array(24000), sampleRate: 8000 }) };
  const base = { id: "t", revision: "1", paid: false, leavesMachine: false };
  const result = { segments: [], audioS: 1, warnings: [] };
  const seen: number[] = [];
  const decodes: Transcriber = {
    ...base,
    async transcribe(audio) {
      for await (const { samples, sampleRate } of audio as AsyncIterable<AudioSamples>) {
        seen.push(samples.length, sampleRate);
      }
      return result;
    },
  };
  assert.equal(await transcribe(source, { transcriber: decodes }), result);
  assert.deepEqual(seen, [48000, 16000]);
  await assert.rejects(transcribe(source, { transcriber: decodes, maxBytes: 100 }), {
    code: "input_refused",
  });
  const sent: unknown[] = [];
  const takesFiles: Transcriber = {
    ...base,
    transcribe: () => assert.fail("not decoded"),
    async transcribeFile(...args) {
      sent.push(args);
      return result;
    },
  };
  await transcribe(source, { transcriber: takesFiles, language: "en" });
  assert.deepEqual(sent, [[source, { language: "en" }]]);
});

test("a video with no sound gives an empty transcript and a warning", { skip }, async () => {
  const path = make("silent.mp4", "-f", "lavfi", "-i", "testsrc=d=1", "-c:v", "mpeg4");
  const { transcriber } = whisper([]);
  const out = await transcribe({ path }, { transcriber, ffmpeg });
  assert.deepEqual([out.segments, out.audioS], [[], 0]);
  assert.deepEqual(
    out.warnings.map((w) => w.code),
    ["no_audio"],
  );
});

test("a model that fails on the accelerator runs on the CPU, for all calls at once", async () => {
  const loads: string[] = [];
  const reports: unknown[] = [];
  const run = modelSession(
    "whisper",
    "cuda",
    async (provider) => {
      loads.push(provider);
      return provider;
    },
    { onDevice: (r) => reports.push(r), confirms: false },
  );
  const use = (provider: string) => {
    if (provider === "cuda") throw new Error("out of memory");
    return provider;
  };
  assert.deepEqual(await Promise.all([run(use), run(use)]), ["cpu", "cpu"]);
  assert.equal(await run(use), "cpu");
  assert.deepEqual(loads, ["cuda", "cpu"]);
  assert.deepEqual(reports, [
    { component: "whisper", provider: "cpu", verified: true, fallback: true },
  ]);
  await assert.rejects(
    run(() => {
      throw new Error("bad input");
    }),
    /bad input/,
  );
  assert.equal(await run(use), "cpu");
  assert.deepEqual(loads, ["cuda", "cpu"]);
});

test("Whisper warns on a processor that gets its sums wrong", async () => {
  for (const exact of [true, false]) {
    const heard = [{ startS: 0, endS: 1, text: "Hello." }];
    const engine = {
      transcribe: async () => heard,
      detectLanguage: async () => "en",
      exact: () => exact,
    };
    const out = await whisperTranscriber(about, engine).transcribe(sound(2));
    assert.deepEqual(
      out.warnings.map((w) => w.code),
      exact ? [] : ["speech_may_be_missing"],
    );
  }
});

test("each machine's best device is tried first, unless the caller names one", () => {
  assert.equal(pickProvider("auto", { platform: "darwin", arch: "arm64" }), "cpu");
  assert.equal(pickProvider("coreml", { platform: "darwin", arch: "arm64" }), "coreml");
  assert.equal(pickProvider("coreml", { platform: "linux", arch: "x64" }), "cpu");
  assert.equal(pickProvider("auto", { platform: "linux", arch: "x64" }), "cuda");
  assert.equal(pickProvider("auto", { platform: "win32", arch: "x64" }), "dml");
  assert.equal(pickProvider("auto", { platform: "linux", arch: "arm64" }), "cpu");
  assert.equal(pickProvider("cpu", { platform: "darwin", arch: "arm64" }), "cpu");
});
