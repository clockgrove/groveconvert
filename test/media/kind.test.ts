import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { mediaHeadBytes, mediaKind } from "../../src/media.ts";
import { speech } from "../support/media.ts";

const head = (text: string, length = 400) => {
  const b = Buffer.alloc(length);
  b.write(text, "latin1");
  return new Uint8Array(b);
};

test("without bytes the name decides, and says when it cannot", () => {
  assert.equal(mediaKind("a/b.c/Talk.MP3"), "audio");
  assert.equal(mediaKind("clip.mov"), "video");
  assert.equal(mediaKind("clip.ts"), "unsure");
  assert.equal(mediaKind("clip.mts"), "unsure");
  for (const name of ["notes.txt", "mp3", "x.mp3/readme", ""]) {
    assert.equal(mediaKind(name), undefined);
  }
});

test("the bytes win over the name", () => {
  const transport = new Uint8Array(400);
  transport[0] = transport[188] = 0x47;
  const bluray = new Uint8Array(400);
  bluray[4] = bluray[196] = 0x47;
  const cases: [string, Uint8Array, string | undefined][] = [
    ["x.mp4", readFileSync(speech).subarray(0, mediaHeadBytes), "audio"],
    ["x.wav", head("RIFF\0\0\0\0AVI "), "video"],
    ["x.mp4", head("RIFF\0\0\0\0WEBP"), undefined],
    ["x.bin", head("ID3\x04"), "audio"],
    ["x.bin", head("\xff\xfb\x90\x64"), "audio"],
    ["x.bin", head("\xff\xf1\x50\x80"), "audio"],
    ["notes.txt", head("\xff\xfeh\0i\0"), undefined],
    ["x.mp4", head("\0\0\0\x20ftypM4A "), "audio"],
    ["x.mp4", head("\0\0\0\x20ftypheic"), undefined],
    ["x.m4a", head("\0\0\0\x20ftypisom"), "audio"],
    ["x", head("\0\0\0\x20ftypisom"), "video"],
    ["x.mka", head("\x1a\x45\xdf\xa3"), "audio"],
    ["x.webm", head("\x1a\x45\xdf\xa3"), "video"],
    ["x.ogg", head(`OggS${"\0".repeat(24)}\x80theora`), "video"],
    ["x.ogv", head(`OggS${"\0".repeat(24)}OpusHead`), "audio"],
    ["x.ts", transport, "video"],
    ["x.mts", bluray, "video"],
    ["x.ts", head("export const a = 1;"), undefined],
    ["x.mp4", head("%PDF-1.7"), undefined],
    ["x.mp4", head("unknown"), "video"],
    ["x.ts", new Uint8Array(0), undefined],
  ];
  for (const [name, bytes, kind] of cases) assert.equal(mediaKind(name, bytes), kind, name);
});
