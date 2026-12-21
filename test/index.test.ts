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
  assert.equal(typeof groveconvert.googleDocumentAiConverter, "function");
  assert.equal(typeof groveconvert.textractConverter, "function");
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
  assert.equal(typeof groveconvert.reductoConverter, "function");
  assert.equal(typeof groveconvert.visionConverter, "function");
  assert.equal(typeof groveconvert.visionPrompt, "string");
  assert.equal(typeof groveconvert.memoryCache, "function");
  assert.equal(typeof groveconvert.directoryCache, "function");
  assert.equal(typeof groveconvert.cacheKey, "function");
  assert.ok(Array.isArray(groveconvert.priceTable));
  assert.ok(groveconvert.defaultRegistry().get(groveconvert.pdfConverter.id));
});

const azureOptions: groveconvert.AzureOptions = {
  keyEnv: "GC_AZURE_TEST_KEY",
  endpointEnv: "GC_AZURE_TEST_ENDPOINT",
  retention: "provider-terms",
  fetch: async () => assert.fail("unexpected request"),
};

const azureFactories = [
  groveconvert.azureDocumentIntelligenceConverter,
  groveconvert.azureContentUnderstandingConverter,
];

test("Azure routes require explicit selection and report unknown prices without sending input", async () => {
  const converters = azureFactories.map((factory) => factory(azureOptions));
  const registry = new groveconvert.Registry(converters);
  await assert.rejects(registry.select("image/png"), { code: "hosted_not_named" });
  for (const c of converters) {
    assert.equal(groveconvert.defaultRegistry().get(c.id), undefined);
    assert.equal(await registry.select("image/png", c.id), c);
    assert.equal(groveconvert.priceTable.find((p) => p.converter === c.id)?.usdPerPage, "unknown");
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000", "hex");
    const estimate = await groveconvert.estimate(png, { converters, converter: c.id });
    assert.equal(estimate.price, "unknown");
    assert.equal(estimate.calls, 2);
  }
});

test("Azure estimates count only the first poll on resume", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000", "hex");
  for (const factory of azureFactories) {
    const c = factory({ ...azureOptions, operationId: "job-1" });
    const estimate = await groveconvert.estimate(png, { converters: [c], converter: c.id });
    assert.equal(estimate.calls, 1);
  }
});

test("Azure estimates flag uncounted TIFF pages as inexact", async () => {
  // Two linked TIFF image file directories.
  const tiff = Buffer.from(
    "49492a000800000001000001030001000000010000001a000000010000010300010000000100000000000000",
    "hex",
  );
  for (const factory of azureFactories) {
    const c = factory(azureOptions);
    const estimate = await groveconvert.estimate(tiff, { converters: [c], converter: c.id });
    assert.equal(estimate.mediaType, "image/tiff");
    assert.equal(estimate.pages, 1);
    assert.equal(estimate.pagesExact, false);
  }
});
