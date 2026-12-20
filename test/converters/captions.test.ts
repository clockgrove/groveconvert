import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { captionsConverter } from "../../src/converters/captions.ts";
import { canonicalDocumentSchema } from "../../src/index.ts";
import { defaultLimits } from "../../src/limits.ts";
import { toCanonical } from "../../src/serialize.ts";
import { validate } from "../support/json-schema.ts";

const expectedMarkdown =
  "Welcome to the talk.\n\nAlice: Thanks for coming, everyone.\n\nFirst line of the cue\\\nsecond line of the cue\n";
const cueText = [
  "Welcome to the talk.",
  "Alice: Thanks for coming, everyone.",
  "First line of the cue\\\nsecond line of the cue",
];
const times = [
  { startS: 1, endS: 3.5 },
  { startS: 4, endS: 6.25 },
  { startS: 65, endS: 68.125 },
];

const input = (file: string, mediaType: string): ConverterInput => ({
  bytes: new Uint8Array(readFileSync(new URL(`../fixtures/captions/${file}`, import.meta.url))),
  mediaType,
  hints: {},
  limits: defaultLimits,
  depth: 0,
});

const run = async (file: string, mediaType: string) => {
  const result = await captionsConverter.convert(input(file, mediaType));
  const doc = toCanonical(result, mediaType, {
    name: "@clockgrove/groveconvert",
    version: "0.0.0",
    converter: "captions",
    leavesMachine: false,
  });
  return { result, doc };
};

for (const [file, mediaType] of [
  ["talk.vtt", "text/vtt"],
  ["talk.srt", "application/x-subrip"],
] as const) {
  test(`${file} converts to one timed segment per cue`, async () => {
    const { result, doc } = await run(file, mediaType);
    assert.equal(doc.markdown, expectedMarkdown);
    assert.deepEqual(
      doc.anchors,
      times.map((t, i) => ({ id: `a${i + 1}`, ...t })),
    );
    assert.equal(doc.segments.length, 3);
    doc.segments.forEach((s, i) => {
      assert.deepEqual(s.anchors, [`a${i + 1}`]);
      assert.equal(doc.markdown.slice(s.start, s.end), cueText[i]);
    });
    assert.deepEqual(doc.metadata, { mediaType, properties: { cueCount: 3 } });
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
  });

  test(`${file} estimate counts cues`, async () => {
    const est = await captionsConverter.estimate(input(file, mediaType));
    assert.equal(est.pages, 1);
    assert.equal(est.pagesExact, false);
  });
}

test("a broken cue is a warning and the rest converts", async () => {
  const text =
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nGood\n\n00:00:xx.000 --> 00:00:04.000\nBad\n";
  const result = await captionsConverter.convert({
    ...input("talk.vtt", "text/vtt"),
    bytes: new TextEncoder().encode(text),
  });
  assert.deepEqual(result.anchors, [{ id: "a1", startS: 1, endS: 2 }]);
  assert.ok(result.warnings.length > 0);
  assert.ok(result.warnings.every((w) => w.code === "caption_parse_error"));
});

test("cue tags are stripped until none is left, and a voice class list is read", async () => {
  const vtt =
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v.loud.slow Bob>Hi</v> <<c>b>bold</b> <<i>script>x\n";
  const result = await captionsConverter.convert({
    ...input("talk.vtt", "text/vtt"),
    bytes: new TextEncoder().encode(vtt),
  });
  const doc = toCanonical(result, "text/vtt", {
    name: "@clockgrove/groveconvert",
    version: "0.0.0",
    converter: "captions",
    leavesMachine: false,
  });
  assert.equal(doc.markdown, "Bob: Hi bold x\n");
});

test("a long run of dots after <v is matched in linear time", async () => {
  const vtt = `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v${".".repeat(50_000)}!\n`;
  const started = Date.now();
  await captionsConverter.convert({
    ...input("talk.vtt", "text/vtt"),
    bytes: new TextEncoder().encode(vtt),
  });
  assert.ok(Date.now() - started < 2000);
});
