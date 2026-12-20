import assert from "node:assert/strict";
import { test } from "node:test";
import * as groveconvert from "../src/index.ts";

test("the package entry loads", () => {
  assert.equal(typeof groveconvert, "object");
});
