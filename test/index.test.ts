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
  const context: groveconvert.ContextDevOptions = {
    keyEnv: "CONTEXT_API_KEY",
    retention: "provider-terms",
  };
  const jina: groveconvert.JinaReaderOptions = {
    keyEnv: "JINA_API_KEY",
    retention: "provider-terms",
  };
  assert.equal(groveconvert.contextDevConverter(context).id, "context-dev");
  assert.equal(groveconvert.jinaReaderConverter(jina).id, "jina-reader");
  assert.equal(typeof groveconvert.mistralOcrConverter, "function");
  assert.equal(typeof groveconvert.visionConverter, "function");
  assert.equal(typeof groveconvert.visionPrompt, "string");
  assert.equal(typeof groveconvert.memoryCache, "function");
  assert.equal(typeof groveconvert.directoryCache, "function");
  assert.equal(typeof groveconvert.cacheKey, "function");
  assert.ok(Array.isArray(groveconvert.priceTable));
  assert.ok(groveconvert.defaultRegistry().get(groveconvert.pdfConverter.id));
});
