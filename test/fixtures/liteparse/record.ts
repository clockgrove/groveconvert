/**
 * Records the LiteParse results the mapping tests replay. Needs the native peer and, for the
 * image recording, GROVECONVERT_TEST_TESSDATA (a directory with eng.traineddata).
 * Run with: node test/fixtures/liteparse/record.ts
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { LiteParseResult } from "../../../src/liteparse-types.ts";
import { loadNativePeer } from "../../../src/peers.ts";

const BYTE_FIELDS = new Set(["imageBuffer", "imageBytes", "bytes"]);

const isBytes = (v: unknown): v is Uint8Array | number[] =>
  v instanceof Uint8Array || (Array.isArray(v) && v.every((n) => typeof n === "number"));

/** Plain JSON of `value` with byte fields as `{ base64 }` and `textItems` dropped. */
export function freeze(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, function (this: Record<string, unknown>, key, v) {
      if (key === "textItems") return [];
      if (BYTE_FIELDS.has(key) && isBytes(this[key])) {
        return { base64: Buffer.from(this[key] as Uint8Array).toString("base64") };
      }
      return v;
    }),
  );
}

/** Turns `{ base64 }` fields back into Uint8Array. */
export function revive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.base64 === "string" && Object.keys(o).length === 1) {
      return new Uint8Array(Buffer.from(o.base64, "base64"));
    }
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, revive(v)]));
  }
  return value;
}

export const load = (name: string): LiteParseResult =>
  revive(
    JSON.parse(readFileSync(new URL(`./${name}.native.json`, import.meta.url), "utf8")),
  ) as LiteParseResult;

const write = (name: string, result: unknown): void => {
  const text = `${JSON.stringify(freeze(result), null, 2)}\n`;
  writeFileSync(new URL(`./${name}.native.json`, import.meta.url), text);
  console.log(`${name}.native.json: ${text.length} bytes`);
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const peer = await loadNativePeer();
  if (!peer) {
    console.error("the pinned native peer is not installed; install it to record");
    process.exit(1);
  }
  const pdf = new Uint8Array(readFileSync(new URL("../pdf/report.pdf", import.meta.url)));

  const report = new peer.LiteParse({
    ocrEnabled: false,
    extractBlocks: true,
    extractScreenshots: true,
    extractImages: true,
    imageMode: "off",
    quiet: true,
    dpi: 10,
  });
  write("report", await report.parse(pdf));

  const tessdataPath = process.env.GROVECONVERT_TEST_TESSDATA;
  if (!tessdataPath) {
    console.error("set GROVECONVERT_TEST_TESSDATA to record page-image.native.json");
    process.exit(1);
  }
  const raw = createRequire(import.meta.url)(
    createRequire(import.meta.url).resolve("@llamaindex/liteparse"),
  );
  const renderer = new raw.LiteParse({ quiet: true, ocrEnabled: false });
  const [shot] = await renderer.screenshot(Buffer.from(pdf), [1]);
  const image = new peer.LiteParse({
    ocrEnabled: true,
    ocrBackend: "tesseract",
    tessdataPath,
    extractBlocks: true,
    quiet: true,
    extractScreenshots: false,
  });
  write("page-image", await image.parse(new Uint8Array(shot.imageBuffer)));
}
