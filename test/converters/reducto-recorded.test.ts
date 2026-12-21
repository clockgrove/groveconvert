import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { convert, memoryCache, reductoConverter } from "../../src/index.ts";

// Reducto's published fidelity-example.pdf run, https://docs.reducto.ai/quickstart#understanding-the-response
// Omit job_id and studio_link and retain only the title. The recorded result has no type tag.
test("Reducto replays the recorded sample statement response without a result type", async (t) => {
  const pdf = readFileSync(new URL("../fixtures/pdf/scanned.pdf", import.meta.url));
  const parse = readFileSync(
    new URL("../fixtures/hosted/reducto-recorded.json", import.meta.url),
    "utf8",
  );
  const keyEnv = "GC_REDUCTO_REPLAY_KEY";
  const saved = process.env[keyEnv];
  t.after(() => {
    if (saved === undefined) delete process.env[keyEnv];
    else process.env[keyEnv] = saved;
  });
  process.env[keyEnv] = "test-value";
  const hosted = reductoConverter({
    keyEnv,
    retention: "provider-terms",
    async fetch(url) {
      if (String(url).endsWith("/upload")) return Response.json({ file_id: "reducto://sample" });
      assert.equal(String(url), "https://platform.reducto.ai/parse");
      return new Response(parse, { headers: { "content-type": "application/json" } });
    },
  });
  const document = await convert(pdf, {
    converters: [hosted],
    converter: hosted.id,
    cache: memoryCache(),
  });
  assert.equal(document.metadata.pageCount, 3);
  assert.equal(
    document.markdown,
    "\\*\\*\\* SAMPLE STATEMENT \\*\\*\\*\nFor informational purposes only\n",
  );
  assert.deepEqual(document.anchors, [
    { id: "a1", page: 1, bbox: [0.351, 0.029, 0.647, 0.029 + 0.057] },
  ]);
});
