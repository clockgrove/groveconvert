import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  heifCodedSize,
  heifMetadataBlocks,
  heifPictures,
  heifSize,
  heifType,
} from "../src/heif.ts";
import { refuseHugeImage } from "../src/image-size.ts";
import { resolveLimits } from "../src/limits.ts";
import { buildHeif, heifCoded } from "./support/heif.ts";

const fixture = (file: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/heif/${file}`, import.meta.url)));
const upright = fixture("report.heic");
const turned = fixture("report-turned.heic");
const coded = heifCoded(upright);

const ftyp = (brand: string) =>
  Uint8Array.from([
    0,
    0,
    0,
    24,
    ...Buffer.from(`ftyp${brand}`),
    0,
    0,
    0,
    0,
    ...Buffer.from("mif1heic"),
  ]);

test("the major brand names the type of a still picture, and nothing else is one", () => {
  assert.equal(heifType(ftyp("heic")), "image/heic");
  assert.equal(heifType(ftyp("heix")), "image/heic");
  assert.equal(heifType(ftyp("mif1")), "image/heif");
  for (const other of ["avif", "avis", "hevc", "msf1", "isom", "mp42"]) {
    assert.equal(heifType(ftyp(other)), undefined, other);
  }
  assert.equal(heifType(upright), "image/heic");
  assert.equal(heifType(new Uint8Array(3)), undefined);
});

test("the fixtures show a picture of the size the crop leaves, and not the alpha plane", () => {
  assert.deepEqual(heifPictures(upright), [{ id: 1, width: 1275, height: 400, primary: true }]);
  assert.deepEqual(heifSize(upright), [1275, 400]);
  assert.deepEqual(heifSize(turned), [400, 1275]);
  assert.equal(coded.width, 1280);
});

test("a quarter turn swaps the size and a half turn does not", () => {
  for (const [rotation, size] of [
    [0, [1275, 400]],
    [90, [400, 1275]],
    [180, [1275, 400]],
    [270, [400, 1275]],
  ] as const) {
    assert.deepEqual(heifSize(buildHeif([{ ...coded, rotation }])), size, `${rotation}`);
  }
  const bare = { hvcC: coded.hvcC, data: coded.data, width: 640, height: 480 };
  assert.deepEqual(heifSize(buildHeif([{ ...bare, rotation: 90 }])), [480, 640]);
});

test("two pictures list both, in order, with the primary one flagged", () => {
  const a = { ...coded, width: 100, height: 50, clap: undefined };
  const b = { ...coded, width: 30, height: 20, clap: undefined };
  const file = buildHeif([a, b], { primary: 1 });
  assert.deepEqual(heifPictures(file), [
    { id: 1, width: 100, height: 50, primary: false },
    { id: 2, width: 30, height: 20, primary: true },
  ]);
  assert.deepEqual(heifSize(file), [30, 20]);
});

test("hidden pictures and thumbnails are not listed", () => {
  const small = { ...coded, width: 64, height: 16, clap: undefined };
  const file = buildHeif([coded, { ...small, hidden: true }, { ...small, thumbnailOf: 0 }]);
  assert.deepEqual(heifPictures(file), [{ id: 1, width: 1275, height: 400, primary: true }]);
});

test("a file with no primary picture in its list gives no size", () => {
  const file = buildHeif([coded, { ...coded, hidden: true }], { primary: 1 });
  assert.equal(heifSize(file), undefined);
});

test("Exif and XMP come out whole: the TIFF block and the packet", () => {
  const exif = Buffer.from("II*\0\x08\0\0\0\0\0\0\0\0\0", "latin1");
  const file = buildHeif([coded], { exif, xmp: "<x:xmpmeta/>" });
  const blocks = heifMetadataBlocks(file);
  assert.deepEqual(Buffer.from(blocks?.exif ?? []), exif);
  assert.equal(Buffer.from(blocks?.xmp ?? []).toString("utf8"), "<x:xmpmeta/>");
  assert.deepEqual(heifMetadataBlocks(upright), {});
  assert.deepEqual(heifMetadataBlocks(buildHeif([coded])), {});
});

test("a block longer than a JPEG segment comes out whole", () => {
  const big = `<x:xmpmeta/>${" ".repeat(70000)}`;
  const exif = Buffer.concat([Buffer.from("MM\0*\0\0\0\x08"), Buffer.alloc(70000)]);
  const blocks = heifMetadataBlocks(buildHeif([coded], { xmp: big, exif }));
  assert.equal(blocks?.xmp?.length, big.length);
  assert.equal(blocks?.exif?.length, exif.length);
});

test("bytes cut anywhere, or garbled, give nothing and never an error", () => {
  const whole = buildHeif([coded, { ...coded, thumbnailOf: 0 }], {
    exif: Buffer.from("MM\0*\0\0\0\x08"),
    xmp: "<x/>",
  });
  for (let n = 0; n < whole.length; n += n < 400 ? 1 : 53) {
    const cut = whole.subarray(0, n);
    heifType(cut);
    heifPictures(cut);
    heifSize(cut);
    heifMetadataBlocks(cut);
  }
  assert.equal(heifPictures(whole.subarray(0, 100)), undefined);
  let seed = 7;
  for (let i = 0; i < 300; i++) {
    const bent = Uint8Array.from(whole.subarray(0, 600));
    for (let k = 0; k < 4; k++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      bent[seed % bent.length] = seed >> 8;
    }
    heifPictures(bent);
    heifMetadataBlocks(bent);
  }
  assert.equal(heifPictures(new Uint8Array(0)), undefined);
  assert.equal(heifPictures(Buffer.from("not a picture at all")), undefined);
});

test("the memory guard takes the coded size of a picture cropped small, as the decoder does", () => {
  const clap = new Uint8Array(32);
  const view = new DataView(clap.buffer);
  for (const [at, n] of [
    [0, 8],
    [4, 1],
    [8, 8],
    [12, 1],
    [20, 1],
    [28, 1],
  ] as const) {
    view.setUint32(at, n);
  }
  const cropped = buildHeif([{ ...coded, clap }]);
  assert.deepEqual(heifSize(cropped), [8, 8]);
  assert.deepEqual(heifCodedSize(cropped), [1280, 400]);
  assert.throws(
    () => refuseHugeImage(cropped, "image/heic", resolveLimits({ maxMemoryMb: 1 })),
    /1280 x 400/,
  );
  assert.deepEqual(heifCodedSize(upright), [1280, 400]);
});

test("the main picture keeps its size when an HDR rendition is made from it", () => {
  const hdr = buildHeif([coded, { ...coded, hidden: true }], { gainMap: true });
  assert.deepEqual(heifPictures(hdr), [{ id: 1, width: 1275, height: 400, primary: true }]);
  assert.deepEqual(heifCodedSize(hdr), [1280, 400]);
});

test("a small file that claims hundreds of millions of empty extents is read at once, in little memory", () => {
  const u16 = (n: number) => Buffer.from([n >> 8, n & 255]);
  const box = (type: string, ...body: Uint8Array[]) => {
    const inner = Buffer.concat(body);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(inner.length + 8);
    return Buffer.concat([size, Buffer.from(type), inner]);
  };
  const plain = Buffer.alloc(4);
  const infe = box("infe", Buffer.from([2, 0, 0, 0]), u16(1), u16(0), Buffer.from("hvc1\0"));
  // Every size is 0, so an extent takes no bytes.
  const items = Array.from({ length: 10_000 }, (_, i) => [u16(i + 1), u16(0), u16(65535)]).flat();
  const file = Buffer.concat([
    ftyp("heic"),
    box(
      "meta",
      plain,
      box("pitm", plain, u16(1)),
      box("iinf", plain, u16(1), infe),
      box("iloc", plain, u16(0), u16(10_000), ...items),
    ),
  ]);
  assert.ok(file.length < 61_000);
  // In a process of its own, so that a miss fails here and does not take the machine's memory.
  const run = spawnSync(
    process.execPath,
    [
      "--max-old-space-size=128",
      "--input-type=module",
      "-e",
      `import { readFileSync } from "node:fs";
      const { readHeader } = await import(${JSON.stringify(new URL("../src/header.ts", import.meta.url).href)});
      console.log(JSON.stringify(readHeader(new Uint8Array(readFileSync(0)))));`,
    ],
    { input: file, encoding: "utf8", timeout: 20_000 },
  );
  assert.equal(run.status, 0, run.stderr.slice(0, 500));
  assert.equal(run.stdout.trim(), '{"mediaType":"image/heic"}');
});
