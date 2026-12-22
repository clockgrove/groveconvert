import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert } from "../../src/index.ts";
import { parseCaptions } from "../../src/media.ts";

const cue = (from: number, to: number, text: string) =>
  `00:00:0${from}.000 --> 00:00:0${to}.000\n${text}\n\n`;
const vtt = (...cues: string[]) => `WEBVTT\n\n${cues.join("")}`;
const texts = async (text: string) => (await parseCaptions(text)).segments.map((s) => s.text);

test("cues are plain text, with the speaker apart", async () => {
  for (const file of ["talk.vtt", "talk.srt"]) {
    const url = new URL(`../fixtures/captions/${file}`, import.meta.url);
    const { segments, warnings } = await parseCaptions(readFileSync(url, "utf8"));
    assert.deepEqual(warnings, []);
    assert.equal(segments.length, 3);
    assert.deepEqual(
      segments[1],
      file === "talk.vtt"
        ? { startS: 4, endS: 6.25, text: "Thanks for coming, everyone.", speaker: "Alice" }
        : { startS: 4, endS: 6.25, text: "Alice: Thanks for coming, everyone." },
    );
    assert.equal(segments[2]?.text, "First line of the cue\nsecond line of the cue");
  }
});

test("character references are decoded once, by name and number", async () => {
  const raw = "It&#39;s &quot;5 &lt; 6&quot; &#x2013; *really* &amp;amp; &eacute;&nope; AT&T";
  assert.deepEqual(await texts(vtt(cue(1, 2, raw))), [
    `It's "5 < 6" – *really* &amp; é&nope; AT&T`,
  ]);
  const doc = await convert(new TextEncoder().encode(vtt(cue(1, 2, "It&#39;s &quot;so&quot;"))));
  assert.equal(doc.markdown, 'It\'s "so"\n');
});

test("a cue with two voices is a segment for each", async () => {
  const text = vtt(cue(1, 2, "<v Ann &amp; Bo>Hi</v>\n<v.loud Cy>Yo <i>there</i>"));
  assert.deepEqual((await parseCaptions(text)).segments, [
    { startS: 1, endS: 2, text: "Hi", speaker: "Ann & Bo" },
    { startS: 1, endS: 2, text: "Yo there", speaker: "Cy" },
  ]);
  const doc = await convert(new TextEncoder().encode(text));
  assert.equal(doc.markdown, "Ann & Bo: Hi\\\nCy: Yo there\n");
});

test("rolling captions are read once", async () => {
  const rolling = vtt(
    cue(0, 1, "hello<00:00:00.500><c> there</c>"),
    cue(1, 2, "hello there\n&nbsp;"),
    cue(2, 3, "hello there\nhow are you"),
    cue(3, 4, "how are you"),
    cue(4, 5, "how are you\nfine"),
  );
  assert.deepEqual(await texts(rolling), ["hello there", "how are you", "fine"]);
});

test("text that is not captions fails, and an empty file does not", async () => {
  const notCaptions = { code: "convert_failed", details: { reason: "not_captions" } };
  for (const type of ["vtt", "srt"] as const) {
    await assert.rejects(parseCaptions("Dear all,\n\nNo.\n", { type }), notCaptions);
    assert.deepEqual((await parseCaptions("\uFEFF \n", { type })).segments, []);
  }
  assert.deepEqual((await parseCaptions("WEBVTT\n")).segments, []);
  const bytes = new TextEncoder().encode("Dear all,\n\nNo captions here.\n");
  await assert.rejects(convert(bytes, { name: "a.srt" }), { code: "convert_failed" });
  assert.equal((await convert(new Uint8Array(0), { name: "a.srt" })).markdown, "");
});
