import assert from "node:assert/strict";
import { test } from "node:test";
import { type CanonicalDocument, chunk, convert, outline } from "../src/index.ts";

function checkBody(doc: CanonicalDocument, path: string[]) {
  const at = doc.markdown.indexOf("Body");
  const piece = chunk(doc).find((c) => c.start <= at && at < c.end);
  const segment = doc.segments.find((s) => s.start <= at && at < s.end);
  const section = path.join(" > ");
  assert.deepEqual(outline(doc).at(-1)?.path, path);
  assert.deepEqual(piece?.headings, path);
  assert.deepEqual(
    piece?.anchors.map((a) => a.section),
    [section],
  );
  assert.deepEqual(
    segment?.anchors.map((id) => doc.anchors.find((a) => a.id === id)?.section),
    [section],
  );
}

test("a picture starts a sibling section named by its alt text", async () => {
  const input =
    "# Guide\n\n## Before\n\nIntro\n\n## ![Getting   started][pic]\n\nBody\n\n[pic]: start.png";
  const doc = await convert(new TextEncoder().encode(input), { name: "guide.md" });
  checkBody(doc, ["Guide", "Getting started"]);
});

for (const [name, input] of [
  ["readme.md", "# [![Acorn](logo.png)](/)\n\nBody"],
  ["index.html", '<h1><img alt="Acorn" src="logo.png"></h1><p>Body</p>'],
] as const) {
  test(`a logo gives ${name} its title and anchors`, async () => {
    const doc = await convert(new TextEncoder().encode(input), { name });
    assert.equal(doc.metadata.title, "Acorn");
    checkBody(doc, ["Acorn"]);
  });
}
