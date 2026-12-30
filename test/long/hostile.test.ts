import assert from "node:assert/strict";
import { test } from "node:test";
import { convert } from "../../src/index.ts";
import { refusal, sharedBomb } from "../support/hostile.ts";

test("a zip bomb is refused for its inflated size under the default limits", async () => {
  const bomb = sharedBomb();
  assert.ok(bomb.length < 1024 * 1024, `bomb is ${bomb.length} bytes`);
  const e = await refusal(convert(bomb, { name: "bomb.docx" }));
  assert.equal(e.code, "input_refused");
  assert.equal(e.details.limit, "maxInflatedBytes");
});
