import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { convert, estimate } from "../src/index.ts";
import { buildCfb } from "./support/cfb.ts";
import { refusal, sharedBomb } from "./support/hostile.ts";

const fixture = (file: string) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url));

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
  // A hyperlink is not a reference that converting would fetch; a linked image is.
  const linked = await convert(fixture("office/report.docx"));
  assert.deepEqual(linked.warnings, []);
  const parts = unzipSync(fixture("office/report.docx"));
  const rels = "word/_rels/document.xml.rels";
  parts[rels] = strToU8(
    strFromU8(parts[rels] as Uint8Array).replace(
      "</Relationships>",
      '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.com/x.png" TargetMode="External"/></Relationships>',
    ),
  );
  const docx = await convert(zipSync(parts));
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
  const doc = await convert(fixture("pdf/js.pdf"), { converter: "pdf" });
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

test("estimate pre-scans a zip bomb in the worker and is refused", async () => {
  const bomb = sharedBomb();
  const started = Date.now();
  const e = await refusal(
    estimate(bomb, { name: "bomb.docx", limits: { maxInflatedBytes: 1048576 } }),
  );
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxInflatedBytes");
  assert.ok(Date.now() - started < 30_000, `took ${Date.now() - started} ms`);
});

test("a built-in converter runs in the killable worker even when the caller adds converters", async () => {
  const bomb = sharedBomb();
  const own = {
    id: "own-hosted",
    revision: "1",
    accepts: ["application/pdf"],
    leavesMachine: true,
    paid: false,
    deterministic: true,
    available: async () => true,
    estimate: async () => ({ mediaType: "application/pdf", bytes: 0, pages: 1, pagesExact: false }),
    convert: async () => assert.fail("never selected"),
  };
  // Pre-scanning 512 MiB of zeros takes seconds of synchronous work: only a worker is cut off on time.
  const started = Date.now();
  const e = await refusal(
    convert(bomb, { name: "bomb.docx", converters: [own], limits: { timeoutMs: 100 } }),
  );
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "timeoutMs");
  assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started} ms`);
});

test("the heap limit holds when the host process sets --max-old-space-size", () => {
  const script = `import { convert } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
    const bytes = new TextEncoder().encode("a,b,c\\n" + "1,2,3\\n".repeat(300000));
    const e = await convert(bytes, { name: "m.csv", limits: { maxMemoryMb: 64 } }).catch((e) => e);
    console.log(e.code, e.details?.limit);`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "heap-"));
  try {
    const file = path.join(dir, "run.mjs");
    fs.writeFileSync(file, script);
    const run = spawnSync(process.execPath, ["--max-old-space-size=4096", file], {
      encoding: "utf8",
    });
    assert.equal(run.stdout.trim(), "input_refused maxMemoryMb", run.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an encrypted Office file is refused as encrypted", async () => {
  const e = await refusal(
    convert(
      buildCfb([
        { name: "EncryptionInfo", data: new Uint8Array(200) },
        { name: "EncryptedPackage", data: new Uint8Array(5000) },
      ]),
    ),
  );
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.reason, "encrypted");
});

test("long runs of spaces in a text file or a page selection are read in linear time", async () => {
  const spaces = " ".repeat(400_000);
  const started = performance.now();
  const doc = await convert(strToU8(`a${spaces}b\nc`), { name: "a.txt" });
  await refusal(convert(strToU8("x"), { name: "a.txt", pages: `1-${spaces}x` }));
  assert.match(doc.markdown, /c\n/);
  // Quadratic matching takes about a minute.
  assert.ok(performance.now() - started < 10_000);
});
