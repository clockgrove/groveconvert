import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert } from "../src/index.ts";

const shared =
  "## Results\n\nRevenue grew, see [the summary](https://example.com/summary).\n\n- North\n- South\n\n| Region | Revenue |\n| ------ | ------- |\n| North  | 12      |\n| South  | 9       |";

/** From the `## Results` heading through the last table row. */
async function sharedBlocks(file: string): Promise<string> {
  const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
  const doc = await convert(bytes, { name: file.split("/").pop() });
  const start = doc.markdown.indexOf("## Results");
  const lastRow = "| South  | 9       |";
  const end = doc.markdown.indexOf(lastRow) + lastRow.length;
  assert.ok(start >= 0 && end > start, `${file} has the shared blocks`);
  return doc.markdown.slice(start, end);
}

test("the same heading, link, list and table serialise identically from HTML, DOCX and markdown", async () => {
  const html = await sharedBlocks("html/report.html");
  const docx = await sharedBlocks("office/report.docx");
  const markdown = await sharedBlocks("markdown/report.mdown");
  assert.equal(html, shared);
  assert.equal(docx, html);
  assert.equal(markdown, html);
});
