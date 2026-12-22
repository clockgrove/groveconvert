import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { deflateSync, inflateSync } from "node:zlib";

const reportPdf = new URL("../fixtures/pdf/report.pdf", import.meta.url);

interface LiteParseRenderer {
  screenshot(pdf: Buffer, pages: number[]): Promise<Array<{ imageBuffer: Uint8Array }>>;
}

/** Page 1 of test/fixtures/pdf/report.pdf rendered by LiteParse: a PNG photo of printed text. */
export async function renderedReportPng(): Promise<Uint8Array> {
  const require = createRequire(import.meta.url);
  const raw = require("@llamaindex/liteparse");
  const renderer: LiteParseRenderer = new raw.LiteParse({ quiet: true, ocrEnabled: false });
  const [shot] = await renderer.screenshot(Buffer.from(readFileSync(reportPdf)), [1]);
  if (!shot) throw new Error("LiteParse rendered no page");
  return new Uint8Array(shot.imageBuffer);
}

/** The raw RGB bytes of an 8-bit, non-interlaced RGB or RGBA PNG; alpha is dropped. */
export function decodePng(png: Uint8Array): { width: number; height: number; rgb: Buffer } {
  const buf = Buffer.from(png);
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const [depth, colour, , , interlace] = buf.subarray(24, 29);
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
    throw new Error(
      `unsupported PNG: depth ${depth}, colour type ${colour}, interlace ${interlace}`,
    );
  }
  const idat: Buffer[] = [];
  for (let at = 8; at < buf.length; ) {
    const length = buf.readUInt32BE(at);
    if (buf.toString("latin1", at + 4, at + 8) === "IDAT") {
      idat.push(buf.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const bpp = colour === 6 ? 4 : 3;
  const stride = width * bpp;
  const data = inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (stride + 1)] as number;
    const line = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? (pixels[y * stride + x - bpp] as number) : 0;
      const up = y > 0 ? (pixels[(y - 1) * stride + x] as number) : 0;
      const upLeft = y > 0 && x >= bpp ? (pixels[(y - 1) * stride + x - bpp] as number) : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predicted = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      pixels[y * stride + x] = ((line[x] as number) + predicted) & 0xff;
    }
  }
  if (bpp === 3) return { width, height, rgb: pixels };
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) pixels.copy(rgb, i * 3, i * 4, i * 4 + 3);
  return { width, height, rgb };
}

/** A one-page PDF holding only that PNG's pixels as a full-page image, with no text layer. */
export function imageOnlyPdf(png: Uint8Array): Uint8Array {
  const { width, height, rgb } = decodePng(png);
  const pageWidth = 612;
  const pageHeight = Math.round((pageWidth * height) / width);
  const content = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`;
  const image = deflateSync(rgb);
  const objects: Array<string | Buffer> = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`,
        "latin1",
      ),
      image,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  const offsets: number[] = [];
  let size = parts[0]?.length ?? 0;
  objects.forEach((object, i) => {
    offsets.push(size);
    const body = Buffer.concat([
      Buffer.from(`${i + 1} 0 obj\n`, "latin1"),
      typeof object === "string" ? Buffer.from(object, "latin1") : object,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    parts.push(body);
    size += body.length;
  });
  const xref = [
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`,
    ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`),
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`,
  ].join("");
  parts.push(Buffer.from(xref, "latin1"));
  return new Uint8Array(Buffer.concat(parts));
}
