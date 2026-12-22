import { parentPort } from "node:worker_threads";
import { type AssetStore, type WorkerData, runEstimate, runPipeline } from "./convert.ts";
import { defaultRegistry } from "./converters/index.ts";
import { toErrorRecord } from "./errors.ts";
import { useState } from "./native.ts";

/** Runs one call; the caller then ends this worker, or sends it another. */
async function run(data: WorkerData): Promise<void> {
  useState(data.state);
  try {
    const options = { ...data, registry: defaultRegistry() };
    if (data.task === "convertAssets") {
      const assets: AssetStore = { bytes: new Map(), total: 0 };
      const document = await runPipeline(data.bytes, { ...options, assets });
      const transferList = [...assets.bytes.values()].map((b) => b.buffer as ArrayBuffer);
      parentPort?.postMessage(
        { ok: true, result: { document, assets: assets.bytes } },
        transferList,
      );
    } else {
      const result =
        data.task === "estimate"
          ? await runEstimate(data.bytes, options)
          : await runPipeline(data.bytes, options);
      parentPort?.postMessage({ ok: true, result });
    }
  } catch (e) {
    parentPort?.postMessage({ ok: false, error: toErrorRecord(e) });
  }
}

parentPort?.on("message", run);
