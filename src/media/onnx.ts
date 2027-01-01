import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { ConvertError } from "../errors.ts";
import { peerState, sherpaPeer, transformersPeer } from "../peers.ts";

const require = createRequire(import.meta.url);
const dll = "onnxruntime.dll";

function beside(peer: string, dependency: string): string | undefined {
  try {
    return createRequire(require.resolve(peer)).resolve(dependency);
  } catch {
    return undefined;
  }
}

// Node emits the warning synchronously on first access. Restore the caller's handler
// before invoking any native code or yielding to another task.
export function speechFfi() {
  const emit = process.emitWarning;
  process.emitWarning = new Proxy(emit, {
    apply(target, receiver, args) {
      if (
        args[1] === "ExperimentalWarning" &&
        args[0] === "FFI is an experimental feature and might change at any time"
      )
        return;
      return Reflect.apply(target, receiver, args);
    },
  });
  try {
    return process.getBuiltinModule("node:ffi");
  } finally {
    process.emitWarning = emit;
  }
}

function preload(path: string): boolean {
  const ffi = speechFfi();
  if (!ffi) return false;
  const { functions } = ffi.dlopen("kernel32.dll", {
    LoadLibraryExW: { arguments: ["pointer", "pointer", "uint32"], return: "pointer" },
  });
  // LOAD_WITH_ALTERED_SEARCH_PATH finds dependencies next to the DLL. Never
  // FreeLibrary this reference, even when the worker that acquired it exits.
  return functions.LoadLibraryExW(Buffer.from(path + "\0", "utf16le"), 0n, 8) !== 0n;
}

interface Host {
  platform: string;
  arch: string;
  root: string;
  transformersInstalled: boolean;
  resolve: typeof beside;
  load?: typeof preload;
  exists: (path: string) => boolean;
}

function prepare(host: Host) {
  // Windows reuses the first runtime by basename. Only the newer one can
  // serve both bindings, even when Sherpa is the first engine requested.
  const runtime = host.transformersInstalled
    ? host.resolve(transformersPeer.name, "onnxruntime-node")
    : undefined;
  const sherpa = runtime ? undefined : host.resolve(sherpaPeer.name, "sherpa-onnx-win-x64");
  const packaged = runtime
    ? win32.join(win32.dirname(runtime), "../bin/napi-v6/win32/x64", dll)
    : sherpa && win32.join(win32.dirname(sherpa), dll);
  try {
    if (packaged && (host.load ?? preload)(packaged)) return;
  } catch {
    // FFI or the Windows loader may be unavailable. Ordinary binding lookup
    // is safe only if it cannot find an incompatible system runtime.
  }
  const system = win32.join(host.root, "System32", dll);
  if (host.exists(system)) {
    throw new ConvertError(
      "unavailable",
      `Could not load ${packaged ?? "the packaged onnxruntime.dll"} before ${system}. Use Node.js 26.1 or later without --no-experimental-ffi and reinstall the speech package if its DLL is missing.`,
    );
  }
}

/** Wrap the peer's lazy import so every worker preloads before entering either binding. */
export function speechLoader<T>(load: () => Promise<T>, host?: Host): () => Promise<T> {
  return async () => {
    const { platform, arch } = host ?? process;
    if (platform === "win32" && arch === "x64") {
      prepare(
        host ?? {
          platform,
          arch,
          root: process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows",
          transformersInstalled: peerState(transformersPeer).installed,
          resolve: beside,
          exists: existsSync,
        },
      );
    }
    return load();
  };
}
