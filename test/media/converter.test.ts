import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { canonicalDocumentSchema, cite, convert, estimate } from "../../src/index.ts";
import { type FfmpegRunner, type Transcriber, transcriptionConverter } from "../../src/media.ts";
import { validate } from "../support/json-schema.ts";
import { ffmpeg, mediaFolder, skip, speech } from "../support/media.ts";

const { make } = mediaFolder();
const wav = readFileSync(speech);
let calls = 0;
const transcriber: Transcriber = {
  id: "fake",
  revision: "7",
  paid: false,
  leavesMachine: false,
  async transcribe(audio, options = {}) {
    calls++;
    for await (const _ of audio as AsyncIterable<unknown>);
    return {
      segments: [
        { startS: 0.5, endS: 4.5, text: "*Well*, 1. no", speaker: "Phoebe" },
        { startS: 5, endS: 7.25, text: "# The old portrait." },
      ],
      language: options.language ?? "en",
      audioS: 7.435,
      warnings: [{ code: "language_unsupported", message: "Careful." }],
    };
  },
};

test("a recording becomes a document with a time for each segment", async () => {
  const converters = [transcriptionConverter({ transcriber })];
  const doc = await convert(wav, { name: "talk.wav", converters });
  assert.equal(doc.markdown, "Phoebe: \\*Well\\*, 1. no\n\n\\# The old portrait.\n");
  assert.deepEqual(
    doc.segments.map((s) => cite(doc.anchors.filter((a) => s.anchors.includes(a.id)))),
    ["00:00:00–00:00:04", "00:00:05–00:00:07"],
  );
  assert.deepEqual(doc.metadata, { mediaType: "audio/wav", language: "en" });
  assert.equal(doc.producer.converter, "transcription@1-2-7");
  assert.equal(doc.producer.leavesMachine, false);
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["language_unsupported"],
  );
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("the cache keeps a transcript apart by language", async () => {
  const run = async (language: string) => {
    const converters = [transcriptionConverter({ transcriber, language })];
    return (await convert(wav, { converters })).metadata.language;
  };
  const before = calls;
  assert.deepEqual([await run("fr"), await run("de"), await run("fr")], ["fr", "de", "fr"]);
  assert.equal(calls - before, 2);
});

test("an estimate gives the length without transcribing", async () => {
  const before = calls;
  const converters = [transcriptionConverter({ transcriber })];
  assert.deepEqual(await estimate(wav, { converters }), {
    mediaType: "audio/wav",
    bytes: wav.length,
    pages: 1,
    pagesExact: false,
    durationS: 7.435,
    durationExact: true,
  });
  assert.equal(calls, before);
});

test("a transcriber that costs money or leaves the machine runs only when named", async () => {
  for (const extra of [{ paid: true }, { leavesMachine: true, retention: "zero" as const }]) {
    const converters = [transcriptionConverter({ transcriber: { ...transcriber, ...extra } })];
    await assert
      .rejects(convert(wav, { converters }), {
        code: "hosted_not_named",
        details: undefined as never,
      })
      .catch((e) => assert.equal(e.actual?.code, "hosted_not_named"));
    const doc = await convert(wav, { converters, converter: "transcription", force: true });
    assert.equal(doc.producer.retention, "retention" in extra ? "zero" : undefined);
  }
});

test("without a converter, a recording's error says what to add", async () => {
  await assert.rejects(convert(wav), (e: { code: string; message: string }) => {
    assert.equal(e.code, "converter_missing");
    assert.match(e.message, /transcriptionConverter from @clockgrove\/groveconvert\/media/);
    return true;
  });
});

test("the time limit and a cancel stop FFmpeg too", async () => {
  const stopped: unknown[] = [];
  let started = () => {};
  const hangs: FfmpegRunner = ({ signal }) =>
    new Promise((_, reject) => {
      started();
      signal?.addEventListener("abort", () => {
        stopped.push(signal.reason);
        reject(signal.reason);
      });
    });
  const converters = [transcriptionConverter({ transcriber, ffmpeg: hangs })];
  const mp3 = Buffer.alloc(1000);
  mp3.set([0xff, 0xfb, 0x90, 0x64]);
  mp3.set([0xff, 0xfb, 0x90, 0x64], 417);
  // Long enough for a slow machine to get as far as FFmpeg.
  await assert.rejects(convert(mp3, { converters, limits: { timeoutMs: 2000 } }), {
    code: "input_refused",
  });
  const reason = new Error("enough");
  await assert.rejects(convert(mp3, { converters, signal: AbortSignal.abort(reason) }), reason);
  const cancel = new AbortController();
  started = () => setImmediate(() => cancel.abort(reason));
  await assert.rejects(convert(mp3, { converters, signal: cancel.signal }), reason);
  assert.equal((stopped[0] as { code: string }).code, "input_refused");
  assert.equal(stopped[1], reason);
});

test("a video's frames are assets, only when asked for twice", { skip }, async () => {
  const video = readFileSync(
    make(
      "clip.mp4",
      ...["-f", "lavfi", "-i", "testsrc=d=8:r=10", "-i", speech, "-c:v", "mpeg4", "-c:a", "aac"],
    ),
  );
  const run = (frames: { everyS: number } | false) =>
    convert(video, {
      assets: true,
      converters: [transcriptionConverter({ transcriber, ffmpeg, frames })],
    });
  assert.deepEqual((await run(false)).document.assets, []);
  const { document, assets } = await run({ everyS: 4 });
  assert.deepEqual(validate(canonicalDocumentSchema, document), []);
  assert.equal(document.assets.length, 2);
  for (const [i, asset] of document.assets.entries()) {
    const image = assets.get(asset.sha256 as string);
    assert.ok(image);
    assert.equal(createHash("sha256").update(image).digest("hex"), asset.sha256);
    assert.equal(asset.name, `frame-${i + 1}.png`);
    const anchor = document.anchors.find((a) => a.id === asset.anchor);
    assert.ok(Math.abs((anchor?.startS as number) - 4 * i) < 0.2);
  }
  const plain = await convert(video, {
    converters: [transcriptionConverter({ transcriber, ffmpeg, frames: { everyS: 4 } })],
  });
  assert.deepEqual(plain.assets, []);
});
