import assert from "node:assert/strict";
import { test } from "node:test";
import * as groveconvert from "../src/index.ts";

test("the package entry exports the public API", () => {
  assert.equal(typeof groveconvert.convert, "function");
  assert.equal(typeof groveconvert.estimate, "function");
  assert.equal(typeof groveconvert.Registry, "function");
  assert.equal(typeof groveconvert.defaultRegistry, "function");
  assert.equal(typeof groveconvert.ConvertError, "function");
  assert.equal(typeof groveconvert.canonicalDocumentSchema, "object");
  assert.equal(typeof groveconvert.available, "function");
  assert.equal(typeof groveconvert.describe, "function");
  assert.equal(groveconvert.liteparseConverter.id, "liteparse");
  assert.equal(groveconvert.liteparseWasmConverter.id, "liteparse-wasm");
  assert.ok(groveconvert.defaultRegistry().get(groveconvert.pdfConverter.id));
});
