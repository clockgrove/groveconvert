import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { fittingDpi } from "../../src/image-size.ts";
import { native, peerState } from "../../src/peers.ts";
import { prepareTessdata } from "../../src/tessdata.ts";
import { decodePng, renderedReportPng } from "../support/scan.ts";

const fixture = (name: string) => new URL(`../fixtures/${name}`, import.meta.url);
const bytes = (name: string) => new Uint8Array(readFileSync(fixture(name)));

const scratch = mkdtempSync(join(tmpdir(), "liteparse-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function standIn(
  needsOcr: number[] = [],
  tessdata: () => Promise<string> = async () => "/bundled/tessdata",
) {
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
  let bundledCalls = 0;
  return {
    converter: liteparseConverterWith("liteparse", async () => mod, {
      tessdata: () => {
        bundledCalls++;
        return tessdata();
      },
    }),
    configs,
    parses: () => parses,
    bundledCalls: () => bundledCalls,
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

test("by default OCR is on with the bundled English data", async () => {
  const s = standIn();
  await s.converter.convert(input());
  assert.equal(s.configs.at(-1)?.ocrEnabled, true);
  assert.equal(s.configs.at(-1)?.tessdataPath, "/bundled/tessdata");
  assert.equal(s.configs.at(-1)?.ocrLanguage, "eng");
  assert.equal(s.configs.at(-1)?.maxPages, defaultLimits.maxPages);
});

test("when the English data cannot be prepared the file converts with OCR off and needs_ocr", async () => {
  const s = standIn([2], async () => {
    throw new Error("read-only");
  });
  const result = await s.converter.convert(input());
  assert.equal(s.configs.at(-1)?.ocrEnabled, false);
  assert.equal(s.configs.at(-1)?.tessdataPath, undefined);
  assert.ok(result.warnings.some((w) => w.code === "needs_ocr"));
});

test("a tessdata path with the language file turns OCR on from that path", async () => {
  const s = standIn();
  const dir = tessdata(["eng"]);
  await s.converter.convert(input({ ocr: { tessdataPath: dir } }));
  assert.equal(s.configs.at(-1)?.ocrEnabled, true);
  assert.equal(s.configs.at(-1)?.tessdataPath, dir);
  assert.equal(s.configs.at(-1)?.ocrLanguage, "eng");
  assert.equal(s.bundledCalls(), 0);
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

test("a language other than English needs a tessdata path and nothing is parsed", async () => {
  const s = standIn();
  for (const language of ["deu", "eng+deu"]) {
    await assert.rejects(
      s.converter.convert(input({ ocr: { language } })),
      (e: { code?: string; message?: string }) =>
        e.code === "unavailable" && /deu.*needs ocr\.tessdataPath/.test(e.message ?? ""),
    );
  }
  assert.equal(s.configs.length, 0);
  assert.equal(s.parses(), 0);
  assert.equal(s.bundledCalls(), 0);
});

test("estimate validates the ocr option but does not prepare the bundled data", async () => {
  const s = standIn();
  await s.converter.estimate(input());
  assert.equal(s.bundledCalls(), 0);
  await assert.rejects(
    s.converter.estimate(input({ ocr: { language: "deu" } })),
    (e: { code?: string }) => e.code === "unavailable",
  );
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
  assert.deepEqual(
    result.warnings.map((w) => w.code),
    ["no_text_found"],
  );
});

test("a PDF that needs a password is refused, and one that only restricts printing is read", async () => {
  const encrypted = input({ bytes: bytes("pdf/encrypted.pdf") });
  for (const run of [
    () => liteparseConverter.convert(encrypted),
    () => liteparseConverter.estimate(encrypted),
  ]) {
    await assert.rejects(
      run(),
      (e: { code?: string; details?: { reason?: string } }) =>
        e.code === "input_refused" && e.details?.reason === "encrypted",
    );
  }
  const doc = await convert(bytes("pdf/permissions.pdf"));
  assert.match(
    doc.markdown,
    /^# Links\n\nSee \[the full spec\]\(https:\/\/example\.com\/spec\) and \[mail us\]\(mailto:a@example\.com\) today\.\n/,
  );
});

test("an image too large for the memory limit is refused from its header", async () => {
  const png = new Uint8Array(64);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(png.buffer).setUint32(16, 30000);
  new DataView(png.buffer).setUint32(20, 30000);
  const s = standIn();
  await assert.rejects(s.converter.convert(input({ bytes: png, mediaType: "image/png" })), {
    code: "input_refused",
    details: { limit: "maxMemoryMb" },
  });
  assert.equal(s.parses(), 0);
});

test("pages are drawn larger when some need OCR, and smaller when they would not fit in memory", async () => {
  const digital = standIn();
  await digital.converter.convert(input());
  assert.equal(digital.configs.at(-1)?.dpi, 150);
  const scanned = standIn([2]);
  await scanned.converter.convert(input());
  assert.equal(scanned.configs.at(-1)?.dpi, 250);
  assert.equal(fittingDpi(250, 4800 * 4800, defaultLimits), 77);
  assert.equal(fittingDpi(250, 612 * 792, { ...defaultLimits, maxMemoryMb: 128 }), 189);
});

const svgDoc = (body: string, prolog = "") =>
  new TextEncoder().encode(
    `${prolog}<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="20">${body}</svg>`,
  );

test("an SVG with an external reference is refused before the peer sees it", async () => {
  const hostile = [
    '<image href="file:///etc/passwd" width="10" height="10"/>',
    '<image xlink:href="/etc/hostname" width="10" height="10"/>',
    "<image href='https://example.com/x.png' width='10' height='10'/>",
    '<use href="other.svg#shape"/>',
    '<rect width="5" height="5" style="fill: url(https://example.com/p.svg#g)"/>',
    '<rect width="5" height="5" fill="url( \'../p.svg#g\' )"/>',
    "<style>@import 'https://example.com/a.css';</style>",
    '<image href="data:image/svg+xml;base64,PHN2Zy8+" width="1" height="1"/>',
  ].map((body) => svgDoc(body));
  hostile.push(
    svgDoc("<text>&x;</text>", '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>'),
  );
  for (const svg of hostile) {
    const s = standIn();
    const one = input({ bytes: svg, mediaType: "image/svg+xml" });
    for (const run of [() => s.converter.convert(one), () => s.converter.estimate(one)]) {
      await assert.rejects(
        run(),
        (e: { code?: string; details?: { reason?: string } }) =>
          e.code === "input_refused" && e.details?.reason === "external_reference",
        new TextDecoder().decode(svg),
      );
    }
    assert.equal(s.configs.length, 0, "the peer was never constructed");
  }
});

test("an SVG whose references stay inside the file reaches the peer", async () => {
  const s = standIn();
  const svg = svgDoc(
    '<defs><linearGradient id="g"/></defs><rect width="5" height="5" fill="url(#g)"/>' +
      '<use xlink:href="#g"/><image href="data:image/png;base64,iVBORw0KGgo=" width="1" height="1"/>',
  );
  await s.converter.convert(input({ bytes: svg, mediaType: "image/svg+xml" }));
  assert.equal(s.parses(), 1);
});

test("a PDF with active content is converted with a warning", async () => {
  const s = standIn();
  const result = await s.converter.convert(input({ bytes: bytes("pdf/js.pdf") }));
  assert.ok(result.warnings.some((w) => w.code === "active_content_ignored"));
});

const nativeOk = peerState(native).installed;
const skipNative = nativeOk ? false : `${native.name} ${native.version} is not installed`;
test("native peer: report.pdf gets bbox anchors, and page screenshots only with its assets", {
  skip: skipNative,
}, async () => {
  const doc = await convert(bytes("pdf/report.pdf"));
  assert.equal(doc.producer.converter, "liteparse@7");
  assert.ok(doc.segments.length > 0);
  for (const seg of doc.segments) {
    assert.ok(seg.anchors.length > 0);
    for (const id of seg.anchors) {
      const anchor = doc.anchors.find((a) => a.id === id);
      assert.ok(anchor && "page" in anchor && "bbox" in anchor, `anchor ${id} has page and bbox`);
    }
  }
  assert.ok(!doc.assets.some((a) => a.id.startsWith("page")));
  const { document, assets } = await convert(bytes("pdf/report.pdf"), { assets: true });
  assert.equal(document.markdown, doc.markdown);
  const shots = document.assets.filter((a) => a.id.startsWith("page"));
  assert.equal(shots.length, document.metadata.pageCount);
  for (const shot of shots) assert.ok(assets.get(shot.sha256 ?? ""));
});

test("native peer: page pictures are at 150 dpi, also when OCR reads the page at 250", {
  skip: skipNative,
}, async () => {
  const { document, assets } = await convert(bytes("pdf/scanned.pdf"), {
    converter: "liteparse",
    assets: true,
  });
  const shots = document.assets.filter((a) => a.name.startsWith("page-"));
  assert.equal(shots.length, 1);
  const png = Buffer.from(assets.get(shots[0]?.sha256 ?? "") ?? []);
  // A US Letter page of 8.5 by 11 inches.
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1275, 1650]);
});

test("native peer: estimate flags the scanned page and convert reads it with no option", {
  skip: skipNative,
}, async () => {
  const scanned = bytes("pdf/scanned.pdf");
  const e = await estimate(scanned.slice());
  assert.equal(e.pagesNeedingOcr, 1);
  const doc = await convert(scanned.slice());
  // The page is a blank grey box: OCR finds no words, which the warning says.
  assert.equal(doc.markdown, "");
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["no_text_found"],
  );
});

test("native peer: OCR reads a rendered page with the bundled English data", {
  skip: skipNative,
}, async () => {
  const require = createRequire(import.meta.url);
  const raw = require(require.resolve(native.name));
  const renderer = new raw.LiteParse({ quiet: true, ocrEnabled: false });
  const [shot] = await renderer.screenshot(Buffer.from(bytes("pdf/report.pdf")), [1]);
  const png = new Uint8Array(shot.imageBuffer);
  const doc = await convert(png);
  assert.match(doc.markdown, /Quarterly report/);
  assert.match(doc.markdown, /Revenue grew/);
  assert.ok(doc.anchors.some((a) => "bbox" in a));
});

test("native peer: OCR reads a rendered page from a tessdata folder the caller gives", {
  skip: skipNative,
}, async () => {
  const require = createRequire(import.meta.url);
  const raw = require(require.resolve(native.name));
  const renderer = new raw.LiteParse({ quiet: true, ocrEnabled: false });
  const [shot] = await renderer.screenshot(Buffer.from(bytes("pdf/report.pdf")), [1]);
  const dir = mkdtempSync(join(scratch, "caller-tessdata-"));
  copyFileSync(join(await prepareTessdata(), "eng.traineddata"), join(dir, "eng.traineddata"));
  const doc = await convert(new Uint8Array(shot.imageBuffer), {
    ocr: { tessdataPath: dir, language: "eng" },
  });
  assert.match(doc.markdown, /Quarterly report/);
  assert.match(doc.markdown, /Revenue grew/);
});

test("the converters are named and unavailable when LiteParse does not load", async () => {
  assert.equal(liteparseConverter.id, "liteparse");
  assert.equal(await liteparseConverter.available(), nativeOk);
});

/** An uncompressed bilevel or RGB TIFF with one directory per RGB image. */
function tiff(images: { width: number; height: number; rgb: Uint8Array; thumbnail?: boolean }[]) {
  const chunks: Buffer[] = [];
  let at = 8;
  let link = 4;
  const header = Buffer.from("II*\0\0\0\0\0", "latin1");
  const patches: [number, number][] = [];
  for (const { width, height, rgb, thumbnail } of images) {
    const data = Buffer.from(rgb);
    const bits = at + data.length + (data.length % 2);
    const ifd = bits + 6;
    const tags: [number, number, number, number][] = [
      [254, 4, 1, thumbnail ? 1 : 0],
      [256, 4, 1, width],
      [257, 4, 1, height],
      [258, 3, 3, bits],
      [259, 3, 1, 1],
      [262, 3, 1, 2],
      [273, 4, 1, at],
      [277, 3, 1, 3],
      [278, 4, 1, height],
      [279, 4, 1, data.length],
    ];
    const dir = Buffer.alloc(2 + tags.length * 12 + 4);
    dir.writeUInt16LE(tags.length, 0);
    tags.forEach(([tag, type, count, value], i) => {
      dir.writeUInt16LE(tag, 2 + i * 12);
      dir.writeUInt16LE(type, 4 + i * 12);
      dir.writeUInt32LE(count, 6 + i * 12);
      dir.writeUInt32LE(value, 10 + i * 12);
    });
    chunks.push(data, Buffer.alloc(data.length % 2), Buffer.from([8, 0, 8, 0, 8, 0]), dir);
    patches.push([link, ifd]);
    link = ifd + 2 + tags.length * 12;
    at = ifd + dir.length;
  }
  const file = Buffer.concat([header, ...chunks]);
  for (const [where, offset] of patches) file.writeUInt32LE(offset, where);
  return new Uint8Array(file);
}

/** The image turned clockwise by 90 degrees. */
function turned({ width, height, rgb }: { width: number; height: number; rgb: Uint8Array }) {
  const out = new Uint8Array(rgb.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 3;
      out.set(rgb.subarray(from, from + 3), (x * height + (height - 1 - y)) * 3);
    }
  }
  return { width: height, height: width, rgb: out };
}

test("native peer: every page of a TIFF is read, upright, and thumbnails are not pages", {
  skip: skipNative,
}, async () => {
  const page = decodePng(await renderedReportPng());
  const file = tiff([page, { ...page, thumbnail: true }, turned(page)]);
  assert.equal((await estimate(file.slice())).pages, 2);
  const doc = await convert(file);
  assert.equal(doc.metadata.pageCount, 2);
  assert.equal(doc.markdown.match(/Quarterly report/g)?.length, 2);
  assert.deepEqual([...new Set(doc.anchors.map((a) => "page" in a && a.page))], [1, 2]);
  assert.deepEqual(doc.warnings, []);
  await assert.rejects(convert(tiff([page, page]), { limits: { maxPages: 1 } }), {
    code: "input_refused",
  });
});

/** A PDF with one page of Helvetica lines per entry. */
function textPdf(pages: string[][]): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((lines, i) => {
    const stream = `BT /F1 12 Tf 72 760 Td 20 TL ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

test("native peer: lines repeated at the top of each page but for their digits are kept", {
  skip: skipNative,
}, async () => {
  const doc = await convert(
    textPdf([1, 2, 3].map((n) => [`Invoice INV-200${n}`, `Amount due: ${n}00.00`])),
  );
  for (const n of [1, 2, 3]) {
    assert.match(doc.markdown, new RegExp(`Invoice INV-200${n}`));
    assert.match(doc.markdown, new RegExp(`Amount due: ${n}00\\.00`));
  }
});

test("a page OCR reads poorly at every angle keeps its text and gets a warning", async () => {
  const angles: (number | undefined)[] = [];
  const mod: LiteParseModule = {
    LiteParse: class {
      readonly #angle: number | undefined;
      constructor(config: LiteParseConfig) {
        this.#angle = config.pageOrientationCorrections?.[0]?.angle;
      }
      async parse() {
        angles.push(this.#angle);
        const item = { text: "xqz", confidence: 0.4 };
        const block = { kind: "paragraph", text: "xqz", bbox: { x: 1, y: 1, width: 5, height: 5 } };
        const page = { pageNum: 1, width: 9, height: 9, text: "xqz", markdown: "" };
        return {
          totalPages: 1,
          pages: [{ ...page, blocks: [block], textItems: [item] }],
          images: [],
          screenshots: [],
          pageErrors: [],
        };
      }
      async isComplex() {
        return [{ pageNumber: 1, needsOcr: true }];
      }
    },
  };
  const converter = liteparseConverterWith("liteparse", async () => mod, {
    tessdata: async () => "/x",
  });
  const result = await converter.convert(input());
  assert.deepEqual(angles, [undefined, 90, 180, 270]);
  assert.deepEqual(
    result.warnings.map((w) => w.code),
    ["ocr_low_confidence"],
  );
});

test("convert uses the page scan that estimate made for the same input", async () => {
  let scans = 0;
  const mod: LiteParseModule = {
    LiteParse: class {
      async parse() {
        return { totalPages: 0, pages: [], images: [], screenshots: [], pageErrors: [] };
      }
      async isComplex() {
        scans++;
        return [{ pageNumber: 1, needsOcr: false }];
      }
    },
  };
  const converter = liteparseConverterWith("liteparse", async () => mod, {
    tessdata: async () => "/x",
  });
  const same = input();
  await converter.estimate(same);
  await converter.convert(same);
  assert.equal(scans, 1);
  await converter.convert(input());
  assert.equal(scans, 2);
});
