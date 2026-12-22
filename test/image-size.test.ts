import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { imageSize } from "../src/image-size.ts";

const u8 = (...parts: (number[] | string)[]) =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p)] : p)));

test("the size of each image type is read from its header", () => {
  const cases: [string, Uint8Array][] = [
    ["image/gif", u8("GIF89a", [0x2c, 0x01, 0xc8, 0x00])],
    [
      "image/bmp",
      u8("BM", Array(12).fill(0), [40, 0, 0, 0], [0x2c, 1, 0, 0], [0x38, 0xff, 0xff, 0xff]),
    ],
    [
      "image/webp",
      u8("RIFF", [0, 0, 0, 0], "WEBPVP8X", [10, 0, 0, 0, 0, 0, 0, 0], [0x2b, 1, 0], [0xc7, 0, 0]),
    ],
    ["image/webp", u8("RIFF", [0, 0, 0, 0], "WEBPVP8 ", Array(10).fill(0), [0x2c, 1, 0xc8, 0])],
    ["image/webp", u8("RIFF", [0, 0, 0, 0], "WEBPVP8L", [0, 0, 0, 0, 0x2f], [0x2b, 0xc1, 0x31, 0])],
    [
      "image/jpeg",
      u8([
        0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc4, 0, 2, 0xff, 0xc2, 0, 11, 8, 0, 0xc8, 1,
        0x2c,
      ]),
    ],
  ];
  for (const [type, bytes] of cases) assert.deepEqual(imageSize(bytes, type), [300, 200], type);
  const bench = (name: string) =>
    new Uint8Array(readFileSync(new URL(`../benchmark/files/${name}`, import.meta.url)));
  for (const [name, type] of [
    ["statement-scan.jpg", "image/jpeg"],
    ["invoices-scan.tif", "image/tiff"],
  ] as const) {
    const [width, height] = imageSize(bench(name), type) ?? [0, 0];
    assert.ok(width > 1000 && height > width, `${name}: ${width} x ${height}`);
  }
});

test("a header that is cut short or unknown has no size", () => {
  assert.equal(imageSize(u8([0x89, 0x50]), "image/png"), undefined);
  assert.equal(imageSize(u8([0xff, 0xd8, 0xff]), "image/jpeg"), undefined);
  assert.equal(imageSize(u8("<svg/>"), "image/svg+xml"), undefined);
});
