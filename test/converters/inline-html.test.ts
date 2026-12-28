import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../../src/convert.ts";
import { markdownToText } from "../../src/plain.ts";

async function checkShown(source: string, expected: string, warnings?: string[]) {
  const bytes = new TextEncoder().encode(source);
  for (const name of ["a.html", "a.md"]) {
    const doc = await convert(bytes, { name });
    const text = markdownToText(doc.markdown).replace(/\s+/g, " ").trim();
    assert.equal(text, expected, `${name}: ${source}`);
    if (warnings)
      assert.deepEqual(
        doc.warnings.map((w) => w.code),
        warnings,
      );
  }
}

for (const tag of ["pre", "xmp", "listing"]) {
  test(`HTML and Markdown keep visible text in inline ${tag}`, async () => {
    await checkShown(`a <${tag}>word</${tag}> b`, "a word b");
  });

  test(`HTML and Markdown omit hidden text in inline ${tag}`, async () => {
    await checkShown(`a <${tag} hidden>word</${tag}> b`, "a b");
    await checkShown(`a <${tag} style="display:none">word</${tag}> b`, "a b");
  });
}

test("HTML and Markdown omit hidden content in scripts and closed dialogs", async () => {
  await checkShown("a <script>word</script> b", "a b");
  await checkShown("a<dialog>word</dialog>b", "ab");
});

test("HTML and Markdown keep visible literal markup in inline xmp", async () => {
  await checkShown("Write <xmp><b>Hello</b></xmp> for bold", "Write <b>Hello</b> for bold", []);
  await checkShown("Write <xmp><p hidden>x</p></xmp> to hide", "Write <p hidden>x</p> to hide", []);
});
