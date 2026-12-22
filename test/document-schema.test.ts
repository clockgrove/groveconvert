import assert from "node:assert/strict";
import { test } from "node:test";
import { type Anchor, type CanonicalDocument, canonicalDocumentSchema } from "../src/index.ts";
import { validate } from "./support/json-schema.ts";

const anchors: Record<string, Anchor> = {
  page: { id: "a1", page: 2, bbox: [10, 20.5, 300, 400] },
  "page without bbox": { id: "a1", page: 2 },
  section: { id: "a1", section: "Introduction" },
  time: { id: "a1", startS: 0, endS: 12.5 },
  sheet: { id: "a1", sheet: "Budget", range: "A1:C10" },
  slide: { id: "a1", slide: 3 },
  fragment: { id: "a1", fragment: "chapter-1" },
};

function sample(anchor: Anchor, full = false): CanonicalDocument {
  return {
    markdown: "# Report\n\nRevenue grew by **12%** in Q3.\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
    metadata: full
      ? {
          mediaType: "application/pdf",
          title: "Quarterly report",
          authors: ["Ada Lovelace", "Grace Hopper"],
          language: "en-GB",
          created: "2024-02-29T09:30:00Z",
          modified: "2024-03-01T10:15:30.250+01:00",
          pageCount: 12,
          properties: { draft: true, version: 3, from: "ada@example.org", to: ["a", "b"] },
        }
      : { mediaType: "text/markdown" },
    anchors: [anchor],
    segments: [{ start: 0, end: 8, anchors: [anchor.id] }],
    assets: [
      {
        id: "img1",
        name: "chart.png",
        mediaType: "image/png",
        byteLength: 2048,
        sha256: "a".repeat(63) + "0",
        anchor: anchor.id,
      },
    ],
    warnings: [
      { code: "ocr-skipped", message: "Image text was not extracted.", anchor: anchor.id },
    ],
    producer: { name: "converter", version: "1.2.3", converter: "local", leavesMachine: false },
    ...(full ? { children: [sample(anchor)] } : {}),
  };
}

test("a document and a warning naming an asset round-trip through the schema", () => {
  const doc = sample(anchors.page as Anchor, true);
  const child = doc.children?.[0] as CanonicalDocument;
  child.asset = "img1";
  child.warnings = [{ code: "attachment_not_converted", message: "m", asset: "img1" }];
  const parsed: unknown = JSON.parse(JSON.stringify(doc));
  assert.deepEqual(validate(canonicalDocumentSchema, parsed), []);
  assert.deepEqual(parsed, doc);
});

const errorsFor = (doc: unknown) =>
  validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc)));
const clone = (doc: CanonicalDocument): Record<string, unknown> => JSON.parse(JSON.stringify(doc));

for (const [kind, anchor] of Object.entries(anchors)) {
  test(`a document with a ${kind} anchor round-trips through the schema`, () => {
    const doc = sample(anchor, kind === "page");
    const parsed: unknown = JSON.parse(JSON.stringify(doc));
    assert.deepEqual(validate(canonicalDocumentSchema, parsed), []);
    assert.deepEqual(parsed, doc);
  });
}

test("the schema declares draft 2020-12", () => {
  assert.equal(canonicalDocumentSchema.$schema, "https://json-schema.org/draft/2020-12/schema");
});

test("the validator rejects keywords and formats it does not know", () => {
  assert.throws(() => validate({ type: "string", maxLenght: 3 }, "abc"), /maxLenght/);
  assert.throws(
    () => validate({ type: "string", format: "no-such-format" }, "a"),
    /no-such-format/,
  );
});

test("the types reject an anchor mixing two kinds", () => {
  const mixed: Anchor[] = [
    // @ts-expect-error a page anchor has no slide
    { id: "a1", page: 1, slide: 2 },
    // @ts-expect-error a time anchor has no sheet or range
    { id: "a1", startS: 0, endS: 1, sheet: "s", range: "A1" },
    // @ts-expect-error a section anchor has no fragment
    { id: "a1", section: "s", fragment: "f" },
  ];
  assert.notDeepEqual(errorsFor({ ...clone(sample(anchors.page as Anchor)), anchors: mixed }), []);
});

test("a producer with a retention validates", () => {
  const doc = clone(sample(anchors.page as Anchor));
  doc.producer = { ...(doc.producer as object), leavesMachine: true, retention: "provider-terms" };
  assert.deepEqual(errorsFor(doc), []);
});

const rejections: Array<[string, (doc: Record<string, unknown>) => unknown]> = [
  ["an anchor mixing two kinds", (d) => ({ ...d, anchors: [{ id: "a1", page: 1, slide: 2 }] })],
  ["an anchor with no kind", (d) => ({ ...d, anchors: [{ id: "a1" }] })],
  ["a missing producer", ({ producer: _, ...rest }) => rest],
  [
    "a retention of forever",
    (d) => ({ ...d, producer: { ...(d.producer as object), retention: "forever" } }),
  ],
  ["an extra top-level key", (d) => ({ ...d, extra: true })],
  ...["constructor", "toString", "valueOf", "__proto__", "hasOwnProperty"].map(
    (key): [string, (doc: Record<string, unknown>) => unknown] => [
      `an extra ${key} key`,
      (d) => JSON.parse(JSON.stringify(d).replace('"producer":{', `"producer":{"${key}":1,`)),
    ],
  ),
  ["page 0", (d) => ({ ...d, anchors: [{ id: "a1", page: 0 }] })],
  ["a bbox with 3 numbers", (d) => ({ ...d, anchors: [{ id: "a1", page: 1, bbox: [1, 2, 3] }] })],
  [
    "a bbox with 5 numbers",
    (d) => ({ ...d, anchors: [{ id: "a1", page: 1, bbox: [1, 2, 3, 4, 5] }] }),
  ],
  ["a negative startS", (d) => ({ ...d, anchors: [{ id: "a1", startS: -1, endS: 2 }] })],
  [
    "a non-string asset anchor",
    (d) => ({ ...d, assets: [{ id: "i", name: "n", mediaType: "image/png", anchor: 3 }] }),
  ],
  [
    "a bad sha256",
    (d) => ({ ...d, assets: [{ id: "i", name: "n", mediaType: "image/png", sha256: "ABC" }] }),
  ],
  [
    "a bad created date-time",
    (d) => ({ ...d, metadata: { mediaType: "text/plain", created: "yesterday" } }),
  ],
  [
    "an impossible created date",
    (d) => ({ ...d, metadata: { mediaType: "text/plain", created: "2023-02-29T00:00:00Z" } }),
  ],
  [
    "a property value that is an object",
    (d) => ({ ...d, metadata: { mediaType: "text/plain", properties: { k: { a: 1 } } } }),
  ],
  [
    "a property value that is an array of numbers",
    (d) => ({ ...d, metadata: { mediaType: "text/plain", properties: { k: [1] } } }),
  ],
  ["an empty asset", (d) => ({ ...d, asset: "" })],
  [
    "a warning with an empty asset",
    (d) => ({ ...d, warnings: [{ code: "c", message: "m", asset: "" }] }),
  ],
  ["children that is not an array", (d) => ({ ...d, children: {} })],
  ["an invalid child document", (d) => ({ ...d, children: [{ markdown: "x" }] })],
];

for (const [name, mutate] of rejections) {
  test(`the schema rejects ${name}`, () => {
    const doc = mutate(clone(sample(anchors.page as Anchor)));
    assert.notDeepEqual(errorsFor(doc), []);
  });
}
