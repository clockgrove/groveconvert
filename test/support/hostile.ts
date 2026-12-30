import assert from "node:assert/strict";
import { constants, crc32, deflateRawSync } from "node:zlib";
import { Zip, type ZipInputFile, ZipPassThrough, strToU8 } from "fflate";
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
  // A full flush ends on a byte boundary and resets the compression dictionary.
  // Reuse that independent MiB instead of compressing the same zeros 600 times.
  const zeros = new Uint8Array(1024 * 1024);
  const block = deflateRawSync(zeros, { finishFlush: constants.Z_FULL_FLUSH });
  const bomb: ZipInputFile = {
    filename: "word/media/bomb.bin",
    compression: 8,
    size: megabytes * zeros.length,
    crc: 0,
  };
  zip.add(bomb);
  assert.ok(bomb.ondata);
  for (let i = 0; i < megabytes; i++) {
    bomb.crc = crc32(zeros, bomb.crc);
    const last = i === megabytes - 1;
    bomb.ondata(null, last ? deflateRawSync(zeros) : block, last);
  }
  zip.end();
  return Buffer.concat(chunks);
}

let bomb600: Uint8Array | undefined;
/** One 600 MiB bomb shared by the tests that need it. */
export const sharedBomb = (): Uint8Array => {
  bomb600 ??= zipBomb(600);
  return bomb600;
};
