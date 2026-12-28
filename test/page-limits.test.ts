import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert } from "../src/index.ts";

const read = (file: string) => readFileSync(new URL(`../benchmark/files/${file}`, import.meta.url));

// Append a copy of the first directory, reusing its image strips as page three.
function invoices() {
  const bytes = read("invoices-scan.tif");
  const first = bytes.readUInt32LE(4);
  const link = (offset: number) => offset + 2 + 12 * bytes.readUInt16LE(offset);
  const second = bytes.readUInt32LE(link(first));
  const file = Buffer.concat([bytes, bytes.subarray(first, link(first) + 4)]);
  file.writeUInt32LE(bytes.length, link(second));
  file.writeUInt32LE(0, link(bytes.length));
  return file;
}

for (const [format, file, last, middle] of [
  ["PDF", read("deck.pdf"), /Movers/, /New site signed/],
  ["TIFF", invoices(), /Oven inspection/i, /Duct cleaning/i],
] as const) {
  test(`${format} within maxPages converts a late open range`, async () => {
    const doc = await convert(file, { pages: "3-", limits: { maxPages: 1 } });
    assert.deepEqual([...new Set(doc.anchors.map((a) => a.page))], [3]);
    assert.match(doc.markdown, last);
    assert.doesNotMatch(doc.markdown, middle);
    assert.equal(doc.metadata.pageCount, 3);
    assert.deepEqual(
      doc.warnings.filter((w) => w.code === "pages_selected"),
      [
        {
          code: "pages_selected",
          message: "Converted only 3 of 3 pages, slides or sheets, as asked.",
        },
      ],
    );
  });

  test(`${format} over maxPages refuses the entire selection`, async () => {
    await assert.rejects(convert(file, { pages: "2-", limits: { maxPages: 1 } }), {
      code: "input_refused",
      details: { limit: "maxPages" },
      message: "The input has 2 pages to convert, more than the limit of 1",
    });
  });
}

test("PDF within maxPages includes the whole tail of an open range", async () => {
  const doc = await convert(read("deck.pdf"), { pages: "2-", limits: { maxPages: 2 } });
  assert.deepEqual([...new Set(doc.anchors.map((a) => a.page))], [2, 3]);
  assert.match(doc.markdown, /New site signed/);
  assert.match(doc.markdown, /Movers/);
});
