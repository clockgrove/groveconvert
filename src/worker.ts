import { parentPort, workerData } from "node:worker_threads";
import { type WorkerData, runEstimate, runPipeline } from "./convert.ts";
import { defaultRegistry } from "./converters/index.ts";
import { toErrorRecord } from "./errors.ts";

const data = workerData as WorkerData;
try {
  const options = { ...data, registry: defaultRegistry() };
  const result =
    data.task === "estimate"
      ? await runEstimate(data.bytes, options)
      : await runPipeline(data.bytes, options);
  parentPort?.postMessage({ ok: true, result });
} catch (e) {
  parentPort?.postMessage({ ok: false, error: toErrorRecord(e) });
}
