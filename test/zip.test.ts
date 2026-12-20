import assert from "node:assert/strict";
import { test } from "node:test";
import { zipSync } from "fflate";
import { ConvertError } from "../src/errors.ts";
import { scanZip, zipEntryNames } from "../src/zip.ts";

const limits = { maxZipEntries: 100, maxInflatedBytes: 1024 * 1024 };
const enc = (s: string) => new TextEncoder().encode(s);

function refusal(fn: () => unknown): ConvertError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof ConvertError);
    return e;
  }
  throw new Error("expected a refusal");
}

test("a normal zip is listed", () => {
  const zip = zipSync({ "a.txt": enc("hello"), "dir/b.txt": enc("world!") });
  const entries = scanZip(zip, limits);
  assert.deepEqual(
    entries.map((e) => [e.name, e.size, e.encrypted]),
    [
      ["a.txt", 5, false],
      ["dir/b.txt", 6, false],
    ],
  );
  assert.deepEqual(zipEntryNames(zip), ["a.txt", "dir/b.txt"]);
});

test("too many entries are refused", () => {
  const zip = zipSync({ a: enc("1"), b: enc("2"), c: enc("3") });
  const e = refusal(() => scanZip(zip, { ...limits, maxZipEntries: 2 }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxZipEntries");
});

test("a zip bomb is refused by its real inflated size", () => {
  const zip = zipSync({ "zeros.bin": new Uint8Array(20 * 1024 * 1024) }, { level: 9 });
  assert.ok(zip.length < 100000);
  const e = refusal(() => scanZip(zip, limits));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxInflatedBytes");
});

test("path traversal names are refused", () => {
  for (const name of ["../evil", "/abs", "a/../b", "C:/x", "a\\b"]) {
    const e = refusal(() => scanZip(zipSync({ [name]: enc("x") }), limits));
    assert.equal(e.code, "input_refused", name);
    assert.equal(e.details.reason, "path_traversal", name);
    assert.equal(e.details.entry, name);
  }
});

test("an encrypted entry is refused", () => {
  const zip = zipSync({ "a.txt": enc("secret") });
  const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let i = 0; i < zip.length - 4; i++) {
    if (dv.getUint32(i, true) === 0x02014b50)
      dv.setUint16(i + 8, dv.getUint16(i + 8, true) | 1, true);
  }
  const e = refusal(() => scanZip(zip, limits));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.reason, "encrypted");
});

test("a malformed zip is convert_failed", () => {
  const e = refusal(() => scanZip(enc("not a zip at all, just text padding"), limits));
  assert.equal(e.code, "convert_failed");
});
