import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../../src/index.ts";

const mailbox = [
  "From a@example.com Sat Mar 14 09:30:00 2026",
  "Subject: One",
  "",
  "Hello",
  "",
  "From b@example.com Sun Mar 15 09:30:00 2026",
  "Subject: Two",
  "",
  "Goodbye",
  "",
].join("\n");

for (const prefix of ["\n", "\r\n", " ", "\uFEFF\n"]) {
  test(`a detected mbox starting with ${JSON.stringify(prefix)} keeps both messages in order`, async () => {
    const doc = await convert(Buffer.from(prefix + mailbox));
    assert.deepEqual(
      doc.children?.map((child) => child.markdown),
      ["Hello\n", "Goodbye\n"],
    );
  });
}
