import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8 } from "fflate";
import type { ConverterInput } from "../../src/converter.ts";
import { captionsConverter } from "../../src/converters/captions.ts";
import { canonicalDocumentSchema, convert, markdownToText } from "../../src/index.ts";
import { defaultLimits } from "../../src/limits.ts";
import { parseCaptions } from "../../src/media.ts";
import { toCanonical } from "../../src/serialize.ts";
import { threadTime } from "../support/cpu.ts";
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
  const took = threadTime();
  await captionsConverter.convert({
    ...input("talk.vtt", "text/vtt"),
    bytes: new TextEncoder().encode(vtt),
  });
  assert.ok(took() < 2000, `${took()} ms`);
});

test("rolling captions are read once, and an ordinary repeated line is kept", async () => {
  const cue = (from: number, to: number, text: string) =>
    `00:00:0${from}.000 --> 00:00:0${to}.000\n${text}\n\n`;
  const rolling = await convert(
    strToU8(
      `WEBVTT\n\n${cue(0, 1, "hello<00:00:00.500><c> there</c>")}${cue(1, 2, "hello there\n&nbsp;")}${cue(2, 3, "hello there\nhow are you")}${cue(3, 4, "how are you")}${cue(4, 5, "how are you\nfine")}`,
    ),
    { name: "a.vtt" },
  );
  assert.equal(rolling.markdown, "hello there\n\nhow are you\n\nfine\n");
  assert.deepEqual(
    rolling.anchors.map((a) => "startS" in a && [a.startS, a.endS]),
    [
      [0, 1],
      [2, 3],
      [4, 5],
    ],
  );
  const chorus = await convert(
    strToU8(
      `WEBVTT\n\n${cue(0, 1, "No.")}${cue(1, 2, "No.")}${cue(2, 3, "Why?")}${cue(3, 4, "Because.")}${cue(4, 5, "Fine.")}`,
    ),
    { name: "a.vtt" },
  );
  assert.equal(chorus.markdown, "No.\n\nNo.\n\nWhy?\n\nBecause.\n\nFine.\n");
});

const podcast = JSON.stringify({
  version: "1.0.0",
  segments: [
    { speaker: "Ana", startTime: 0.5, endTime: 0.75, body: "Hello & *welcome*" },
    { startTime: 1, endTime: 2, body: "to the show." },
    { endTime: 3, body: "no start" },
    { startTime: 4, endTime: 5, body: " " },
  ],
});

test("a Podcasting 2.0 JSON transcript converts like captions, told by its shape", async () => {
  for (const options of [
    { name: "a.json" },
    { hints: { mediaType: "application/json" } },
    { name: "transcript" },
  ]) {
    const doc = await convert(Buffer.from(podcast), options);
    assert.equal(markdownToText(doc.markdown), "Ana: Hello & *welcome*\n\nto the show.");
    assert.deepEqual(
      doc.anchors.map((a) => [a.startS, a.endS]),
      [
        [0.5, 0.75],
        [1, 2],
      ],
    );
    assert.deepEqual(
      doc.warnings.map((w) => [w.code, w.message.slice(0, 9)]),
      [
        ["caption_parse_error", "segment 3"],
        ["caption_parse_error", "segment 4"],
      ],
    );
  }
  const { segments } = await parseCaptions(podcast);
  assert.deepEqual(segments, [
    { startS: 0.5, endS: 0.75, text: "Hello & *welcome*", speaker: "Ana" },
    { startS: 1, endS: 2, text: "to the show." },
  ]);
});

test("other JSON stays JSON", async () => {
  for (const json of [
    '{"segments": []}',
    '{"segments": [{"startTime": "noon", "body": "x"}]}',
    '[{"startTime": 1, "endTime": 2, "body": "x", "segments": 1}]',
    '{"segments": [{"startTime": 1, "endTime": 2, "body": "x"}',
  ]) {
    const doc = await convert(Buffer.from(json), { name: "a.json" });
    assert.equal(doc.markdown.trim(), `\`\`\`json\n${json}\n\`\`\``);
  }
});

test("a transcript with an entry for each word becomes phrases, and a missing end is filled in", async () => {
  const word = (speaker: string, startTime: number, body: string, endTime?: number) => ({
    speaker,
    startTime,
    body,
    endTime,
  });
  const { segments } = await parseCaptions(
    JSON.stringify({
      segments: [
        word("Ana", 0.5, "I", 0.75),
        word("Ana", 1, "am"),
        word("Ana", 1.5, "here.\n", 2),
        word("Ana", 2, "Are", 2.1),
        word("Ana", 2.2, "you?", 2.5),
        word("Bo", 2.75, "Yes", 3),
        word("Bo", 9, "wait"),
      ],
    }),
  );
  assert.deepEqual(segments, [
    { startS: 0.5, endS: 2, speaker: "Ana", text: "I am here." },
    { startS: 2, endS: 2.5, speaker: "Ana", text: "Are you?" },
    { startS: 2.75, endS: 3, speaker: "Bo", text: "Yes" },
    { startS: 9, endS: 9, speaker: "Bo", text: "wait" },
  ]);
  const lines = [word("Ana", 0, "Hello there."), word("Bo", 4, "Hi to you.", 6)];
  assert.deepEqual(
    (await parseCaptions(JSON.stringify({ segments: lines }))).segments.map((s) => s.endS),
    [4, 6],
  );
});
