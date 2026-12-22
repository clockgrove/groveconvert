import type { Worker } from "node:worker_threads";

/**
 * LiteParse's native code goes on reading its parser's settings on threads of its own until a call
 * returns. Ending a worker frees them, and then the whole process can crash. So a worker in such a call is
 * not ended from outside: it is marked, and ends itself when the call returns. A process that ends takes its
 * workers with it, so it waits for such a call first.
 */
const BUSY = 1;
const ENDED = 2;
/** The longest a process that is ending waits for native calls to return. */
const EXIT_WAIT_MS = 60_000;

/** Shared between a call and its worker; set in the worker only. */
let state: Int32Array | undefined;
let running = 0;

export const newState = (): SharedArrayBuffer => new SharedArrayBuffer(4);

/** In a worker: says which state the caller watches. */
export function useState(shared: SharedArrayBuffer): void {
  state = new Int32Array(shared);
}

/**
 * In a worker: no native call runs now. Ends the worker when it was marked meanwhile: in a worker thread
 * `process.exit` ends that thread only.
 */
function rest(state: Int32Array): void {
  const before = Atomics.and(state, 0, ~BUSY);
  Atomics.notify(state, 0);
  if (before & ENDED) process.exit();
}

/** Runs one native call. Outside a worker of `convert` it only calls `work`. */
export async function runNative<T>(work: () => Promise<T>): Promise<T> {
  if (state && Atomics.or(state, 0, BUSY) & ENDED && running === 0) rest(state);
  running++;
  try {
    return await work();
  } finally {
    running--;
    if (state && running === 0) rest(state);
  }
}

/** The state of each worker that may be in a native call. */
const watched = new Map<SharedArrayBuffer, Int32Array>();
let atExit = false;

/** In the caller: from now on the process, when it ends, waits for this worker's native call. */
export function watch(shared: SharedArrayBuffer): void {
  watched.set(shared, new Int32Array(shared));
  if (atExit) return;
  atExit = true;
  process.on("exit", () => awaitNative());
}

/** In the caller: this worker makes no more native calls for the state. */
export const unwatch = (shared: SharedArrayBuffer): boolean => watched.delete(shared);

/**
 * Nothing asynchronous runs while a process exits, so this blocks. The workers go on meanwhile. A call that
 * does not return in time would make an ordinary exit crash or hang, so then the process is killed.
 */
export function awaitNative(waitMs = EXIT_WAIT_MS): void {
  const until = Date.now() + waitMs;
  // First all are marked, so that none starts another call.
  for (const state of watched.values()) Atomics.or(state, 0, ENDED);
  for (const state of watched.values()) {
    for (let now = Atomics.load(state, 0); now & BUSY; now = Atomics.load(state, 0)) {
      if (Atomics.wait(state, 0, now, Math.max(0, until - Date.now())) === "timed-out") {
        process.kill(process.pid, "SIGKILL");
      }
    }
  }
}

/** Ends a worker now, or as soon as its native call returns. It no longer keeps the process alive. */
export function end(worker: Worker, shared: SharedArrayBuffer): void {
  if (Atomics.or(new Int32Array(shared), 0, ENDED) & BUSY) {
    worker.unref();
    worker.once("exit", () => unwatch(shared));
  } else {
    unwatch(shared);
    void worker.terminate();
  }
}
