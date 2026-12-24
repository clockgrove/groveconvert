import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { type CanonicalDocument, type ConvertOptions, convert } from "../../src/index.ts";

const deck = (type: string) =>
  readFileSync(new URL(`../../benchmark/files/deck.${type}`, import.meta.url));

/** The places the segment that holds `text` is anchored to. */
function placesOf(doc: CanonicalDocument, text: string) {
  const at = doc.markdown.indexOf(text);
  assert.notEqual(at, -1, text);
  const segment = doc.segments.find((s) => s.start <= at && at + text.length <= s.end);
  return (segment?.anchors ?? []).map((id) => {
    const { id: _, ...place } = doc.anchors.find(
      (a) => a.id === id,
    ) as (typeof doc.anchors)[number];
    return place;
  });
}

/** deck.ppt with some of its bytes changed. */
function edited(change: (file: Buffer) => void, options: ConvertOptions = {}) {
  const file = deck("ppt");
  change(file);
  return convert(file, { name: "deck.ppt", ...options });
}

/** Where the record with this content starts, found by its header and content. */
function find(file: Buffer, type: number, content: Buffer): number {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(type);
  head.writeUInt32LE(content.length, 2);
  const at = file.indexOf(Buffer.concat([head, content]));
  assert.notEqual(at, -1);
  return at - 2;
}
const textAtom = (file: Buffer, text: string) => find(file, 0xfa0, Buffer.from(text, "utf16le"));
/** Marks a text as a title, as PowerPoint does; LibreOffice wrote it as other text. */
const markTitle = (file: Buffer, text: string) => file.writeUInt32LE(0, textAtom(file, text) - 4);
/** The start of the shape around a text: the last shape record before it. */
const shapeOf = (file: Buffer, text: string) =>
  file.lastIndexOf(Buffer.from([0x0f, 0, 0x04, 0xf0]), textAtom(file, text));
const anchorOf = (file: Buffer, text: string) =>
  file.indexOf(Buffer.from([0x0f, 0xf0, 16, 0, 0, 0]), shapeOf(file, text)) + 6;

const cells = "Item Budget Forecast Racking 64,000 61,250 Movers 18,500 21,900".split(" ");

test("a legacy presentation gives the slides, table and passages of its PPTX twin", async () => {
  const ppt = await convert(deck("ppt"), { name: "deck.ppt" });
  const pptx = await convert(deck("pptx"), { name: "deck.pptx" });
  assert.match(
    ppt.markdown,
    /\| Item \| Budget \| Forecast \|\n\| - \| - \| - \|\n\| Racking \| 64,000 \| 61,250 \|\n\| Movers \| 18,500 \| 21,900 \|/,
  );
  assert.deepEqual(placesOf(ppt, "Racking arrives in May"), [{ slide: 2 }]);
  assert.deepEqual(placesOf(ppt, "61,250"), [{ slide: 3 }]);
  assert.equal(ppt.markdown, pptx.markdown);
  assert.deepEqual(ppt.segments, pptx.segments);
  assert.deepEqual(ppt.anchors, pptx.anchors);
  assert.equal(ppt.metadata.pageCount, 3);
});

test("slide numbers follow the file's slide list, not the order slides are stored in", async () => {
  const doc = await edited((file) => {
    const entry = (id: number) => file.indexOf(Buffer.from([0xf3, 3, 20, 0, 0, 0, id, 0, 0, 0, 4]));
    const [first, second] = [entry(5), entry(6)];
    file.writeUInt32LE(6, first + 6);
    file.writeUInt32LE(5, second + 6);
  });
  assert.match(doc.markdown, /^What changed/);
  assert.deepEqual(placesOf(doc, "Racking arrives in May"), [{ slide: 1 }]);
  assert.deepEqual(placesOf(doc, "Warehouse Move"), [{ slide: 2 }]);
});

test("a marked title names a section on its own slide only, and a selection keeps it", async () => {
  const mark = (file: Buffer) => markTitle(file, "What changed");
  const doc = await edited(mark);
  assert.deepEqual(placesOf(doc, "Warehouse Move"), [{ slide: 1 }]);
  assert.deepEqual(placesOf(doc, "Racking arrives in May"), [
    { slide: 2 },
    { section: "What changed" },
  ]);
  assert.deepEqual(placesOf(doc, "61,250"), [{ slide: 3 }]);
  const one = await edited(mark, { pages: "2" });
  assert.deepEqual(placesOf(one, "Racking arrives in May"), [
    { slide: 2 },
    { section: "What changed" },
  ]);
  assert.equal(one.anchors.length, 2);
});

test("a merged cell keeps its place, and its span leaves a blank cell", async () => {
  const doc = await edited((file) => {
    const right = file.readInt32LE(anchorOf(file, "Forecast") + 8);
    file.writeInt32LE(right, anchorOf(file, "Budget") + 8);
    const [shape, text] = [shapeOf(file, "Forecast"), textAtom(file, "Forecast")];
    file.writeUInt16LE(0x7777, shape + 2);
    file.writeUInt16LE(0x7777, text + 2);
  });
  assert.match(doc.markdown, /\| Item \| Budget \| +\|\n.*\n\| Racking \| 64,000 \| 61,250 \|/);
});

test("cells that form no grid stay paragraphs on their slide", async () => {
  const doc = await edited((file) => {
    const at = anchorOf(file, "Item");
    file.copy(file, anchorOf(file, "Budget"), at, at + 16);
  });
  assert.ok(doc.markdown.includes(cells.join("\n\n")));
  assert.deepEqual(placesOf(doc, "61,250"), [{ slide: 3 }]);
});

test("without a readable slide list the text stays and no slide number is made up", async () => {
  const doc = await edited((file) => {
    markTitle(file, "What changed");
    const at = file.indexOf(Buffer.from([0x72, 0x17, 44, 0, 0, 0]));
    assert.notEqual(at, -1);
    file.writeUInt16LE(0x7777, at);
  });
  assert.ok(doc.markdown.includes(cells.join("\n\n")));
  assert.deepEqual(placesOf(doc, "Racking arrives in May"), [{ section: "What changed" }]);
  assert.ok(doc.anchors.every((a) => a.slide === undefined));
  assert.equal(doc.metadata.pageCount, undefined);
});
