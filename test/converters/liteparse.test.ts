import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { liteparseConverter, liteparseConverterWith } from "../../src/converters/liteparse.ts";
import type { ConverterInput } from "../../src/converter.ts";
import { convert } from "../../src/convert.ts";
import { defaultLimits } from "../../src/limits.ts";
import type { LiteParseConfig, LiteParseModule } from "../../src/liteparse-types.ts";
import { estimate } from "../../src/estimate.ts";
import { native, peerState, wasm } from "../../src/peers.ts";

const fixture = (name: string) => new URL(`../fixtures/${name}`, import.meta.url);
const bytes = (name: string) => new Uint8Array(readFileSync(fixture(name)));

const scratch = mkdtempSync(join(tmpdir(), "liteparse-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function standIn(needsOcr: number[] = []) {
  const configs: LiteParseConfig[] = [];
  let parses = 0;
  const mod: LiteParseModule = {
    LiteParse: class {
      constructor(config: LiteParseConfig) {
        configs.push(config);
      }
      async parse() {
        parses++;
        return {
          totalPages: 2,
          pages: [1, 2].map((pageNum) => ({
            pageNum,
            width: 612,
            height: 792,
            text: needsOcr.includes(pageNum) ? "" : "text",
            markdown: "",
            blocks: needsOcr.includes(pageNum)
              ? []
              : [{ kind: "paragraph", text: "text", bbox: { x: 1, y: 1, width: 5, height: 5 } }],
          })),
          images: [],
          screenshots: [],
          pageErrors: [],
        };
      }
      async isComplex() {
        return [1, 2].map((pageNumber) => ({
          pageNumber,
          needsOcr: needsOcr.includes(pageNumber),
        }));
      }
    },
  };
  return {
    converter: liteparseConverterWith("liteparse", async () => mod, { native: true }),
    configs,
    parses: () => parses,
  };
}

const input = (over: Partial<ConverterInput> = {}): ConverterInput => ({
  bytes: bytes("pdf/report.pdf"),
  mediaType: "application/pdf",
  hints: {},
  limits: defaultLimits,
  depth: 0,
  ...over,
});

const tessdata = (languages: string[]) => {
  const dir = mkdtempSync(join(scratch, "tessdata-"));
  for (const l of languages) writeFileSync(join(dir, `${l}.traineddata`), "x");
  return dir;
};

test("by default OCR is off and no data path is given", async () => {
  const s = standIn();
  await s.converter.convert(input());
  assert.equal(s.configs.at(-1)?.ocrEnabled, false);
  assert.equal(s.configs.at(-1)?.tessdataPath, undefined);
  assert.equal(s.configs.at(-1)?.maxPages, defaultLimits.maxPages);
});

test("a tessdata path with the language file turns OCR on from that path", async () => {
  const s = standIn();
  const dir = tessdata(["eng"]);
  await s.converter.convert(input({ ocr: { tessdataPath: dir } }));
  assert.equal(s.configs.at(-1)?.ocrEnabled, true);
  assert.equal(s.configs.at(-1)?.tessdataPath, dir);
  assert.equal(s.configs.at(-1)?.ocrLanguage, "eng");
});

test("a tessdata path missing the language file is unavailable and nothing is parsed", async () => {
  const s = standIn();
  const dir = tessdata(["eng"]);
  await assert.rejects(
    s.converter.convert(input({ ocr: { tessdataPath: dir, language: "eng+deu" } })),
    (e: { code?: string; message?: string }) =>
      e.code === "unavailable" && /deu\.traineddata/.test(e.message ?? ""),
  );
  assert.equal(s.configs.length, 0);
  assert.equal(s.parses(), 0);
});

test("a language that is not a plain code is rejected", async () => {
  const s = standIn();
  const dir = tessdata(["eng"]);
  for (const language of ["../eng", "eng+", "e ng"]) {
    await assert.rejects(
      s.converter.convert(input({ ocr: { tessdataPath: dir, language } })),
      (e: { code?: string }) => e.code === "unavailable",
    );
  }
  assert.equal(s.parses(), 0);
});

test("allowing the tessdata download turns OCR on without a path; other names do nothing", async () => {
  const s = standIn();
  await s.converter.convert(input({ ocr: { allowDownloads: ["tessdata"] } }));
  assert.equal(s.configs.at(-1)?.ocrEnabled, true);
  assert.equal(s.configs.at(-1)?.tessdataPath, undefined);
  await s.converter.convert(input({ ocr: { allowDownloads: ["models", "other"] } }));
  assert.equal(s.configs.at(-1)?.ocrEnabled, false);
  assert.equal(s.configs.at(-1)?.tessdataPath, undefined);
});

test("estimate counts pages needing OCR; convert warns only for pages left blank", async () => {
  const s = standIn([2]);
  const e = await s.converter.estimate(input());
  assert.deepEqual(e, {
    mediaType: "application/pdf",
    bytes: input().bytes.byteLength,
    pages: 2,
    pagesExact: true,
    pagesNeedingOcr: 1,
  });
  const result = await s.converter.convert(input());
  assert.equal(result.warnings.filter((w) => w.code === "needs_ocr").length, 1);
});

test("an encrypted PDF is refused before the peer sees it", async () => {
  const s = standIn();
  const encrypted = input({ bytes: bytes("pdf/encrypted.pdf") });
  for (const run of [() => s.converter.convert(encrypted), () => s.converter.estimate(encrypted)]) {
    await assert.rejects(
      run(),
      (e: { code?: string; details?: { reason?: string } }) =>
        e.code === "input_refused" && e.details?.reason === "encrypted",
    );
  }
  assert.equal(s.parses(), 0);
});

test("a PDF with active content is converted with a warning", async () => {
  const s = standIn();
  const result = await s.converter.convert(input({ bytes: bytes("pdf/js.pdf") }));
  assert.ok(result.warnings.some((w) => w.code === "active_content_ignored"));
});

const nativeOk = peerState(native).installed;
const wasmOk = peerState(wasm).installed;
const skipNative = nativeOk ? false : `${native.name} ${native.version} is not installed`;
const skipWasm = wasmOk ? false : `${wasm.name} ${wasm.version} is not installed`;
const tessdataDir = process.env.GROVECONVERT_TEST_TESSDATA;
const skipOcr = !nativeOk
  ? skipNative
  : tessdataDir === undefined
    ? "GROVECONVERT_TEST_TESSDATA names no directory with eng.traineddata"
    : false;

test("native peer: report.pdf gets bbox anchors and page screenshots", {
  skip: skipNative,
}, async () => {
  const doc = await convert(bytes("pdf/report.pdf"));
  assert.equal(doc.producer.converter, "liteparse@1");
  assert.ok(doc.segments.length > 0);
  for (const seg of doc.segments) {
    assert.ok(seg.anchors.length > 0);
    for (const id of seg.anchors) {
      const anchor = doc.anchors.find((a) => a.id === id);
      assert.ok(anchor && "page" in anchor && "bbox" in anchor, `anchor ${id} has page and bbox`);
    }
  }
  const shots = doc.assets.filter(
    (a) => a.anchor !== undefined && "page" in (doc.anchors.find((x) => x.id === a.anchor) ?? {}),
  );
  assert.equal(shots.length >= 2, true);
});

test("native peer: estimate and convert flag the scanned page", { skip: skipNative }, async () => {
  const scanned = bytes("pdf/scanned.pdf");
  const e = await estimate(scanned.slice());
  assert.equal(e.pagesNeedingOcr, 1);
  const doc = await convert(scanned.slice());
  assert.ok(doc.warnings.some((w) => w.code === "needs_ocr"));
});

test("native peer: OCR reads a rendered page from the caller's data", {
  skip: skipOcr,
}, async () => {
  const require = createRequire(import.meta.url);
  const raw = require(require.resolve(native.name));
  const renderer = new raw.LiteParse({ quiet: true, ocrEnabled: false });
  const [shot] = await renderer.screenshot(Buffer.from(bytes("pdf/report.pdf")), [1]);
  const png = new Uint8Array(shot.imageBuffer);
  const doc = await convert(png, { ocr: { tessdataPath: tessdataDir as string } });
  assert.match(doc.markdown, /Quarterly report/);
  assert.match(doc.markdown, /Revenue grew/);
  assert.ok(doc.anchors.some((a) => "bbox" in a));
});

test("wasm peer: report.pdf gets bbox anchors", { skip: skipWasm }, async () => {
  const doc = await convert(bytes("pdf/report.pdf"), { converter: "liteparse-wasm" });
  assert.equal(doc.producer.converter, "liteparse-wasm@1");
  assert.ok(doc.segments.length > 0);
  for (const seg of doc.segments) {
    for (const id of seg.anchors) {
      const anchor = doc.anchors.find((a) => a.id === id);
      assert.ok(anchor && "page" in anchor && "bbox" in anchor);
    }
  }
});

test("wasm peer: an image converts to a document anchored to page 1", {
  skip: skipWasm,
}, async () => {
  const svg = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="white"/></svg>',
  );
  const doc = await convert(svg, { name: "box.svg", converter: "liteparse-wasm" });
  assert.equal(doc.metadata.mediaType, "image/svg+xml");
  assert.ok(
    doc.anchors.some((a) => "page" in a && a.page === 1) ||
      doc.warnings.some((w) => w.code === "needs_ocr"),
  );
});

test("the converters are named and unavailable without their peer", async () => {
  assert.equal(liteparseConverter.id, "liteparse");
  assert.equal(await liteparseConverter.available(), nativeOk);
});
