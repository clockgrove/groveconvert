import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { xlsSheets } from "../../src/converters/xls.ts";
import { convert } from "../../src/index.ts";

const read = async (text: string, name?: string) =>
  (await convert(new TextEncoder().encode(text), name ? { name } : {})).markdown;
const file = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../benchmark/files/${name}`, import.meta.url)));

test("prose in a text file becomes paragraphs, and its characters are not Markdown", async () => {
  assert.equal(
    await read("\uFEFFFirst line\r\nsecond *line*\r\n\r\n\r\n# not a heading\r\n", "a.txt"),
    "First line\nsecond \\*line\\*\n\n\\# not a heading\n",
  );
  assert.equal(
    await read("See (https://example.com/a_b).\n"),
    "See (<https://example.com/a_b>).\n",
  );
});

test("code, logs, data and text laid out by hand stay as they are, in one code block", async () => {
  assert.equal(
    await read("def f():\n    return 1\n", "a.py"),
    "```python\ndef f():\n    return 1\n```\n",
  );
  assert.equal(await read('{"a": 1}\n', "a.json"), '```json\n{"a": 1}\n```\n');
  assert.equal(await read("<a><b/></a>", "a.xml"), "```xml\n<a><b/></a>\n```\n");
  assert.equal(await read("12:01 up\n12:02 down\n", "a.log"), "```\n12:01 up\n12:02 down\n```\n");
  const columns = "NAME      QTY\nbolt      12\n";
  assert.equal(await read(columns), `\`\`\`\n${columns}\`\`\`\n`);
  assert.equal(await read("a ``` b\n", "a.sh"), "````sh\na ``` b\n````\n");
});

test("legacy Word, PowerPoint and Excel files convert", async () => {
  const doc = await convert(file("policy.doc"));
  assert.equal(doc.metadata.mediaType, "application/msword");
  assert.ok(doc.anchors.some((a) => a.section === "Travel Policy > Expenses > Receipts"));
  assert.match((await convert(file("deck.ppt"))).markdown, /Racking arrives in May/);
  const book = await convert(file("workbook.xls"));
  const modern = await convert(file("workbook.xlsx"));
  assert.deepEqual(
    book.anchors.map((a) => [a.sheet, a.range]),
    modern.anchors.map((a) => [a.sheet, a.range]),
  );
  assert.deepEqual(book.metadata.properties?.sheets, modern.metadata.properties?.sheets);
  assert.equal(xlsSheets(new Uint8Array(600)), undefined);
  const cut = file("workbook.xls").subarray(0, 3000);
  assert.doesNotThrow(() => xlsSheets(cut));
});
