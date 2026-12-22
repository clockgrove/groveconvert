import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { imageMetadata } from "../src/image-metadata.ts";
import { convert } from "../src/index.ts";

const fixture = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url));

type Tag = [id: number, value: string | number | number[]];

/** A little-endian TIFF block with the given tags in IFD0, Exif and GPS. */
function tiffBlock(ifd0: Tag[], exif: Tag[], gps: Tag[]): Buffer {
  const size = (n: number) => 2 + n * 12 + 4;
  const exifAt = 8 + size(ifd0.length + 2);
  const gpsAt = exifAt + size(exif.length);
  const data: Buffer[] = [];
  let dataAt = gpsAt + size(gps.length);
  const directory = (tags: Tag[]) => {
    const out = Buffer.alloc(size(tags.length));
    out.writeUInt16LE(tags.length, 0);
    tags.forEach(([id, value], i) => {
      const at = 2 + i * 12;
      out.writeUInt16LE(id, at);
      if (typeof value === "number") {
        out.writeUInt16LE(4, at + 2);
        out.writeUInt32LE(1, at + 4);
        out.writeUInt32LE(value, at + 8);
        return;
      }
      const bytes =
        typeof value === "string"
          ? Buffer.from(`${value}\0`)
          : Buffer.concat(
              value.map((n) => {
                const pair = Buffer.alloc(8);
                pair.writeUInt32LE(n, 0);
                pair.writeUInt32LE(1, 4);
                return pair;
              }),
            );
      out.writeUInt16LE(typeof value === "string" ? 2 : 5, at + 2);
      out.writeUInt32LE(typeof value === "string" ? bytes.length : value.length, at + 4);
      if (bytes.length <= 4) bytes.copy(out, at + 8);
      else {
        out.writeUInt32LE(dataAt, at + 8);
        data.push(bytes);
        dataAt += bytes.length;
      }
    });
    return out;
  };
  const head = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  const first = directory([...ifd0, [0x8769, exifAt], [0x8825, gpsAt]]);
  return Buffer.concat([head, first, directory(exif), directory(gps), ...data]);
}

const block = (offset: boolean) =>
  tiffBlock(
    [
      [0x010e, "Barn & café"],
      [0x010f, "Canon"],
      [0x0110, "Canon EOS 40D"],
      [0x013b, "Ada Lovelace"],
    ],
    [[0x9003, "2024:03:14 09:30:00"], ...(offset ? [[0x9011, "+02:00"] as Tag] : [])],
    [
      [1, "N"],
      [2, [51, 30, 0]],
      [3, "W"],
      [4, [1, 15, 0]],
    ],
  );

const jpeg = (exif: Buffer) => {
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), exif]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + 2);
  // The rest stands for the picture, which the reader expects after the block.
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), length, body, Buffer.alloc(200)]);
};

test("a photo's Exif gives its date, author, description and camera, and never its place", async () => {
  const expected = {
    authors: ["Ada Lovelace"],
    created: "2024-03-14T09:30:00+02:00",
    properties: { description: "Barn & café", camera: "Canon EOS 40D", hasLocation: true },
  };
  assert.deepEqual(await imageMetadata(jpeg(block(true)), "image/jpeg"), expected);

  const exif = block(true);
  const chunk = Buffer.alloc(8);
  chunk.write("EXIF");
  chunk.writeUInt32LE(exif.length, 4);
  const webp = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBP", "latin1"), chunk, exif]);
  assert.deepEqual(await imageMetadata(webp, "image/webp"), expected);

  const local = await imageMetadata(jpeg(block(false)), "image/jpeg");
  assert.equal(local.created, "2024-03-14T09:30:00Z");
});

test("damaged or missing photo metadata gives none", async () => {
  const whole = jpeg(block(true));
  for (const length of [2, 6, 20, 40, 90, 150]) {
    await imageMetadata(whole.subarray(0, length), "image/jpeg");
  }
  assert.deepEqual(await imageMetadata(Buffer.from("RIFF\0\0\0\0WEBP"), "image/webp"), {});
  assert.deepEqual(await imageMetadata(Buffer.from("GIF89a"), "image/gif"), {});
});

test("the default PDF route gives the title, author and dates", async () => {
  const doc = await convert(fixture("pdf/report.pdf"));
  assert.match(doc.producer.converter, /^liteparse@/);
  assert.equal(doc.metadata.title, "Quarterly report");
  assert.deepEqual(doc.metadata.authors, ["Ada Lovelace"]);
  assert.equal(doc.metadata.created, "2024-01-15T10:30:00+01:00");
  assert.equal(doc.metadata.pageCount, 2);
  assert.deepEqual(doc.metadata.properties, { subject: "Finance", creator: "make.ts" });
});

test("a workbook gives its authors and dates", async () => {
  const files = unzipSync(fixture("xlsx/budget.xlsx"));
  files["docProps/core.xml"] = strToU8(
    '<cp:coreProperties><dc:title>Plan</dc:title><dc:creator>Ada</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">2024-03-01T10:00:00Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2024-03-02T10:00:00Z</dcterms:modified></cp:coreProperties>',
  );
  const { metadata } = await convert(zipSync(files), { name: "a.xlsx" });
  assert.deepEqual(
    [metadata.title, metadata.authors, metadata.created, metadata.modified],
    ["Plan", ["Ada"], "2024-03-01T10:00:00Z", "2024-03-02T10:00:00Z"],
  );
});
