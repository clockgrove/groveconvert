import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { convert } from "../src/convert.ts";
import { detectMediaType } from "../src/detect.ts";

/** The same random-looking bytes on every run. */
function noise(size: number, seed: number): Uint8Array {
  const parts = Array.from({ length: Math.ceil(size / 32) }, (_, i) =>
    createHash("sha256").update(`${seed}:${i}`).digest(),
  );
  return new Uint8Array(Buffer.concat(parts).subarray(0, size));
}

test("random bytes are refused", async () => {
  for (const [size, samples] of [
    [256, 200],
    [1024, 100],
    [65_536, 40],
  ] as const) {
    for (let seed = 0; seed < samples; seed++) {
      await assert.rejects(
        detectMediaType(noise(size, seed)),
        { code: "unsupported_media" },
        `${size} bytes, seed ${seed}`,
      );
    }
  }
});

test("an attachment of an unknown binary type is reported, not read as text", async () => {
  const bytes = Buffer.from(Uint8Array.from({ length: 64 }, (_, i) => (i * 37) % 256));
  const mail = [
    "From: a@example.com",
    "Subject: s",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "body",
    "--b",
    'Content-Type: application/x-unknown-thing; name="thing.bin"',
    'Content-Disposition: attachment; filename="thing.bin"',
    "Content-Transfer-Encoding: base64",
    "",
    bytes.toString("base64"),
    "--b--",
    "",
  ].join("\r\n");
  const doc = await convert(Buffer.from(mail), { name: "a.eml" });
  assert.deepEqual(
    doc.warnings.map((w) => w.code),
    ["attachment_not_converted"],
  );
});
