import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { convert, estimate } from "../../src/index.ts";
import { buildOdp, buildPptx } from "../support/office-fixtures.ts";

function insert(bytes: Uint8Array, path: string, before: string, extra: string) {
  const files = unzipSync(bytes);
  const part = files[path];
  assert.ok(part);
  const xml = strFromU8(part);
  assert.ok(xml.includes(before));
  files[path] = strToU8(xml.replace(before, extra + before));
  return zipSync(files);
}

test("PPTX sections do not count their slides twice", async () => {
  const deck = insert(
    buildPptx(),
    "ppt/presentation.xml",
    "</p:presentation>",
    '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">' +
      '<p14:section name="Intro" id="{00000000-0000-0000-0000-000000000001}"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>' +
      '<p14:section name="Body" id="{00000000-0000-0000-0000-000000000002}"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="258"/></p14:sldIdLst></p14:section>' +
      "</p14:sectionLst></p:ext></p:extLst>",
  );
  assert.equal((await estimate(deck)).pages, 3);
  const doc = await convert(deck, { limits: { maxPages: 3 } });
  assert.equal(doc.metadata.pageCount, 3);
  assert.deepEqual(
    doc.anchors.map((a) => a.slide),
    [1, 2, 3],
  );
});

test("ODP empty slide keeps later slide numbers and the last selection", async () => {
  const deck = insert(
    buildOdp(),
    "content.xml",
    '<draw:page draw:name="page2">',
    '<draw:page draw:name="blank"/>',
  );
  assert.equal((await estimate(deck)).pages, 4);
  const doc = await convert(deck);
  assert.equal(doc.metadata.pageCount, 4);
  assert.deepEqual(
    doc.anchors.map((a) => a.slide),
    [1, 3, 4],
  );
  const last = await convert(deck, { pages: "4" });
  assert.equal(last.markdown, "## Wrap up\n\nThank you\n");
  assert.deepEqual(
    last.anchors.map((a) => a.slide),
    [4],
  );
});
