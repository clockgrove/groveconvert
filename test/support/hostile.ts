import assert from "node:assert/strict";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";
import { ConvertError } from "../../src/index.ts";

export async function refusal(promise: Promise<unknown>): Promise<ConvertError> {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof ConvertError, `a ConvertError, got ${String(e)}`);
    return e;
  }
  assert.fail("expected the conversion to be refused");
}

const docxShape = {
  "[Content_Types].xml": strToU8("<Types/>"),
  "word/document.xml": strToU8("<w:document/>"),
};

/** A docx-shaped zip with one entry of `megabytes` MiB of zeros, built without holding it in memory. */
function zipBomb(megabytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const [name, data] of Object.entries(docxShape)) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(data, true);
  }
  const bomb = new ZipDeflate("word/media/bomb.bin", { level: 9 });
  zip.add(bomb);
  const zeros = new Uint8Array(1024 * 1024);
  for (let i = 0; i < megabytes; i++) bomb.push(zeros, i === megabytes - 1);
  zip.end();
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

let bomb600: Uint8Array | undefined;
/** One 600 MiB bomb shared by the tests that need it. */
export const sharedBomb = (): Uint8Array => {
  bomb600 ??= zipBomb(600);
  return bomb600;
};
