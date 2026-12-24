import { parentPort } from "node:worker_threads";
import { type AssetStore, type WorkerCall, runEstimate, runPipeline } from "./convert.ts";
import { defaultRegistry } from "./converters/index.ts";
import { toErrorRecord } from "./errors.ts";
import { useState } from "./native.ts";
import type { WorkerMessage, WorkerReply } from "./worker-pool.ts";

function reply(message: WorkerReply, transfer: ArrayBuffer[] = []): void {
  parentPort?.postMessage(message, transfer);
}

/** Runs one call; the caller then ends this worker, or sends it another. */
async function run(data: WorkerMessage<WorkerCall>): Promise<void> {
  useState(data.state);
  try {
    const options = { ...data, registry: defaultRegistry() };
    if (data.task === "convertAssets") {
      const assets: AssetStore = { bytes: new Map(), total: 0 };
      const document = await runPipeline(data.bytes, { ...options, assets });
      const transferList = [...assets.bytes.values()].map((b) => b.buffer as ArrayBuffer);
      reply({ ok: true, result: { document, assets: assets.bytes } }, transferList);
    } else {
      const result =
        data.task === "estimate"
          ? await runEstimate(data.bytes, options)
          : await runPipeline(data.bytes, options);
      reply({ ok: true, result });
    }
  } catch (e) {
    reply({ ok: false, error: toErrorRecord(e) });
  }
}

parentPort?.on("message", run);
