import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { heifMetadataCarrier, heifPictures, heifSize, heifType } from "../src/heif.ts";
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

test("Exif and XMP come out in a JPEG that carries them", () => {
  const exif = Buffer.from("II*\0\x08\0\0\0\0\0\0\0\0\0", "latin1");
  const file = buildHeif([coded], { exif, xmp: "<x:xmpmeta/>" });
  const jpeg = Buffer.from(heifMetadataCarrier(file) ?? []);
  assert.deepEqual([...jpeg.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe1]);
  assert.deepEqual([...jpeg.subarray(-2)], [0xff, 0xd9]);
  const text = jpeg.toString("latin1");
  assert.ok(text.includes(`Exif\0\0${exif.toString("latin1")}`));
  assert.ok(text.includes("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>"));
  assert.equal(heifMetadataCarrier(upright), undefined);
  assert.equal(heifMetadataCarrier(buildHeif([coded])), undefined);
});

test("a block too long for a JPEG segment is left out", () => {
  const big = "x".repeat(70000);
  const file = buildHeif([coded], { xmp: big, exif: Buffer.from("MM\0*\0\0\0\x08") });
  const text = Buffer.from(heifMetadataCarrier(file) ?? []).toString("latin1");
  assert.ok(text.includes("Exif"));
  assert.ok(!text.includes("adobe"));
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
    heifMetadataCarrier(cut);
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
    heifMetadataCarrier(bent);
  }
  assert.equal(heifPictures(new Uint8Array(0)), undefined);
  assert.equal(heifPictures(Buffer.from("not a picture at all")), undefined);
});
