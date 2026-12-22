import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildHeif, heifCoded } from "./support/heif.ts";
import { detectMediaType } from "../src/index.ts";
import { readHeader } from "../src/media.ts";
import { mediaFolder, skip, speech } from "./support/media.ts";

const { make } = mediaFolder();
const bytes = (...parts: (number[] | string)[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)),
  );
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le32 = (n: number) => u32(n).reverse();
const box = (type: string, ...body: (number[] | string)[]) => {
  const inner = bytes(...body);
  return [...bytes(u32(8 + inner.length), type), ...inner];
};
const zeros = (n: number): number[] => new Array(n).fill(0);
const mvhd = (version: 0 | 1, timescale: number, duration: number) =>
  version === 0
    ? box("mvhd", zeros(12), u32(timescale), u32(duration), zeros(80))
    : box("mvhd", [1], zeros(19), u32(timescale), u32(0), u32(duration), zeros(80));
const ftyp = box("ftyp", "isom", u32(0));
const wav = (size: number) =>
  bytes(
    ...["RIFF", le32(36), "WAVE", "fmt ", le32(16), [1, 0, 1, 0], le32(48000), le32(96000)],
    ...[[2, 0, 16, 0], "data", le32(size), zeros(10)],
  );

test("every type FFmpeg writes is named, by readHeader and by detectMediaType", {
  skip,
}, async (t) => {
  const sound = ["-f", "lavfi", "-i", "sine=duration=2"];
  const picture = ["-f", "lavfi", "-i", "color=size=64x48:duration=2:rate=10"];
  const files: [string, string, ...string[]][] = [
    ["a.wav", "audio/wav", ...sound],
    ["a.aiff", "audio/aiff", ...sound],
    ["a.flac", "audio/flac", ...sound],
    ["a.caf", "audio/x-caf", ...sound],
    ["a.ogg", "audio/ogg", ...sound],
    ["a.wma", "audio/x-ms-wma", ...sound],
    // The start of a Matroska file says nothing of what it holds, so sound alone has the type of video.
    ["a.mka", "video/x-matroska", ...sound],
    ["a.m4a", "audio/mp4", ...sound],
    ["a.mp3", "audio/mpeg", ...sound],
    ["plain.mp3", "audio/mpeg", ...sound, "-id3v2_version", "0", "-write_xing", "0"],
    ["a.aac", "audio/aac", ...sound],
    ["tagged.aac", "audio/aac", ...sound, "-write_id3v2", "1", "-metadata", "title=T"],
    ["v.mp4", "video/mp4", ...picture, "-c:v", "mpeg4"],
    ["v.mov", "video/quicktime", ...picture, "-c:v", "mpeg4"],
    ["v.3gp", "video/3gpp", ...picture, "-c:v", "mpeg4"],
    ["v.mkv", "video/x-matroska", ...picture, "-c:v", "mpeg4"],
    ["v.webm", "video/webm", ...picture, "-c:v", "libvpx"],
    ["v.avi", "video/x-msvideo", ...picture, "-c:v", "mpeg4"],
    ["v.flv", "video/x-flv", ...picture, "-c:v", "flv"],
    ["v.wmv", "video/x-ms-wmv", ...picture, "-c:v", "wmv2"],
    ["v.mpg", "video/mpeg", ...picture, "-c:v", "mpeg2video", "-r", "25"],
    ["v.ts", "video/mp2t", ...picture, "-c:v", "mpeg2video", "-r", "25"],
    ["v.ogv", "video/ogg", ...picture, "-c:v", "libtheora"],
    ...(
      [
        ["i.png", "image/png"],
        ["i.jpg", "image/jpeg"],
        ["i.gif", "image/gif"],
        ["i.bmp", "image/bmp"],
        ["i.tiff", "image/tiff"],
        ["i.webp", "image/webp"],
      ] as const
    ).map(([name, type]): [string, string, ...string[]] => [
      name,
      type,
      ...picture,
      "-frames:v",
      "1",
    ]),
  ];
  const timed = /\.(?:wav|m4a|mp4|mov|3gp)$/;
  for (const [name, expected, ...args] of files) {
    let path: string;
    try {
      path = make(name, ...args);
    } catch (e) {
      // Homebrew's FFmpeg leaves out some encoders. Linux and Windows make every file.
      const said = String((e as { stderr?: unknown }).stderr);
      if (process.platform !== "darwin" || !/encoder/i.test(said)) throw e;
      t.diagnostic(`${name}: this FFmpeg has no encoder for it`);
      continue;
    }
    const file = new Uint8Array(readFileSync(path));
    const header = readHeader(file);
    assert.equal(header?.mediaType, expected, name);
    assert.equal(await detectMediaType(file), expected, name);
    if (name.startsWith("i.")) {
      assert.deepEqual([header?.width, header?.height], [64, 48], name);
    } else if (timed.test(name)) {
      assert.ok(Math.abs((header?.durationS ?? 0) - 2) < 0.15, `${name}: ${header?.durationS}`);
    } else {
      assert.equal(header?.durationS, undefined, name);
    }
  }
});

