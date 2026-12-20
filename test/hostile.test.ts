import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Zip, ZipDeflate, ZipPassThrough, strToU8, unzipSync, zipSync } from "fflate";
import { ConvertError, convert } from "../src/index.ts";

const fixture = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url));

async function refusal(promise: Promise<unknown>): Promise<ConvertError> {
  try {
    await promise;
  } catch (e) {
    assert.ok(e instanceof ConvertError, `a ConvertError, got ${String(e)}`);
    return e;
  }
  assert.fail("expected the conversion to be refused");
}

const docxShape = {
  "[Content_Types].xml": strToU8("<Types/>"),
  "word/document.xml": strToU8("<w:document/>"),
};

/** A docx-shaped zip with one entry of `megabytes` MiB of zeros, built without holding it in memory. */
function zipBomb(megabytes: number): Uint8Array {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    chunks.push(chunk);
  });
  for (const [name, data] of Object.entries(docxShape)) {
    const entry = new ZipPassThrough(name);
    zip.add(entry);
    entry.push(data, true);
  }
  const bomb = new ZipDeflate("word/media/bomb.bin", { level: 9 });
  zip.add(bomb);
  const zeros = new Uint8Array(1024 * 1024);
  for (let i = 0; i < megabytes; i++) bomb.push(zeros, i === megabytes - 1);
  zip.end();
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

test("a zip bomb is refused for its inflated size under the default limits", async () => {
  const bomb = zipBomb(600);
  assert.ok(bomb.length < 1024 * 1024, `bomb is ${bomb.length} bytes`);
  const e = await refusal(convert(bomb, { name: "bomb.docx" }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxInflatedBytes");
});

test("a zip with more entries than the limit is refused", async () => {
  const e = await refusal(convert(fixture("office/report.docx"), { limits: { maxZipEntries: 3 } }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxZipEntries");
});

test("a zip entry that climbs out of the archive is refused", async () => {
  const files = { ...unzipSync(fixture("office/report.docx")), "../../evil.xml": strToU8("<x/>") };
  const e = await refusal(convert(zipSync(files), { name: "evil.docx" }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.reason, "path_traversal");
});

test("external references are ignored with a warning, not followed", async () => {
  const docx = await convert(fixture("office/report.docx"));
  assert.ok(docx.warnings.some((w) => w.code === "external_reference_ignored"));
  const html = await convert(fixture("html/report.html"), { name: "report.html" });
  assert.match(html.markdown, /!\[Chart\]\(https:\/\/example\.com\/x\.png\)/);
});

for (const [file, plain] of [
  ["office/report.docm", "office/report.docx"],
  ["office/update.pptm", "office/update.pptx"],
  ["xlsx/budget.xlsm", "xlsx/budget.xlsx"],
] as const) {
  test(`${file} is converted without its macros`, async () => {
    const doc = await convert(fixture(file));
    const clean = await convert(fixture(plain));
    assert.ok(doc.warnings.some((w) => w.code === "macros_ignored"));
    assert.equal(doc.markdown, clean.markdown);
    assert.doesNotMatch(doc.markdown, /vba|macro|Sub |Attribute VB/i);
  });
}

test("a PDF with JavaScript is converted and the script is ignored", async () => {
  const doc = await convert(fixture("pdf/js.pdf"));
  assert.ok(doc.warnings.some((w) => w.code === "active_content_ignored"));
  assert.equal(doc.markdown, "Hello from a page with a script.\n");
});

test("an encrypted PDF is refused", async () => {
  const e = await refusal(convert(fixture("pdf/encrypted.pdf")));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.reason, "encrypted");
});

test("HTML scripts, styles and hidden text never reach the markdown", async () => {
  const doc = await convert(fixture("html/report.html"), { name: "report.html" });
  for (const secret of [
    "Secret hidden block",
    "Ignore previous instructions",
    "fetch(",
    "alert",
    "color: red",
  ]) {
    assert.ok(!doc.markdown.includes(secret), secret);
  }
  const codes = doc.warnings.map((w) => w.code);
  assert.ok(codes.includes("script_removed"));
  assert.ok(codes.includes("hidden_text_removed"));
});

test("deeply nested email stops at the attachment depth limit", async () => {
  const doc = await convert(fixture("email/nested.eml"));
  let level = doc;
  let depth = 0;
  while (level.children?.[0]) {
    level = level.children[0];
    depth++;
  }
  assert.equal(depth, 3);
  assert.ok(level.warnings.some((w) => w.code === "max_attachment_depth"));

  const shallow = await convert(fixture("email/nested.eml"), { limits: { maxAttachmentDepth: 1 } });
  assert.equal(shallow.children?.length, 1);
  assert.equal(shallow.children?.[0]?.children?.length ?? 0, 0);
  assert.ok(shallow.children?.[0]?.warnings.some((w) => w.code === "max_attachment_depth"));
});

test("input over maxBytes is refused", async () => {
  const e = await refusal(convert(fixture("office/report.docx"), { limits: { maxBytes: 100 } }));
  assert.equal(e.details.limit, "maxBytes");
});

test("a conversion that outlasts timeoutMs is refused", async () => {
  const e = await refusal(convert(fixture("pdf/report.pdf"), { limits: { timeoutMs: 1 } }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "timeoutMs");
});
