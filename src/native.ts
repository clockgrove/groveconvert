import type { Worker } from "node:worker_threads";

/**
 * LiteParse's native code goes on reading its parser's settings on threads of its own until a call
 * returns. Ending a worker frees them, and then the whole process can crash. So a worker in such a call is
 * not ended from outside: it is marked, and ends itself when the call returns.
 */
const BUSY = 1;
const ENDED = 2;

/** Shared between a call and its worker; set in the worker only. */
let state: Int32Array | undefined;
let running = 0;

export const newState = (): SharedArrayBuffer => new SharedArrayBuffer(4);

/** In a worker: says which state the caller watches. */
export function useState(shared: SharedArrayBuffer): void {
  state = new Int32Array(shared);
}

/** Runs one native call. Outside a worker of `convert` it only calls `work`. */
export async function runNative<T>(work: () => Promise<T>): Promise<T> {
  // In a worker thread `process.exit` ends that thread only.
  if (state && Atomics.or(state, 0, BUSY) & ENDED) process.exit();
  running++;
  try {
    return await work();
  } finally {
    running--;
    if (state && running === 0 && Atomics.and(state, 0, ~BUSY) & ENDED) process.exit();
  }
}

/** Ends a worker now, or as soon as its native call returns. It no longer keeps the process alive. */
export function end(worker: Worker, shared: SharedArrayBuffer): void {
  if (Atomics.or(new Int32Array(shared), 0, ENDED) & BUSY) worker.unref();
  else void worker.terminate();
}
