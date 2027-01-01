import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { cpus } from "node:os";
import { test } from "node:test";
import {
  audioChunks,
  decodeAudio,
  type DeviceReport,
  loadTranscriber,
  type SpeechModelId,
  speechModelInstalled,
  speechModels,
  transcribe,
} from "../../src/media.ts";
import { speech } from "../support/media.ts";

/** A folder with the models; the release suite's speech job fills it with `installSpeechModel`. */
const modelsDir = process.env.GROVECONVERT_TEST_MODELS;
const skip = modelsDir ? false : "set GROVECONVERT_TEST_MODELS to a folder with the speech models";
const only = process.env.GROVECONVERT_TEST_MODEL;
const models = (Object.keys(speechModels) as SpeechModelId[]).filter((m) => !only || m === only);
if (only) assert.deepEqual(models, [only]);

const words = (text: string) => text.toLowerCase().match(/[a-z']+/g) ?? [];
const said = words(
  "Well, I don't wish to see it any more, observed Phoebe, turning away her eyes. It is certainly very like the old portrait.",
);

for (const model of models) {
  test(`${model} transcribes speech, whole and over a long recording`, {
    skip,
    timeout: 900_000,
  }, async (t) => {
    const nano = model === "cohere-transcribe-2.0-nano";
    const where = { ...(nano ? {} : { model }), modelsDir: modelsDir as string };
    assert.ok(await speechModelInstalled(where));
    const devices: DeviceReport[] = [];
    const transcriber = await loadTranscriber({ ...where, onDevice: (d) => devices.push(d) });
    assert.equal(transcriber.id, model);
    const once = await transcribe({ path: speech }, { transcriber });
    if (process.platform === "win32" && process.arch === "x64") {
      const require = createRequire(import.meta.url);
      const runtime = createRequire(require.resolve("@huggingface/transformers")).resolve(
        "onnxruntime-node",
      );
      const expected = join(dirname(runtime), "../bin/napi-v6/win32/x64/onnxruntime.dll");
      const { sharedObjects } = process.report.getReport() as { sharedObjects: string[] };
      assert.deepEqual(
        sharedObjects
          .filter((path) => basename(path).toLowerCase() === "onnxruntime.dll")
          .map((path) => path.toLowerCase()),
        [expected.toLowerCase()],
      );
    }
    console.log(JSON.stringify({ model, devices, segments: once.segments }));
    assert.deepEqual(words(once.segments.map((s) => s.text).join(" ")), said);
    const { languages } = speechModels[model];
    // A model for several languages that cannot tell which it heard leaves the language out.
    assert.equal(once.language, languages === "many" || languages.length === 1 ? "en" : undefined);
    assert.ok(devices.length > 0);
    if (nano) {
      assert.deepEqual(devices, [
        { component: "cohere", provider: "cpu", verified: true, fallback: false },
      ]);
      assert.equal(once.segments.length, 2);
      assert.deepEqual(once.warnings, []);
      const unsupported = await transcribe({ path: speech }, { transcriber, language: "ru" });
      assert.equal(unsupported.language, "ru");
      assert.deepEqual(
        unsupported.warnings.map((w) => w.code),
        ["language_unsupported"],
      );
      assert.match(unsupported.warnings[0]?.message ?? "", /Parakeet.*Whisper/);
    }

    // The same words nine times over, so that they cross every window edge the model has.
    const { samples } = await decodeAudio({ path: speech }, { sampleRate: 16000 });
    const lengthS = samples.length / 16000;
    async function* recording() {
      for (let i = 0; i < 9; i++) {
        for await (const c of audioChunks({ path: speech }, { sampleRate: 16000, chunkS: 2 })) {
          yield { ...c, startS: i * lengthS + (c.startS as number) };
        }
      }
    }
    const long = await transcriber.transcribe(recording());
    const heard = words(long.segments.map((s) => s.text).join(" "));
    const count = heard.filter((w) => w === "portrait").length;
    if (nano) {
      assert.equal(count, 9);
      // The same recording gives both “any more” and “anymore” in different windows.
      assert.deepEqual(
        heard.flatMap((word) => (word === "anymore" ? ["any", "more"] : [word])),
        Array(9).fill(said).flat(),
      );
      assert.deepEqual(long.warnings, []);
    }
    if (long.warnings.some((w) => w.code === "speech_may_be_missing")) {
      // What the warning says does happen here, so the count is reported and not checked.
      t.diagnostic(
        `NOT CHECKED: ${cpus()[0]?.model} lacks VNNI; "portrait" is heard ${count} of 9`,
      );
    } else {
      assert.ok(count >= 8 && count <= 10, `"portrait" is heard ${count} times in 9`);
      assert.ok(Math.abs(heard.length - 9 * said.length) <= 20, `${heard.length} words`);
    }
    for (const [i, s] of long.segments.entries()) {
      assert.ok(s.startS >= (long.segments[i - 1]?.startS ?? 0) && s.endS >= s.startS);
      assert.ok(s.endS <= 9 * lengthS + 0.01);
    }

    const silence = await transcriber.transcribe({
      samples: new Float32Array(48000),
      sampleRate: 16000,
    });
    assert.deepEqual(silence.segments, []);
  });
}