test("a WAV's length comes from its header, when that says", () => {
  assert.ok(Math.abs((readHeader(readFileSync(speech))?.durationS ?? 0) - 7.44) < 0.1);
  assert.equal(readHeader(wav(96000))?.durationS, 1);
  for (const size of [0, 0xffffffff]) {
    assert.deepEqual(readHeader(wav(size)), { mediaType: "audio/wav" });
  }
  assert.deepEqual(readHeader(wav(96000).subarray(0, 30)), { mediaType: "audio/wav" });
});

test("an MP4's length is found wherever its movie header is, and only when it holds one", () => {
  const seconds = (...parts: number[][]) => readHeader(bytes(ftyp, ...parts))?.durationS;
  assert.equal(seconds(box("moov", mvhd(0, 1000, 12500))), 12.5);
  assert.equal(seconds(box("moov", mvhd(1, 600, 6000))), 10);
  assert.equal(seconds(box("mdat", "abcdefgh"), box("moov", mvhd(0, 1000, 12500))), 12.5);
  // The first bytes of a file are enough when they hold the movie header.
  assert.equal(seconds(box("moov", mvhd(0, 1000, 12500), zeros(500)).slice(0, 200)), 12.5);
  assert.equal(seconds(box("moov", mvhd(0, 1000, 0))), undefined); // fragmented
  assert.equal(seconds(box("moov", mvhd(0, 0, 5))), undefined);
  assert.equal(seconds(box("moov")), undefined);
  assert.equal(seconds(box("moov", mvhd(0, 1000, 12500)).slice(0, 30)), undefined);
  assert.equal(seconds([0, 0, 0, 3, ...bytes("moov")]), undefined);
});

test("other files, and bytes cut anywhere, give undefined or less, never an error", () => {
  for (const other of [
    "",
    "%PDF-1.7",
    "PK\x03\x04",
    "plain text",
    "RIFF\0\0\0\0ACON",
    "II",
    "BM",
  ]) {
    assert.equal(readHeader(bytes(other)), undefined, other);
  }
  assert.deepEqual(readHeader(bytes(box("ftyp", "heic", u32(0)))), { mediaType: "image/heic" });
  assert.equal(readHeader(bytes(box("ftyp", "avif", u32(0)))), undefined);
  assert.equal(readHeader(bytes(box("ftyp", "msf1", u32(0)))), undefined);
  const whole = bytes(ftyp, box("moov", mvhd(1, 600, 6000)));
  for (const file of [whole, wav(96000), readFileSync(speech).subarray(0, 100)]) {
    for (let n = 0; n < file.length; n++) readHeader(file.subarray(0, n));
  }
});

test("a HEIC or HEIF gives its type and the size it is shown at", async () => {
  const fixture = (name: string) =>
    readFileSync(new URL(`./fixtures/heif/${name}`, import.meta.url));
  const upright = fixture("report.heic");
  assert.deepEqual(readHeader(upright), { mediaType: "image/heic", width: 1275, height: 400 });
  assert.deepEqual(readHeader(fixture("report-turned.heic")), {
    mediaType: "image/heic",
    width: 400,
    height: 1275,
  });
  const coded = heifCoded(upright);
  const rotated = buildHeif([{ ...coded, rotation: 90 }]);
  assert.deepEqual(readHeader(rotated), { mediaType: "image/heic", width: 400, height: 1275 });
  const still = buildHeif([coded], { brand: "mif1" });
  assert.deepEqual(readHeader(still), { mediaType: "image/heif", width: 1275, height: 400 });
  for (const file of [upright, rotated, still]) {
    assert.equal(await detectMediaType(file), readHeader(file)?.mediaType);
  }
  for (let n = 0; n < rotated.length; n += 7) readHeader(rotated.subarray(0, n));
});

test("thousands of ID3 tags in a row do not break the reader", () => {
  const tag = Buffer.from("ID3\x04\0\0\0\0\0\0", "latin1");
  const flac = Buffer.from("fLaC");
  assert.deepEqual(readHeader(Buffer.concat([tag, tag, flac])), { mediaType: "audio/flac" });
  const many = Buffer.concat([...Array(100_000).fill(tag), flac]);
  assert.deepEqual(readHeader(many), { mediaType: "audio/mpeg" });
});
