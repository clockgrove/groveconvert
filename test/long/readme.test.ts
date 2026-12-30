import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ffmpeg, skip, speech } from "../support/media.ts";
import { blocks, downloads, repoRoot, runCommand, samples, shellLines } from "../support/readme.ts";

/** The samples that load a speech model run where one is installed, as in the release suite. */
const models = process.env.GROVECONVERT_TEST_MODELS;
const needsModel = (command: string) => /^node (?:transcribe|subtitles)\.mjs /.test(command);

/** A file the detector takes for a WAV recording, and one it takes for an MP4 video. */
function writeRecordings(dir: string) {
  const wav = Buffer.alloc(44 + 8000, 128);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + 8000, 4);
  wav.write("WAVEfmt ", 8);
  wav.write("data", 36);
  fs.writeFileSync(path.join(dir, "call.wav"), wav);
  const mp4 = Buffer.alloc(32);
  mp4.writeUInt32BE(32, 0);
  mp4.write("ftypisom", 4);
  mp4.writeUInt32BE(0x200, 12);
  mp4.write("isomiso2mp41", 16);
  fs.writeFileSync(path.join(dir, "clip.mp4"), mp4);
}

/** The samples that send a recording to Azure Content Understanding get its canned reply instead. */
const azureReply = pathToFileURL(
  path.join(repoRoot, "test", "support", "azure-content-reply.ts"),
).href;
/** The sample that captures a page gets a recorded reply. */
const captureReply = pathToFileURL(path.join(repoRoot, "test", "support", "capture-reply.ts")).href;
/** The samples that transcribe with a hosted service get a recorded reply. */
const serviceReply = pathToFileURL(path.join(repoRoot, "test", "support", "service-reply.ts")).href;
const azureEnv = {
  AZURE_CU_ENDPOINT: "https://example.cognitiveservices.azure.com",
  AZURE_CU_KEY: "key",
};
const sendsRecording = (command: string) => /^node (?:transcript|video)\.mjs /.test(command);

test("the commands and the code that open the README run", () => {
  const dir = fs.mkdtempSync(path.join(repoRoot, "test", ".readme-"));
  try {
    const pdf = path.join(repoRoot, "benchmark", "files", "invoices.pdf");
    fs.copyFileSync(pdf, path.join(dir, "report.pdf"));
    const scan = path.join(repoRoot, "benchmark", "files", "letter-scan.jpg");
    fs.copyFileSync(scan, path.join(dir, "scan.jpg"));
    const captions = path.join(repoRoot, "test", "fixtures", "captions", "talk.vtt");
    fs.copyFileSync(captions, path.join(dir, "talk.vtt"));
    const commands = shellLines.filter((line) => line.startsWith("npx -y "));
    assert.equal(commands.length, 6);
    for (const command of commands) assert.notEqual(runCommand(command, dir), "", command);
    const run = (file: string) => runCommand(commands.find((c) => c.includes(file)) ?? "", dir);
    assert.match(run("scan.jpg"), /^# Lease Renewal$/m);
    assert.match(run("talk.vtt"), /"cite":"00:00:01–00:01:08"/);

    const code = blocks.find((b) => b.saveAs === "convert.mjs");
    fs.writeFileSync(path.join(dir, "convert.mjs"), code?.body ?? "");
    assert.match(runCommand("node convert.mjs", dir), /^page 1 /m);

    const compare = blocks.find((b) => b.saveAs === "compare.mjs" && b.lang === "js");
    fs.writeFileSync(path.join(dir, "compare.mjs"), compare?.body ?? "");
    const reply = pathToFileURL(path.join(repoRoot, "test", "support", "context-reply.ts")).href;
    const both = runCommand("node compare.mjs", dir, [reply], "key");
    assert.match(both, /^liteparse@\d+ left the machine: false$/m);
    assert.match(both, /^context-dev@\d+ left the machine: true\n# Scanned invoice$/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A test picture with speech: docs/media.md takes frames from one of 8 seconds. */
const videoOf = (seconds: number) => [
  ...["-nostdin", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=d=${seconds}:r=10`],
  ...["-i", speech, "-c:v", "mpeg4", "-c:a", "aac"],
];

test("every sample runs and prints what is shown", () => {
  const dir = fs.mkdtempSync(path.join(repoRoot, "test", ".readme-"));
  try {
    for (const block of samples.filter((b) => b.lang === "js" && b.saveAs)) {
      const file = path.join(dir, block.saveAs as string);
      if (!fs.existsSync(file)) fs.writeFileSync(file, block.body);
    }
    for (const file of downloads) fs.copyFileSync(file, path.join(dir, path.basename(file)));
    writeRecordings(dir);
    if (models) fs.symlinkSync(path.resolve(models), path.join(dir, "models"), "junction");

    const runs = samples.filter((b) => b.lang === "console");
    assert.equal(runs.length, 17);
    for (const block of runs) {
      const [first, ...output] = block.body.trimEnd().split("\n");
      const command = /^\$ (.+)$/.exec(first as string)?.[1];
      assert.ok(command, `a console block starts with "$ ": ${first}`);
      if (needsModel(command) && !models) continue;
      if (command.startsWith("node frames.mjs ")) {
        if (skip) continue;
        execFileSync(ffmpeg, [...videoOf(8), path.join(dir, "clip.mp4")]);
      }
      // The recorded reply is about a video of this length.
      if (command.startsWith("node watch.mjs ")) {
        if (skip) continue;
        execFileSync(ffmpeg, [...videoOf(22), path.join(dir, "review.mp4")]);
      }
      const printed = sendsRecording(command)
        ? runCommand(command, dir, [azureReply], undefined, azureEnv)
        : command.startsWith("node page.mjs ")
          ? runCommand(command, dir, [captureReply], "key")
          : /^node (?:cloud|my-scribe)\.mjs /.test(command)
            ? runCommand(command, dir, [serviceReply], undefined, { ELEVENLABS_API_KEY: "key" })
            : command.startsWith("node watch.mjs ")
              ? runCommand(command, dir, [serviceReply], undefined, { OPENROUTER_API_KEY: "key" })
              : runCommand(command, dir);
      assert.equal(printed.trimEnd(), output.join("\n"), command);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
