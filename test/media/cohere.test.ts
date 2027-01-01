import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkCoherePlatform,
  cohereTranscriber,
  sentences,
  tokenLogProbability,
} from "../../src/media/cohere.ts";
import { defaultSpeechModel, speechModels } from "../../src/media.ts";

const model = speechModels[defaultSpeechModel];
assert.ok(model.languages !== "many");
const about = { ...model, languages: model.languages };
const audio = (seconds: number) => ({
  samples: new Float32Array(16000 * seconds).fill(0.1),
  sampleRate: 16000,
});

test("Nano times each sentence using the original spacing and punctuation", () => {
  for (const [text, tokens, first, second] of [
    [
      "今日は晴れ。明日は？",
      ["今日", "は", "晴れ", "。", "明日", "は", "？"],
      "今日は晴れ。",
      "明日は？",
    ],
    [
      "你好，世界！再见。",
      ["你", "好，", "世界", "！", "再", "见", "。"],
      "你好，世界！",
      "再见。",
    ],
    [
      "We  saw it there. Where was it?",
      ["We", "saw", "it", "there.", "Where", "was", "it?"],
      "We  saw it there.",
      "Where was it?",
    ],
  ] as const) {
    assert.deepEqual(
      sentences({ text, chunks: tokens.map((text, i) => ({ text, timestamp: [i, i + 0.5] })) }),
      [
        { text: first, startS: 0, endS: 3.5 },
        { text: second, startS: 4, endS: 6.5 },
      ],
    );
  }
});

test("Nano streams nine repetitions and hears the cut sentence again from its start", async () => {
  let consumed = 0;
  const transcriber = cohereTranscriber(about, async (samples) => {
    assert.ok(samples.length <= 30 * 16000);
    const length = samples.length / 16000;
    const segments = [];
    for (let startS = 0; startS < length; startS += 8) {
      const whole = startS + 8 <= length;
      segments.push({ startS, endS: Math.min(length, startS + 8), text: whole ? "Once." : "On" });
    }
    consumed++;
    return { segments, count: 30, mean: -0.19 };
  });
  function* recording() {
    for (let i = 0; i < 9; i++) {
      if (i === 5) assert.ok(consumed > 0);
      yield audio(8);
    }
  }
  const out = await transcriber.transcribe(recording());
  assert.deepEqual(
    out.segments,
    Array.from({ length: 9 }, (_, i) => ({ text: "Once.", startS: i * 8, endS: (i + 1) * 8 })),
  );
  assert.deepEqual(out.warnings, []);
  assert.equal(out.language, undefined);
});

test("Nano warns for an unsupported hint or a majority of uncertain speech", async () => {
  assert.equal(tokenLogProbability(Float32Array.of(1000, 1000)), -Math.log(2));
  const run = (first: number, last: number, language: string) => {
    const scores = [first, last, last];
    return cohereTranscriber(about, async () => ({
      segments: [{ text: "Speech.", startS: 0, endS: 5 }],
      count: 12,
      mean: scores.shift() ?? 0,
    })).transcribe([audio(10), { ...audio(10), startS: 20 }, { ...audio(10), startS: 40 }], {
      language,
    });
  };
  const good = await run(-0.28, -0.19, "English");
  assert.equal(good.language, "en");
  assert.deepEqual(good.warnings, []);
  for (const [language, mean] of [
    ["ru", -0.01],
    ["en", -0.28],
  ] as const) {
    const result = await run(mean, mean, language);
    assert.equal(result.language, language);
    assert.deepEqual(
      result.warnings.map((w) => w.code),
      ["language_unsupported"],
    );
    assert.match(result.warnings[0]?.message ?? "", /Parakeet.*Whisper/);
  }
});

test("Nano recommends Parakeet where ONNX Runtime has no build", () => {
  assert.throws(() => checkCoherePlatform({ platform: "darwin", arch: "x64" }), {
    code: "unavailable",
    details: { reason: "platform_unsupported" },
    message: /Parakeet/,
  });
  assert.doesNotThrow(() => checkCoherePlatform({ platform: "darwin", arch: "arm64" }));
});

test("Nano replays the only sentence after a long silence when it crosses a window", async () => {
  const transcriber = cohereTranscriber(about, async (samples) => ({
    segments:
      samples.length === 30 * 16000
        ? [{ startS: 28, endS: 30, text: "Part" }]
        : [{ startS: 0, endS: 5, text: "Part two." }],
    count: 12,
    mean: -0.01,
  }));
  const recording = audio(33);
  recording.samples.fill(0, 0, 28 * 16000);
  const result = await transcriber.transcribe(recording);
  assert.deepEqual(result.segments, [{ startS: 28, endS: 33, text: "Part two." }]);
});

test("Nano forwards supported hints on every window", async () => {
  const hints: (string | undefined)[] = [];
  const transcriber = cohereTranscriber(about, async (_, hint) => {
    hints.push(hint);
    return { segments: [], mean: 0, count: 0 };
  });
  await transcriber.transcribe(audio(35), { language: "de_DE" });
  await transcriber.transcribe(audio(1), { language: "ru" });
  await transcriber.transcribe(audio(1));
  assert.deepEqual(hints, ["de", "de", undefined, undefined]);
});

test("Nano keeps embedded periods inside token timed sentences", () => {
  for (const tokens of [
    ["気温", "は", "3", ".", "5", "度", "です"],
    ["気温", "は", "3", "5", "度", "です"],
    ["见", "example", ".", "com"],
  ]) {
    const text = tokens[0] === "见" ? "见example.com。" : "気温は3.5度です。";
    assert.deepEqual(
      sentences({ text, chunks: tokens.map((text, i) => ({ text, timestamp: [i, i + 1] })) }),
      [{ text, startS: 0, endS: tokens.length }],
    );
  }
});

test("Nano needs enough scores to warn on short speech", async () => {
  const transcriber = cohereTranscriber(about, async () => ({
    segments: [{ text: "Okay.", startS: 0, endS: 0.5 }],
    mean: -0.25,
    count: 3,
  }));
  assert.deepEqual((await transcriber.transcribe(audio(1))).warnings, []);
  assert.equal(
    (await transcriber.transcribe(audio(1), { language: "ru" })).warnings[0]?.code,
    "language_unsupported",
  );
});

test("Nano retries a sentence paused before the edge", async () => {
  const transcriber = cohereTranscriber(about, async (samples) => ({
    segments:
      samples.length === 30 * 16000
        ? [{ text: "When we got there,", startS: 21, endS: 29.2 }]
        : [{ text: "When we got there, it was already dark.", startS: 0, endS: 12.2 }],
    mean: 0,
    count: 12,
  }));
  assert.deepEqual((await transcriber.transcribe(audio(35))).segments, [
    { text: "When we got there, it was already dark.", startS: 21, endS: 33.2 },
  ]);
});

test("Nano retries cut words across multiple full windows", async () => {
  const windows: number[] = [];
  const transcriber = cohereTranscriber(about, async (samples) => {
    windows.push(samples.length / 16000);
    const segments =
      windows.length === 3
        ? [{ text: "finally done.", startS: 0, endS: 12 }]
        : [
            { text: windows.length === 1 ? "We kept " : "talking until ", startS: 0, endS: 29 },
            { text: windows.length === 1 ? "tal" : "fin", startS: 29, endS: 30 },
          ];
    return { segments, mean: 0, count: 30 };
  });
  const result = await transcriber.transcribe(audio(70));
  assert.deepEqual(windows, [30, 30, 12]);
  assert.deepEqual(result.segments, [
    { text: "We kept talking until finally done.", startS: 0, endS: 70 },
  ]);
});
