import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  defaultSpeechModel,
  installSpeechModel,
  loadTranscriber,
  speechModelInstalled,
  speechModels,
} from "../../src/media.ts";
import { mediaFolder } from "../support/media.ts";

const { dir } = mediaFolder();

test("every model file is pinned to a commit, a hash and a size", () => {
  assert.equal(defaultSpeechModel, "cohere-transcribe-2.0-nano");
  assert.equal(speechModels[defaultSpeechModel].bytes, 547274039);
  for (const [id, model] of Object.entries(speechModels)) {
    assert.equal(model.id, id);
    assert.equal(
      model.bytes,
      model.files.reduce((sum, f) => sum + f.bytes, 0),
    );
    for (const f of model.files) {
      assert.match(f.sha256, /^[0-9a-f]{64}$/);
      assert.ok(Number.isSafeInteger(f.bytes) && f.bytes > 0);
      const [first, ...others] = f.urls;
      assert.match(
        first ?? "",
        /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\//,
      );
      const tag: string =
        id === defaultSpeechModel ? "models-cohere-transcribe-nano" : "models-parakeet-v3";
      const copy: string = `https://github.com/clockgrove/groveconvert/releases/download/${tag}/${f.path.replaceAll("/", "_")}`;
      assert.deepEqual(others, id === "whisper-large-v3-turbo" ? [] : [copy]);
    }
  }
});

test("a missing model is named, and one with its files loads without its package", async () => {
  const model = "parakeet-tdt-0.6b-v3";
  const where = { model, modelsDir: join(dir, "models") } as const;
  await assert.rejects(loadTranscriber(where), (e: { code: string; details: object }) => {
    assert.equal(e.code, "unavailable");
    assert.deepEqual(e.details, {
      reason: "model_missing",
      model,
      missing: speechModels[model].files.map((f) => `${f.folder}/${f.path}`),
    });
    return true;
  });
  // Files of the right size but the wrong bytes: loading checks sizes only, the full check reads them.
  for (const f of speechModels[model].files) {
    const path = join(where.modelsDir, f.folder, f.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    truncateSync(path, f.bytes);
  }
  const transcriber = await loadTranscriber(where);
  assert.equal(transcriber.id, model);
  assert.equal(transcriber.revision, speechModels[model].revision);
  assert.equal(transcriber.leavesMachine, false);
  assert.equal(await speechModelInstalled(where), false);
  await assert.rejects(loadTranscriber({ ...where, model: "other" as never }), {
    code: "invalid_input",
  });
  for (const device of ["auto", "cpu", "coreml"] as const) {
    assert.equal((await loadTranscriber({ ...where, device })).id, model);
  }
  await assert.rejects(loadTranscriber({ ...where, device: "gpu" as never }), {
    code: "invalid_input",
  });
});

test("a download with the wrong bytes is refused and leaves nothing", async (t) => {
  const modelsDir = join(dir, "downloads");
  const asked: string[] = [];
  let status = 200;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    return new Response("wrong", { status });
  });
  const first = speechModels[defaultSpeechModel].files[0];
  assert.ok(first);
  for (const why of [/does not match its pinned hash/, /HTTP 503/]) {
    await assert.rejects(installSpeechModel({ modelsDir }), (e: Error & { details: object }) => {
      assert.match(e.message, why);
      assert.deepEqual(e.details, {
        reason: "download_failed",
        file: `${first.folder}/${first.path}`,
        urls: first.urls,
      });
      return true;
    });
    status = 503;
  }
  assert.deepEqual(asked, [...first.urls, ...first.urls]);
  assert.ok(existsSync(join(modelsDir, first.folder)));
  assert.deepEqual(readdirSync(join(modelsDir, first.folder)), []);
});

test("a file comes from the second source when the first cannot be reached", async (t) => {
  const modelsDir = join(dir, "second");
  const [first] = speechModels[defaultSpeechModel].files;
  assert.ok(first);
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(url);
    if (asked.length === 1) throw new TypeError("fetch failed");
    return new Response("wrong");
  });
  await assert.rejects(installSpeechModel({ modelsDir }), /does not match its pinned hash/);
  assert.deepEqual(asked, first.urls);
});
