import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import { imageMetadata } from "../src/image-metadata.ts";
import { convert } from "../src/index.ts";
import { buildHeif, heifCoded } from "./support/heif.ts";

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

const xmpPacket = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Barn at dusk</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Grace Hopper</rdf:li></rdf:Seq></dc:creator><dc:subject><rdf:Bag><rdf:li>farm</rdf:li><rdf:li>dusk</rdf:li></rdf:Bag></dc:subject><dc:rights><rdf:Alt><rdf:li xml:lang="x-default">CC BY 4.0</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

const segment = (marker: string, body: Buffer) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + marker.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), length, Buffer.from(marker, "latin1"), body]);
};

const coded = heifCoded(fixture("heif/report.heic"));

test("a HEIC gives the same metadata as a JPEG with the same Exif and XMP", async () => {
  const exif = block(true);
  const xmp = Buffer.from(xmpPacket);
  const asJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment("Exif\0\0", exif),
    segment("http://ns.adobe.com/xap/1.0/\0", xmp),
    Buffer.alloc(200),
  ]);
  const expected = await imageMetadata(asJpeg, "image/jpeg");
  assert.equal(expected.title, "Barn at dusk");
  assert.deepEqual(expected.authors, ["Grace Hopper"]);
  assert.deepEqual(expected.properties?.keywords, ["farm", "dusk"]);
  assert.equal(expected.properties?.copyright, "CC BY 4.0");
  assert.equal(expected.properties?.hasLocation, true);

  const heic = buildHeif([coded], { exif, xmp: xmpPacket });
  assert.deepEqual(await imageMetadata(heic, "image/heic"), expected);
  const heif = buildHeif([coded], { exif, xmp: xmpPacket, brand: "mif1" });
  assert.deepEqual(await imageMetadata(heif, "image/heif"), expected);
});

test("a HEIC with only Exif or only XMP gives what each holds", async () => {
  const exifOnly = await imageMetadata(buildHeif([coded], { exif: block(true) }), "image/heic");
  assert.equal(exifOnly.created, "2024-03-14T09:30:00+02:00");
  assert.equal(exifOnly.title, undefined);
  const xmpOnly = await imageMetadata(buildHeif([coded], { xmp: xmpPacket }), "image/heic");
  assert.equal(xmpOnly.title, "Barn at dusk");
  assert.equal(xmpOnly.created, undefined);
});

test("a HEIC whose XMP is longer than a JPEG segment keeps it", async () => {
  const padded = xmpPacket.replace("<?xpacket end", `${" ".repeat(70000)}<?xpacket end`);
  const metadata = await imageMetadata(
    buildHeif([coded], { exif: block(true), xmp: padded }),
    "image/heic",
  );
  assert.equal(metadata.title, "Barn at dusk");
  assert.deepEqual(metadata.authors, ["Grace Hopper"]);
  assert.equal(metadata.created, "2024-03-14T09:30:00+02:00");
});

test("a HEIC with no metadata, or a cut one, gives none", async () => {
  assert.deepEqual(await imageMetadata(fixture("heif/report.heic"), "image/heic"), {});
  assert.deepEqual(await imageMetadata(buildHeif([coded]), "image/heic"), {});
  const whole = buildHeif([coded], { exif: block(true), xmp: xmpPacket });
  for (let n = 0; n < whole.length; n += 97)
    await imageMetadata(whole.subarray(0, n), "image/heic");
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

const xmpWith = (attributes: string) =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" ${attributes}/></rdf:RDF></x:xmpmeta>`;

test("Exif tags repeated in a HEIC's XMP do not take the place of the camera's own", async () => {
  const exif = block(true);
  const alone = await imageMetadata(buildHeif([coded], { exif }), "image/heic");
  assert.equal(alone.created, "2024-03-14T09:30:00+02:00");
  for (const attributes of [
    'exif:ExifVersion="0232"',
    'exif:DateTimeOriginal="2024-03-14T09:30:00"',
  ]) {
    const both = buildHeif([coded], { exif, xmp: xmpWith(attributes) });
    assert.deepEqual(await imageMetadata(both, "image/heic"), alone);
  }
});

test("an XMP date without a zone takes the one that Exif gives", async () => {
  const exif = tiffBlock([], [[0x9010, "+03:00"]], []);
  const modified = async (said: string, withExif = true) => {
    const xmp = xmpWith(`xmp:ModifyDate="${said}"`);
    const file = buildHeif([coded], { xmp, ...(withExif ? { exif } : {}) });
    return (await imageMetadata(file, "image/heic")).modified;
  };
  assert.equal(await modified("2023-02-21T14:33:08"), "2023-02-21T14:33:08+03:00");
  assert.equal(await modified("2023-02-21T14:33:08", false), "2023-02-21T14:33:08Z");
  assert.equal(await modified("2023-02-21T14:33:08-05:00"), "2023-02-21T14:33:08-05:00");
  assert.equal(await modified("2023-02-21T14:33:08GMT+02:00"), "2023-02-21T14:33:08+02:00");
});
