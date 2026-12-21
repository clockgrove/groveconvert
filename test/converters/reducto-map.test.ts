import assert from "node:assert/strict";
import { test } from "node:test";
import { mapReducto } from "../../src/converters/reducto-map.ts";
import { defaultLimits } from "../../src/limits.ts";
import { serialize } from "../../src/serialize.ts";

const input = {
  bytes: new Uint8Array(),
  mediaType: "application/pdf",
  depth: 0,
  limits: { ...defaultLimits, maxBytes: 2 },
  hints: {},
};
const bbox = { page: 2, left: 0.25, top: 0, width: 0.5, height: 0.5 };

test("Reducto preserves blockless chunks and maps each table to its own segment", async () => {
  const result = await mapReducto(
    [
      { content: "# Summary", blocks: [] },
      {
        content: "duplicate",
        blocks: [{ type: "Table", content: "| Name |\n| --- |\n| Joe |", bbox }],
      },
    ],
    input,
    async () => undefined,
  );
  assert.deepEqual(result.anchors, [{ id: "a1", page: 2, bbox: [0.25, 0, 0.75, 0.5] }]);
  const { markdown, segments } = serialize(result.tree);
  assert.equal(markdown, "# Summary\n\n| Name |\n| ---- |\n| Joe  |\n");
  assert.deepEqual(segments, [{ start: 11, end: markdown.length - 1, anchors: ["a1"] }]);
});

test("Reducto keeps figure descriptions and anchored warnings when crops are unavailable or oversized", async () => {
  const figure = { type: "Figure", content: "Chart", bbox };
  const result = await mapReducto(
    [
      {
        content: "",
        blocks: [
          figure,
          { ...figure, content: "Plot", image_url: "https://storage.reducto.ai/plot.png" },
        ],
      },
    ],
    input,
    async () => ({ mediaType: "image/png", bytes: new Uint8Array(3) }),
  );
  assert.deepEqual(
    result.warnings.map(({ code, anchor }) => [code, anchor]),
    [
      ["image_missing", "a1"],
      ["asset_over_limit", "a1"],
    ],
  );
  assert.deepEqual(result.assets, []);
  assert.equal(serialize(result.tree).markdown, "Chart\n\nPlot\n");
});
