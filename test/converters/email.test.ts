import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { ConverterInput } from "../../src/converter.ts";
import { csvConverter } from "../../src/converters/csv.ts";
import { emailConverter } from "../../src/converters/email.ts";
import type { CanonicalDocument } from "../../src/document.ts";
import { ConvertError } from "../../src/errors.ts";
import { defaultLimits } from "../../src/limits.ts";
import { canonicalDocumentSchema } from "../../src/schema.ts";
import { toCanonical } from "../../src/serialize.ts";
import { buildCfb } from "../support/cfb.ts";
import { validate } from "../support/json-schema.ts";

const EML = "message/rfc822";
const MSG = "application/vnd.ms-outlook";
const producer = {
  name: "@clockgrove/groveconvert",
  version: "0.0.0",
  converter: "email",
  leavesMachine: false,
};
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/email/${name}`, import.meta.url)));

/** A stand-in for the pipeline: csv and email only, one level deeper per call. */
function input(bytes: Uint8Array, mediaType: string, depth = 0, limits = defaultLimits) {
  const base: ConverterInput = { bytes, mediaType, hints: {}, limits, depth };
  base.convertChild = async (child) => {
    const name = child.name ?? "";
    if (name.endsWith(".csv")) {
      const csv: ConverterInput = { ...base, bytes: child.bytes, mediaType: "text/csv", name };
      delete csv.convertChild;
      return toCanonical(await csvConverter.convert(csv), "text/csv", {
        ...producer,
        converter: "csv",
      });
    }
    if (name.endsWith(".eml")) {
      const sub = input(child.bytes, EML, depth + 1, limits);
      return toCanonical(await emailConverter.convert(sub), EML, producer);
    }
    throw new ConvertError("unsupported_media", `No converter for ${name}.`);
  };
  return base;
}

const slices = (doc: CanonicalDocument) =>
  doc.segments.map((s) => [doc.markdown.slice(s.start, s.end), s.anchors]);

function allDocs(doc: CanonicalDocument): CanonicalDocument[] {
  return [doc, ...(doc.children ?? []).flatMap(allDocs)];
}

function assertChildAssets(doc: CanonicalDocument) {
  for (const child of doc.children ?? []) {
    const named = doc.assets.find((a) => a.id === child.asset);
    assert.ok(named, `child ${child.metadata.title} names an asset of its parent`);
    assertChildAssets(child);
  }
}

test("note.eml: markdown, metadata, anchors, assets and children", async () => {
  const result = await emailConverter.convert(input(fixture("note.eml"), EML));
  const doc = toCanonical(result, EML, producer);
  assert.equal(
    doc.markdown,
    [
      "# Quarterly note",
      "",
      "Totals are **up**.",
      "",
      "## Attachments",
      "",
      "- regions.csv",
      "- forward.eml",
      "",
    ].join("\n"),
  );
  assert.deepEqual(doc.metadata, {
    mediaType: EML,
    title: "Quarterly note",
    authors: ["Ada Lovelace <ada@example.com>"],
    created: "2024-03-05T09:30:00.000Z",
    properties: {
      from: "Ada Lovelace <ada@example.com>",
      to: ["Grace Hopper <grace@example.com>", "bob@example.com"],
      cc: ["Alan Turing <alan@example.com>"],
      subject: "Quarterly note",
      messageId: "<note-1@example.com>",
      inReplyTo: "<thread-0@example.com>",
    },
  });
  assert.deepEqual(doc.anchors, [
    { id: "a1", section: "Quarterly note" },
    { id: "a2", section: "attachments" },
  ]);
  assert.deepEqual(slices(doc), [
    ["# Quarterly note\n\nTotals are **up**.", ["a1"]],
    ["## Attachments\n\n- regions.csv\n- forward.eml", ["a2"]],
  ]);
  assert.deepEqual(doc.assets, [
    {
      id: "att1",
      name: "regions.csv",
      mediaType: "text/csv",
      byteLength: 31,
      sha256: "01dde74c492a4158818b7ff8e79713e2a91790a086cfd1a09fae1ee6ddb24b22",
    },
    {
      id: "att2",
      name: "forward.eml",
      mediaType: "message/rfc822",
      byteLength: 336,
      sha256: "552debe2933a3756b22740e9518bf792ebe7589518dbe8b8a21a057e9eebdd3d",
    },
  ]);
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.children?.length, 2);
  assert.equal(doc.asset, undefined);
  assert.equal(doc.children?.[0]?.asset, "att1");
  assert.equal(doc.assets.find((a) => a.id === doc.children?.[0]?.asset)?.name, "regions.csv");
  assert.equal(doc.children?.[1]?.asset, "att2");
  assertChildAssets(doc);
  assert.equal(
    doc.children?.[0]?.markdown,
    ["| Region | Revenue |", "| - | - |", "| North | 12 |", "| South | 9 |", ""].join("\n"),
  );
  const forwarded = doc.children?.[1];
  assert.equal(forwarded?.metadata.title, "Forwarded");
  assert.equal(forwarded?.markdown, "See the memo.\n\n## Attachments\n\n- memo.txt\n");
  assert.deepEqual(forwarded?.anchors, [
    { id: "a1", section: "body" },
    { id: "a2", section: "attachments" },
  ]);
  assert.deepEqual(forwarded?.warnings, [
    {
      code: "attachment_not_converted",
      asset: "att1",
      message: 'Attachment "memo.txt" was not converted (unsupported_media).',
    },
  ]);
  assert.equal(forwarded?.assets[0]?.name, "memo.txt");
  for (const d of allDocs(doc)) assert.deepEqual(validate(canonicalDocumentSchema, d), []);
});

test("nested.eml stops at the attachment depth limit", async () => {
  const limits = { ...defaultLimits, maxAttachmentDepth: 3 };
  const result = await emailConverter.convert(input(fixture("nested.eml"), EML, 0, limits));
  const doc = toCanonical(result, EML, producer);
  const chain = allDocs(doc);
  assert.deepEqual(
    chain.map((d) => d.metadata.title),
    ["Level 1", "Level 2", "Level 3", "Level 4"],
  );
  const last = chain[3];
  assert.equal(last?.children, undefined);
  assert.deepEqual(
    last?.assets.map((a) => a.name),
    ["level5.eml"],
  );
  assert.deepEqual(
    last?.warnings.map((w) => w.code),
    ["max_attachment_depth"],
  );
  assert.match(last?.warnings[0]?.message ?? "", /limit is 3/);
  assert.equal(last?.warnings[0]?.asset, last?.assets.find((a) => a.name === "level5.eml")?.id);
  assert.equal(last?.warnings[0]?.asset, "att1");
  assertChildAssets(doc);
  for (const d of chain) assert.deepEqual(validate(canonicalDocumentSchema, d), []);
});

test("without convertChild attachments stay assets", async () => {
  const base = input(fixture("note.eml"), EML);
  delete base.convertChild;
  const result = await emailConverter.convert(base);
  assert.equal(result.assets.length, 2);
  assert.equal(result.children, undefined);
  assert.deepEqual(result.warnings, []);
});

test("note.msg: markdown, metadata, anchors", async () => {
  const result = await emailConverter.convert(input(fixture("note.msg"), MSG));
  const doc = toCanonical(result, MSG, { ...producer });
  assert.equal(doc.markdown, "# Quarterly note\n\nTotals are **up**.\n\n- North\n- South\n");
  assert.deepEqual(doc.metadata, {
    mediaType: MSG,
    title: "Quarterly note",
    authors: ["Ada Lovelace <ada@example.com>"],
    created: "2024-03-05T09:30:00.000Z",
    properties: { from: "Ada Lovelace <ada@example.com>", subject: "Quarterly note" },
  });
  assert.deepEqual(doc.anchors, [{ id: "a1", section: "Quarterly note" }]);
  assert.deepEqual(slices(doc), [
    ["# Quarterly note\n\nTotals are **up**.\n\n- North\n- South", ["a1"]],
  ]);
  assert.deepEqual(doc.assets, []);
  assert.deepEqual(validate(canonicalDocumentSchema, doc), []);
});

test("plain-text body becomes paragraphs, not markdown", async () => {
  const eml = [
    "From: a@example.com",
    "Subject: Plain",
    "Content-Type: text/plain",
    "",
    "# not a heading",
    "second line",
    "",
    "- not a list",
    "",
  ].join("\r\n");
  const result = await emailConverter.convert(input(new TextEncoder().encode(eml), EML));
  const doc = toCanonical(result, EML, producer);
  assert.deepEqual(doc.anchors, [{ id: "a1", section: "body" }]);
  assert.equal(doc.markdown, "\\# not a heading\\\nsecond line\n\n\\- not a list\n");
  assert.deepEqual(doc.metadata.authors, ["a@example.com"]);
});

test("garbage MSG is a convert_failed error; estimate is cheap", async () => {
  await assert.rejects(
    emailConverter.convert(input(new Uint8Array(600), MSG)),
    (e: unknown) => e instanceof ConvertError && e.code === "convert_failed",
  );
  const estimate = await emailConverter.estimate(input(fixture("note.msg"), MSG));
  assert.deepEqual(estimate, { mediaType: MSG, bytes: 3072, pages: 2, pagesExact: false });
  assert.equal(await emailConverter.available(), true);
});

test("rtf.msg: HTML-encapsulated RTF body and a converted attachment", async () => {
  const result = await emailConverter.convert(input(fixture("rtf.msg"), MSG));
  const doc = toCanonical(result, MSG, producer);
  assert.equal(
    doc.markdown,
    "# Release notes\n\nRead [the notes](https://example.com/notes).\n\n## Attachments\n\n- regions.csv\n",
  );
  assert.deepEqual(doc.metadata, {
    mediaType: MSG,
    title: "Release notes",
    authors: ["Grace Hopper <grace@example.com>"],
    created: "2024-04-01T12:00:00.000Z",
    properties: { from: "Grace Hopper <grace@example.com>", subject: "Release notes" },
  });
  assert.deepEqual(doc.anchors, [
    { id: "a1", section: "Release notes" },
    { id: "a2", section: "attachments" },
  ]);
  assert.deepEqual(slices(doc), [
    ["# Release notes\n\nRead [the notes](https://example.com/notes).", ["a1"]],
    ["## Attachments\n\n- regions.csv", ["a2"]],
  ]);
  assert.deepEqual(doc.assets, [
    {
      id: "att1",
      name: "regions.csv",
      mediaType: "text/csv",
      byteLength: 31,
      sha256: "01dde74c492a4158818b7ff8e79713e2a91790a086cfd1a09fae1ee6ddb24b22",
    },
  ]);
  assert.deepEqual(doc.warnings, []);
  assert.equal(doc.children?.length, 1);
  assert.equal(
    doc.children?.[0]?.markdown,
    ["| Region | Revenue |", "| - | - |", "| North | 12 |", "| South | 9 |", ""].join("\n"),
  );
  for (const d of allDocs(doc)) assert.deepEqual(validate(canonicalDocumentSchema, d), []);
});

test("an MSG's 8-bit strings decode in the message's code page", async () => {
  const big5 = Uint8Array.from(
    Buffer.from("b0aab2bcb7edbfefb6b3aa4cbfa4c160a475b77cbcd2bd64b3d2a475", "hex"),
  );
  const properties = new Uint8Array(32 + 16);
  const view = new DataView(properties.buffer);
  view.setUint32(32, 0x3fde0003, true); // PidTagInternetCodepage
  view.setUint32(40, 950, true);
  const msg = buildCfb([
    { name: "__substg1.0_0037001E", data: big5 },
    { name: "__substg1.0_1000001E", data: big5 },
    { name: "__properties_version1.0", data: properties },
  ]);
  const doc = toCanonical(await emailConverter.convert(input(msg, MSG)), MSG, producer);
  assert.equal(doc.metadata.title, "高票當選雲林縣總工會模範勞工");
  assert.match(doc.markdown, /高票當選雲林縣總工會模範勞工/);
});

function eml(subject: string, parts: Array<[name: string, type: string, body: string]>): string {
  const attached = parts.flatMap(([name, type, body]) => [
    `--${subject}`,
    `Content-Type: ${type}; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    body,
  ]);
  return [
    "From: sender@example.org",
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${subject}"`,
    "",
    `--${subject}`,
    "Content-Type: text/plain",
    "",
    "Body.",
    ...attached,
    `--${subject}--`,
    "",
  ].join("\r\n");
}

