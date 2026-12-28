import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import {
  type CanonicalDocument,
  ConvertError,
  canonicalDocumentSchema,
  convert,
} from "../../src/index.ts";
import { validate } from "../support/json-schema.ts";

const valid = (doc: CanonicalDocument) =>
  assert.deepEqual(validate(canonicalDocumentSchema, JSON.parse(JSON.stringify(doc))), []);
const codes = (doc: CanonicalDocument) => doc.warnings.map((w) => w.code);
const assetsOf = (doc: CanonicalDocument) => doc.children?.map((c) => c.asset);
const nameOf = (doc: CanonicalDocument, child: CanonicalDocument) =>
  doc.assets.find((a) => a.id === child.asset)?.name;
function assertChildAssets(doc: CanonicalDocument) {
  for (const child of doc.children ?? []) {
    assert.ok(nameOf(doc, child), "child names an asset of its parent");
    assertChildAssets(child);
  }
}
const texts = (doc: CanonicalDocument) => doc.children?.map((c) => c.markdown);

function tarEntry(name: string, body: string | Uint8Array, type = "0"): Buffer {
  const data = Buffer.from(body as string);
  const header = Buffer.alloc(512);
  header.write(name, 0, 100);
  header.write(data.length.toString(8).padStart(11, "0"), 124);
  header.write(type, 156);
  header.write("ustar\0", 257);
  header.fill(" ", 148, 156);
  const sum = header.reduce((n, b) => n + b, 0);
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return Buffer.concat([header, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const tar = (...entries: Buffer[]) => Buffer.concat([...entries, Buffer.alloc(1024)]);

test("a zip lists its files and converts each; clutter is skipped and a bad file is a warning", async () => {
  const doc = await convert(
    zipSync({
      "docs/": new Uint8Array(),
      "docs/a.md": strToU8("# Hi\n"),
      "b.csv": strToU8("x,y\n1,2\n"),
      "broken.pdf": strToU8("nope"),
      "__MACOSX/docs/._a.md": strToU8("junk"),
      "docs/.DS_Store": strToU8("junk"),
    }),
    { name: "a.zip" },
  );
  valid(doc);
  assert.equal(doc.markdown, "## Files\n\n- docs/a.md\n- b.csv\n- broken.pdf\n");
  assert.deepEqual(texts(doc), ["# Hi\n", "| x | y |\n| - | - |\n| 1 | 2 |\n"]);
  assert.deepEqual(codes(doc), ["attachment_not_converted"]);
  assert.match(doc.warnings[0]?.message ?? "", /"broken\.pdf"/);
  assert.equal(doc.asset, undefined);
  assert.deepEqual(assetsOf(doc), ["att1", "att2"]);
  assert.equal(doc.warnings[0]?.asset, "att3");
  assert.equal(doc.assets.find((a) => a.id === "att3")?.name, "broken.pdf");
  assert.deepEqual(doc.metadata.properties, { fileCount: 3 });
  assert.equal(doc.producer.converter, "archive@1");
});

test("a file that is not converted does not shift the asset of the ones after it", async () => {
  const doc = await convert(
    zipSync({
      "broken.pdf": strToU8("nope"),
      "a.md": strToU8("# Hi\n"),
      "b.csv": strToU8("x\n1\n"),
    }),
    { name: "a.zip" },
  );
  assert.deepEqual(codes(doc), ["attachment_not_converted"]);
  assert.equal(doc.warnings[0]?.asset, "att1");
  assert.deepEqual(assetsOf(doc), ["att2", "att3"]);
  assert.deepEqual(
    doc.children?.map((c) => nameOf(doc, c)),
    ["a.md", "b.csv"],
  );
});

test("tar and tar.gz read long names, and skip links and folders", async () => {
  const long = `${"folder/".repeat(20)}note.txt`;
  const record = `path=${long}\n`;
  const pax = `${record.length + 4} ${record}`;
  const bytes = tar(
    tarEntry("dir/", "", "5"),
    tarEntry("link", "", "2"),
    tarEntry("pax", pax, "x"),
    tarEntry("short.txt", "one"),
    tarEntry("././@LongLink", `${long}2\0`, "L"),
    tarEntry("short.txt", "two"),
    tarEntry("plain.txt", "three"),
  );
  for (const input of [bytes, gzipSync(bytes)]) {
    const doc = await convert(input, { name: "x.tgz" });
    valid(doc);
    assert.deepEqual(
      doc.assets.map((a) => a.name),
      [long, `${long}2`, "plain.txt"],
    );
    assert.deepEqual(texts(doc), ["one\n", "two\n", "three\n"]);
    assert.deepEqual(assetsOf(doc), ["att1", "att2", "att3"]);
  }
});

test("a very long name of a file that macOS adds is read in time", async () => {
  const name = `${"__MACOSX/".repeat(60_000)}\n`;
  const bytes = tar(tarEntry("long", name, "L"), tarEntry("x", "junk"), tarEntry("a.md", "# Hi\n"));
  const doc = await convert(bytes, { name: "a.tar", limits: { timeoutMs: 8000 } });
  assert.deepEqual(texts(doc), ["# Hi\n"]);
});

test("a gzip of one file converts under its own name", async () => {
  const doc = await convert(gzipSync("a,b\n1,2\n"), { name: "sub/data.csv.gz" });
  assert.equal(doc.assets[0]?.name, "data.csv");
  assert.equal(doc.children?.[0]?.metadata.mediaType, "text/csv");
  assert.equal(doc.children?.[0]?.asset, doc.assets[0]?.id);
});

test("each message of an mbox is a child", async () => {
  const mbox = [
    "From a@example.com Sat Mar 14 09:30:00 2026",
    "From: a@example.com",
    "Subject: One",
    "",
    "Hello",
    "",
    ">From here on it is quoted.",
    "",
    "From b@example.com Sun Mar 15 09:30:00 2026",
    "From: b@example.com",
    "Subject: Two",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Café",
    "",
  ].join("\n");
  for (const name of ["mail.mbox", undefined]) {
    const doc = await convert(strToU8(mbox), { name });
    valid(doc);
    assert.deepEqual(
      doc.children?.map((c) => c.metadata.title),
      ["One", "Two"],
    );
    assert.deepEqual(assetsOf(doc), ["att1", "att2"]);
    assertChildAssets(doc);
    assert.deepEqual(texts(doc), ["Hello\n\nFrom here on it is quoted.\n", "Café\n"]);
  }
});

test("archives keep to the limits, inside each other too", async () => {
  const refused = async (input: Uint8Array, limits: object, limit: string) => {
    await assert.rejects(convert(input, { limits }), (e) => {
      assert.ok(e instanceof ConvertError);
      assert.equal(e.code, "input_refused");
      assert.equal(e.details?.limit, limit);
      return true;
    });
  };
  const files = tar(tarEntry("a.txt", "x".repeat(3000)), tarEntry("b.txt", "y"));
  await refused(gzipSync(Buffer.alloc(5_000_000)), { maxInflatedBytes: 1e6 }, "maxInflatedBytes");
  await refused(files, { maxInflatedBytes: 2000 }, "maxInflatedBytes");
  await refused(files, { maxZipEntries: 1 }, "maxZipEntries");
  let nested: Uint8Array = strToU8("deep");
  for (let i = 0; i < 5; i++) nested = zipSync({ [i === 0 ? "a.txt" : "in.zip"]: nested });
  let doc: CanonicalDocument | undefined = await convert(nested);
  let depth = 0;
  for (; doc?.children; doc = doc.children[0]) depth++;
  assert.equal(depth, 3);
  assert.deepEqual(doc && codes(doc), ["max_attachment_depth"]);
  assert.equal(doc?.warnings[0]?.asset, "att1");
  assert.equal(doc?.assets.find((x) => x.id === "att1")?.name, "in.zip");
  assertChildAssets(await convert(nested));
});

test("a damaged archive fails with convert_failed", async () => {
  const good = tar(tarEntry("a.txt", "x".repeat(3000)));
  for (const bytes of [good.subarray(0, 1024), gzipSync("hello there").subarray(0, 20)]) {
    await assert.rejects(convert(bytes, { name: "a.tar" }), { code: "convert_failed" });
  }
});
