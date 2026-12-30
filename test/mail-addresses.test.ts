import assert from "node:assert/strict";
import test from "node:test";
import { convert } from "../src/index.ts";

test("a sender or recipient that is not a valid address keeps the text of its header", async () => {
  for (const [header, text] of [
    ["Ann <ann@example.com>", "Ann <ann@example.com>"],
    ["ann@example.com <bob@example.com>", "ann@example.com <bob@example.com>"],
    ["Ann <mailto:ann@example.com>", "Ann <mailto:ann@example.com>"],
    ["undisclosed-recipients:;", undefined],
  ] as const) {
    const mail = `From: ${header}\nTo: ${header}\nSubject: s\n\nbody\n`;
    const { metadata } = await convert(new TextEncoder().encode(mail), { name: "a.eml" });
    assert.equal(metadata.properties?.from, text, header);
    assert.deepEqual(metadata.properties?.to, text && [text], header);
  }
});
