import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../../src/index.ts";

const first = "\uFEFFFrom a@example.com Sat Mar 14 09:30:00 2026\nSubject: One\n\nHello\n";
const second = "From b@example.com Sun Mar 15 09:30:00 2026\nSubject: Two\n\nGoodbye\n";

test("a single-message mbox with a UTF-8 BOM gives its text", async () => {
  const doc = await convert(Buffer.from(first), { name: "mail.mbox" });
  assert.deepEqual(
    doc.children?.map((child) => child.markdown),
    ["Hello\n"],
  );
});

test("a detected mbox with a UTF-8 BOM keeps both messages in order", async () => {
  const doc = await convert(Buffer.from(`${first}\n${second}`));
  assert.deepEqual(
    doc.children?.map((child) => child.markdown),
    ["Hello\n", "Goodbye\n"],
  );
});
