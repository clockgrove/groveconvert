import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { dir, run } from "../support/skills.ts";

test("the local examples run and use no network", () => {
  assert.match(run("convert.mjs").stdout, /\w/);
  assert.match(run("index-file.mjs").stdout, /^page 1/m);
  assert.match(run("token-chunks.mjs").stdout, /^\d+ "/);
  run("save-assets.mjs");
  assert.ok(fs.readdirSync(path.join(dir, "assets")).length > 0);
  assert.match(run("csv-verbatim.mjs").stdout, /apple,1\.20[\s\S]*csv-verbatim@1/);

  assert.equal(
    run("csv-no-table.mjs").stdout,
    "item: apple; price: 1.20\n\nitem: pear; price: 0.95\n\n",
  );

  assert.match(run("convert-folder.mjs").stderr, /old\.doc: unsupported_media[\s\S]*1 failed/);
  const out = path.join("out", "sub", "note.eml.json");
  assert.ok(fs.existsSync(path.join(dir, out)));
  run("validate.mjs", [out]);
});

test("the hosted examples construct their converters and send nothing without a key", async () => {
  const { stderr } = run("hosted.mjs");
  assert.match(stderr, /1 pages, 1 requests, cost \$/);
  assert.match(stderr, /credential_missing/);
  assert.match(run("capture.mjs").stderr, /credential_missing/);
  const services = [
    "elevenlabs",
    "assemblyai",
    "deepgram",
    "openrouter-media",
    "vercel-media",
    "cloudflare-media",
    "vision",
    "mistral",
    "reducto",
    "azure-layout",
    "azure-media",
    "google",
    "textract",
    "whole-document",
  ];
  for (const name of services) run(`${name}.mjs`);
});
