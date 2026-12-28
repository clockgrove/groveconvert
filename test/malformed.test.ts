import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8 } from "fflate";
import { type CanonicalDocument, canonicalDocumentSchema, convert } from "../src/index.ts";
import { validate } from "./support/json-schema.ts";

const valid = (doc: CanonicalDocument) =>
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);

test("empty headings, impossible dates and infinite numbers still give a valid document", async () => {
  const md = await convert(
    strToU8("---\ndate: 2024-02-30\nx: .inf\ny: 2\n---\n#\n\none\n\n# A\n\ntwo\n\n#\n\nthree\n"),
    { name: "a.md" },
  );
  valid(md);
  assert.deepEqual(md.metadata, { mediaType: "text/markdown", title: "A", properties: { y: 2 } });
  assert.deepEqual(md.anchors, [{ id: "a1", section: "A" }]);
  assert.deepEqual(
    md.warnings.map((w) => w.code),
    ["frontmatter_value_dropped"],
  );
  const html = await convert(
    strToU8('<meta name="date" content="2024-02-30"><h1> </h1><p>x<h2>H<sub>2</sub>O</h2><p>y'),
    { name: "a.html" },
  );
  valid(html);
  assert.equal(html.metadata.created, undefined);
  assert.deepEqual(html.anchors, [{ id: "a1", section: "H2O" }]);
});

test("a leap day and a date with an offset are kept", async () => {
  const doc = await convert(
    strToU8("---\ndate: 2024-02-29\nmodified: 2024-12-31T23:30:00-05:00\n---\nx\n"),
    { name: "a.md" },
  );
  assert.equal(doc.metadata.created, "2024-02-29T00:00:00Z");
  assert.equal(doc.metadata.modified, "2024-12-31T23:30:00-05:00");
});

test("an input or option of the wrong type is a TypeError that names it", async () => {
  const wrong: [unknown, unknown, RegExp][] = [
    ["report.pdf", {}, /input must be .*not string; read the file/],
    [null, {}, /not null/],
    [[1, 2], {}, /not an array/],
    [new Uint8Array(1), null, /options must be an object/],
    [new Uint8Array(1), { name: 5 }, /name must be a string/],
    [new Uint8Array(1), { converters: "csv" }, /converters must be an array/],
    [new Uint8Array(1), { signal: {} }, /signal must be an AbortSignal/],
  ];
  for (const [input, options, message] of wrong) {
    await assert.rejects(async () => convert(input as Uint8Array, options as object), {
      name: "TypeError",
      message,
    });
  }
});
