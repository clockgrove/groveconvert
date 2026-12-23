import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ConverterInput } from "../../src/converter.ts";
import { liteparseConverterWith } from "../../src/converters/liteparse.ts";
import { convert } from "../../src/convert.ts";
import { ConvertError } from "../../src/errors.ts";
import { heifToPng, loadHeifDecoder } from "../../src/heif-decode.ts";
import { imageMetadata } from "../../src/image-metadata.ts";
import { defaultLimits } from "../../src/limits.ts";
import type { LiteParseConfig, LiteParseModule } from "../../src/liteparse-types.ts";
import { readHeader } from "../../src/media.ts";
import { heifPeer, native, peerProblem, peers, peerState } from "../../src/peers.ts";
import { buildHeif, heifCoded } from "../support/heif.ts";
import { decodePng } from "../support/scan.ts";

const fixture = (file: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/heif/${file}`, import.meta.url)));
const upright = fixture("report.heic");
const turned = fixture("report-turned.heic");
const coded = heifCoded(upright);
const codedTurned = heifCoded(turned);

const skipNative = peerState(native).installed ? false : `${native.name} is not installed`;

type Tag = [id: number, value: string | number[]];

/** A little-endian TIFF block with text and rational tags in IFD0, Exif and GPS. */
function tiffBlock(ifd0: Tag[], exif: Tag[], gps: Tag[]): Buffer {
  const size = (n: number) => 2 + n * 12 + 4;
  const exifAt = 8 + size(ifd0.length + 2);
  const gpsAt = exifAt + size(exif.length);
  const data: Buffer[] = [];
  let dataAt = gpsAt + size(gps.length);
  const directory = (tags: Tag[], pointers: [number, number][] = []) => {
    const all: [number, Tag[1] | number][] = [...tags, ...pointers];
    const out = Buffer.alloc(size(all.length));
    out.writeUInt16LE(all.length, 0);
    all.forEach(([id, value], i) => {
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
  return Buffer.concat([
    head,
    directory(ifd0, [
      [0x8769, exifAt],
      [0x8825, gpsAt],
    ]),
    directory(exif),
    directory(gps),
    ...data,
  ]);
}

const exif = tiffBlock(
  [
    [0x010e, "Quarterly photo"],
    [0x013b, "Ada Lovelace"],
  ],
  [[0x9003, "2024:03:14 09:30:00"]],
  [
    [1, "N"],
    [2, [51, 30, 0]],
    [3, "W"],
    [4, [1, 15, 0]],
  ],
);
const xmp = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Barn at dusk</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>Grace Hopper</rdf:li></rdf:Seq></dc:creator><dc:subject><rdf:Bag><rdf:li>farm</rdf:li><rdf:li>dusk</rdf:li></rdf:Bag></dc:subject><dc:rights><rdf:Alt><rdf:li xml:lang="x-default">CC BY 4.0</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

const segment = (marker: string, body: Buffer) => {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(body.length + marker.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), length, Buffer.from(marker, "latin1"), body]);
};

/** LiteParse stand-in that keeps what it is given, and the configs it is built with. */
function standIn(heif = { load: loadHeifDecoder, problem: () => peerProblem(heifPeer) }) {
  const parsed: Uint8Array[] = [];
  const configs: LiteParseConfig[] = [];
  const mod: LiteParseModule = {
    LiteParse: class {
      constructor(config: LiteParseConfig) {
        configs.push(config);
      }
      async parse(data: Uint8Array) {
        parsed.push(data);
        return {
          totalPages: 1,
          pages: [
            {
              pageNum: 1,
              width: 612,
              height: 792,
              text: "text",
              markdown: "",
              blocks: [
                { kind: "paragraph", text: "text", bbox: { x: 1, y: 1, width: 5, height: 5 } },
              ],
            },
          ],
          images: [],
          screenshots: [],
          pageErrors: [],
        };
      }
      async isComplex() {
        return [];
      }
    },
  };
  const converter = liteparseConverterWith("liteparse", async () => mod, {
    tessdata: async () => "/bundled/tessdata",
    heif,
  });
  return { converter, parsed, configs };
}

const input = (bytes: Uint8Array, mediaType = "image/heic"): ConverterInput => ({
  bytes,
  mediaType,
  hints: {},
  limits: defaultLimits,
  depth: 0,
});

test("a HEIC with Exif and XMP converts to the same kind of document as a JPEG of the picture", {
  skip: skipNative,
}, async () => {
  const heic = await convert(buildHeif([coded], { exif, xmp }));
  assert.match(heic.markdown, /Quarterly report/);
  assert.equal(heic.metadata?.mediaType, "image/heic");
  assert.ok(heic.anchors.some((a) => a.page === 1 && a.bbox));

  const asJpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment("Exif\0\0", exif),
    segment("http://ns.adobe.com/xap/1.0/\0", Buffer.from(xmp)),
    Buffer.alloc(200),
  ]);
  const expected = await imageMetadata(asJpeg, "image/jpeg");
  assert.equal(expected.title, "Barn at dusk");
  assert.equal(heic.metadata?.title, expected.title);
  assert.deepEqual(heic.metadata?.authors, expected.authors);
  assert.equal(heic.metadata?.created, expected.created);
  assert.deepEqual(heic.metadata?.properties?.keywords, ["farm", "dusk"]);
  assert.equal(heic.metadata?.properties?.copyright, expected.properties?.copyright);
  assert.equal(heic.metadata?.properties?.hasLocation, true);

  const decoder = await loadHeifDecoder();
  assert.ok(decoder);
  const png = await convert(await heifToPng(decoder, upright));
  assert.equal(heic.markdown, png.markdown);
});

test("rotation: the turn the file asks for is applied before LiteParse reads the picture", async () => {
  const s = standIn();
  await s.converter.convert(input(buildHeif([{ ...codedTurned, rotation: 90 }])));
  assert.equal(s.parsed.length, 1);
  const png = decodePng(s.parsed[0] as Uint8Array);
  assert.deepEqual([png.width, png.height], [1275, 400]);
  assert.ok(s.configs.every((c) => c.pageOrientationCorrections === undefined));
});

test("rotation: a turned HEIC reads as the upright text on the native peer", {
  skip: skipNative,
}, async () => {
  const doc = await convert(buildHeif([{ ...codedTurned, rotation: 90 }]));
  assert.match(doc.markdown, /Quarterly report/);
});

test("readHeader gives the type and the size as shown, turned or not", () => {
  assert.deepEqual(readHeader(upright), { mediaType: "image/heic", width: 1275, height: 400 });
  assert.deepEqual(readHeader(buildHeif([{ ...codedTurned, rotation: 90 }])), {
    mediaType: "image/heic",
    width: 1275,
    height: 400,
  });
});

test("several pictures: the main one is converted and the others are named in a warning", async () => {
  const file = buildHeif([codedTurned, coded], { primary: 1 });
  const s = standIn();
  const result = await s.converter.convert(input(file));
  assert.deepEqual(
    [decodePng(s.parsed[0] as Uint8Array).width, decodePng(s.parsed[0] as Uint8Array).height],
    [1275, 400],
  );
  assert.deepEqual(result.warnings, [
    {
      code: "pictures_skipped",
      message:
        "the file holds 2 pictures; picture 2 (1275 x 400), the main one, was converted, not picture 1 (400 x 1275)",
    },
  ]);
});

test("several pictures: the text of the main one is read on the native peer", {
  skip: skipNative,
}, async () => {
  const doc = await convert(buildHeif([codedTurned, coded], { primary: 1 }));
  assert.match(doc.markdown, /Quarterly report/);
  assert.ok(doc.warnings.some((w) => w.code === "pictures_skipped" && /picture 1/.test(w.message)));
});

test("decoder: without libheif-js reading fails with how to install it, and estimating still works", async () => {
  const problem = peerProblem(heifPeer, () => {
    throw new Error("not found");
  });
  const missing = standIn({ load: async () => undefined, problem: () => problem }).converter;
  await assert.rejects(
    missing.convert(input(upright)),
    (error) =>
      error instanceof ConvertError &&
      error.code === "unavailable" &&
      error.message.includes("npm install libheif-js@1.23.7") &&
      error.details?.mediaType === "image/heic",
  );
  const estimated = await missing.estimate(input(upright));
  assert.equal(estimated.pages, 1);
  assert.equal(estimated.pagesNeedingOcr, 1);
  assert.ok(!peers.includes(heifPeer));
  const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.equal(manifest.peerDependenciesMeta["libheif-js"].optional, true);
  assert.equal(manifest.peerDependencies["libheif-js"], heifPeer.version);
});

test("decoder: a HEIC it cannot read or decode writes nothing to standard output", () => {
  const dir = mkdtempSync(join(tmpdir(), "groveconvert-heic-"));
  try {
    const mdat = Buffer.from(upright).indexOf("mdat");
    const damaged = upright.slice();
    damaged.fill(0xff, mdat + 12);
    const cli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
    for (const [name, bytes] of [
      ["truncated.heic", upright.subarray(0, 3000)],
      ["damaged.heic", damaged],
    ] as const) {
      const file = join(dir, name);
      writeFileSync(file, bytes);
      const run = spawnSync(process.execPath, [cli, file], { encoding: "utf8" });
      assert.notEqual(run.status, 0, name);
      assert.equal(run.stdout, "", name);
      assert.match(run.stderr, /convert_failed/, name);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the decoder's own size is checked before the pixels are decoded, and its memory is freed", async () => {
  const decoder = await loadHeifDecoder();
  assert.ok(decoder);
  let freed = 0;
  let decoded = 0;
  const watched = Object.create(decoder, {
    heif_context_free: {
      value: (context: unknown) => {
        freed++;
        decoder.heif_context_free(context);
      },
    },
    heif_js_decode_image2: {
      value: (...args: Parameters<typeof decoder.heif_js_decode_image2>) => {
        decoded++;
        return decoder.heif_js_decode_image2(...args);
      },
    },
  });
  const sizes: number[][] = [];
  await heifToPng(watched, upright, (...size) => sizes.push(size));
  assert.deepEqual([sizes, decoded, freed], [[[1275, 400]], 1, 1]);
  const no = () => {
    throw new Error("too large");
  };
  await assert.rejects(heifToPng(watched, upright, no), /too large/);
  assert.deepEqual([decoded, freed], [1, 2]);
  await assert.rejects(heifToPng(watched, upright.subarray(0, 300)));
  assert.equal(freed, 3);
});
