import { Worker } from "node:worker_threads";
import { ConvertError, type ErrorRecord, fromErrorRecord, refuse } from "./errors.ts";
import { end, newState, unwatch, watch } from "./native.ts";

/** What a worker answers to a call. */
export type WorkerReply = { ok: true; result: unknown } | { ok: false; error: ErrorRecord };

/** A call as the worker gets it, with the state that `native.ts` shares with it. */
export type WorkerMessage<Call> = Call & { state: SharedArrayBuffer };

export interface WorkerOptions {
  /** Buffers handed over to the worker. */
  transfer: ArrayBuffer[];
  /** Largest JavaScript heap; more ends the worker. */
  maxMemoryMb: number;
  /** Ends the worker, and the call with the signal's reason. */
  signal: AbortSignal;
  /** Whether the worker may take another call after this result; after an error it never does. */
  reuseAfter: (result: unknown) => boolean;
}

/** How long a worker waits for a call before it is stopped. */
const IDLE_MS = 10_000;
/**
 * Workers kept waiting, enough for the calls an app makes at the same time. That does not depend on the
 * processors: with a place for one alone, the worker started ahead takes it, and each call starts another.
 */
const MOST_IDLE = 8;
/** Calls after which a worker is replaced. */
const MOST_CALLS = 1000;

interface PooledWorker {
  worker: Worker;
  maxMemoryMb: number;
  calls: number;
}

/** Workers that wait for a call; `stop` ends the waiting, not the worker. */
const idle: (PooledWorker & { stop: () => void })[] = [];
let calls = 0;

/**
 * A worker takes over Node's own flags, but its file refuses `--input-type`, which code given to `node -e`
 * needs. Only then the flags are named one by one: those that load code first or resolve it.
 */
function workerArgv(argv: readonly string[]): { execArgv?: string[] } {
  if (!argv.some((a) => a.startsWith("--input-type"))) return {};
  const kept = /^(?:--(?:import|require|conditions|experimental-loader|loader)|-r|-C)(=|$)/;
  return {
    execArgv: argv.flatMap((a, i) => {
      const flag = kept.exec(a);
      return flag ? (flag[1] === "=" ? [a] : [a, argv[i + 1] ?? ""]) : [];
    }),
  };
}

function startWorker(maxMemoryMb: number): Worker {
  const url = new URL(
    import.meta.url.endsWith(".ts") ? "./worker.ts" : "./worker.js",
    import.meta.url,
  );
  return new Worker(url, {
    ...workerArgv(process.execArgv),
    resourceLimits: {
      maxOldGenerationSizeMb: maxMemoryMb,
      maxYoungGenerationSizeMb: Math.max(16, Math.min(128, Math.floor(maxMemoryMb / 8))),
      stackSizeMb: 4,
    },
  });
}

/** Keeps a worker for a later call. It does not keep the process alive, and is stopped when no call comes. */
function keep(pooled: PooledWorker): void {
  const { worker } = pooled;
  worker.unref();
  const drop = () => {
    stop();
    void worker.terminate();
  };
  const timer = setTimeout(drop, IDLE_MS).unref();
  const stop = () => {
    clearTimeout(timer);
    worker.off("error", drop).off("exit", drop);
    const at = idle.findIndex((w) => w.worker === worker);
    if (at >= 0) idle.splice(at, 1);
  };
  worker.on("error", drop).on("exit", drop);
  idle.push({ ...pooled, stop });
}

/**
 * A worker for one call: one that waits, else a new one. From a process's second call on, one is started
 * ahead when none waits, since starting one takes longer than most conversions.
 */
function takeWorker(maxMemoryMb: number): PooledWorker {
  const ready = idle.findLast((w) => w.maxMemoryMb === maxMemoryMb);
  ready?.stop();
  const worker = ready?.worker ?? startWorker(maxMemoryMb);
  worker.ref();
  if (++calls > 1 && idle.length === 0) {
    keep({ worker: startWorker(maxMemoryMb), maxMemoryMb, calls: 0 });
  }
  return { worker, maxMemoryMb, calls: (ready?.calls ?? 0) + 1 };
}

/** Whether a worker may be kept after its call. */
const hasRoom = ({ calls }: PooledWorker): boolean => calls < MOST_CALLS && idle.length < MOST_IDLE;

/** Runs one call in a worker (`worker.ts`) that no other call uses at the time. */
export async function runInWorker<T>(call: object, options: WorkerOptions): Promise<T> {
  const { transfer, maxMemoryMb, signal, reuseAfter } = options;
  signal.throwIfAborted();
  const state = newState();
  return new Promise<T>((resolve, reject) => {
    const pooled = takeWorker(maxMemoryMb);
    const { worker } = pooled;
    let settled = false;
    const finish = (fn: () => void, again = false): void => {
      if (settled) return;
      settled = true;
      clearInterval(heap);
      signal.removeEventListener("abort", cancel);
      worker.off("message", onReply).off("error", onError).off("exit", onExit);
      if (again) {
        unwatch(state);
        keep(pooled);
      } else {
        // Ending a worker can still raise an error, which is no longer anyone's.
        worker.on("error", () => {});
        end(worker, state);
      }
      fn();
    };
    const cancel = () => finish(() => reject(signal.reason));
    const tooMuchMemory = () =>
      refuse("maxMemoryMb", `Conversion used more than ${maxMemoryMb} MiB`);
    // `--max-old-space-size` on the host process overrides `resourceLimits`, so the heap is watched too.
    const heap = setInterval(() => {
      worker.getHeapStatistics().then(
        ({ used_heap_size }) => {
          if (used_heap_size > maxMemoryMb * 1024 * 1024) {
            finish(() => reject(tooMuchMemory()));
          }
        },
        () => {},
      );
    }, 100);
    const onReply = (reply: WorkerReply) =>
      finish(
        () => (reply.ok ? resolve(reply.result as T) : reject(fromErrorRecord(reply.error))),
        reply.ok && hasRoom(pooled) && reuseAfter(reply.result),
      );
    const onError = (e: Error & { code?: string }) =>
      finish(() =>
        reject(
          e.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? tooMuchMemory()
            : new ConvertError("convert_failed", e.message, {}, { cause: e }),
        ),
      );
    const onExit = (code: number) =>
      finish(() =>
        reject(new ConvertError("convert_failed", `Worker exited with code ${code}`, {})),
      );
    worker.on("message", onReply).on("error", onError).on("exit", onExit);
    signal.addEventListener("abort", cancel, { once: true });
    watch(state);
    worker.postMessage({ ...call, state }, transfer);
  });
}