test("each converted attachment names its asset, through convert and at every depth", async () => {
  const { convert } = await import("../../src/index.ts");
  const csv = await convert(
    new TextEncoder().encode(eml("Data", [["data.csv", "text/csv", "a,b\n1,2"]])),
    { name: "data.eml" },
  );
  assert.equal(csv.asset, undefined);
  assert.equal(csv.children?.[0]?.asset, "att1");
  assert.equal(csv.assets.find((a) => a.id === "att1")?.name, "data.csv");

  const inner = eml("Inner", [["data.csv", "text/csv", "a,b\n1,2"]]);
  const doc = await convert(
    new TextEncoder().encode(
      eml("Outer", [
        ["broken.pdf", "application/pdf", "nope"],
        ["inner.eml", "message/rfc822", inner],
        ["notes.md", "text/markdown", "# Notes"],
      ]),
    ),
    { name: "outer.eml" },
  );
  assert.deepEqual(
    doc.warnings.map((w) => [w.code, w.asset]),
    [["attachment_not_converted", "att1"]],
  );
  assert.deepEqual(
    doc.children?.map((c) => [c.asset, doc.assets.find((a) => a.id === c.asset)?.name]),
    [
      ["att2", "inner.eml"],
      ["att3", "notes.md"],
    ],
  );
  const nested = doc.children?.[0];
  assert.equal(nested?.children?.[0]?.asset, "att1");
  assert.equal(nested?.assets[0]?.name, "data.csv");
  for (const d of allDocs(doc)) assert.deepEqual(validate(canonicalDocumentSchema, d), []);
});
