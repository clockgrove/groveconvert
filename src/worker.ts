import { parentPort, workerData } from "node:worker_threads";
import { type WorkerData, runPipeline } from "./convert.ts";
import { defaultRegistry } from "./converters/index.ts";
import { toErrorRecord } from "./errors.ts";

const data = workerData as WorkerData;
try {
  const document = await runPipeline(data.bytes, { ...data, registry: defaultRegistry() });
  parentPort?.postMessage({ ok: true, document });
} catch (e) {
  parentPort?.postMessage({ ok: false, error: toErrorRecord(e) });
}
