export type Provider = "cuda" | "coreml" | "dml" | "cpu";
export const devices = ["auto", "cpu", "coreml"] as const;
export type Device = (typeof devices)[number];

export interface DeviceReport {
  component: "cohere" | "whisper" | "parakeet" | "silero";
  provider: Provider;
  /** False when the engine cannot confirm it used the provider. */
  verified: boolean;
  /** True when another provider failed first. */
  fallback: boolean;
}

export type OnDevice = (report: DeviceReport) => void;

export function pickProvider(
  device: Device,
  host: { platform: string; arch: string } = process,
): Provider {
  // Core ML was slower than the CPU for every speech model where both were timed, so it runs only when named.
  if (device === "coreml" && host.platform === "darwin" && host.arch === "arm64") return "coreml";
  if (device !== "auto") return "cpu";
  if (host.platform === "linux" && host.arch === "x64") return "cuda";
  if (host.platform === "win32" && host.arch === "x64") return "dml";
  return "cpu";
}

/**
 * Loads a model at its first use and runs it, on the machine's own accelerator when it works, else on
 * the CPU. A model that fails on the accelerator, while loading or later, is loaded again on the CPU.
 */
export function modelSession<T>(
  component: DeviceReport["component"],
  first: Provider,
  load: (provider: Provider) => Promise<T>,
  options: { onDevice?: OnDevice; confirms: boolean },
): <R>(use: (model: T) => R | Promise<R>) => Promise<R> {
  let provider = first;
  let model: Promise<T> | undefined;
  let reported: Provider | undefined;
  return async function run<R>(use: (model: T) => R | Promise<R>): Promise<R> {
    const tried = provider;
    model ??= (async () => load(tried))();
    const current = model;
    try {
      const result = await use(await current);
      if (reported !== tried && provider === tried) {
        reported = tried;
        options.onDevice?.({
          component,
          provider: tried,
          verified: tried === "cpu" || options.confirms,
          fallback: tried !== first,
        });
      }
      return result;
    } catch (e) {
      if (tried === "cpu") {
        // The next call may find what was missing.
        if (model === current && reported === undefined) model = undefined;
        throw e;
      }
      // Calls that fail together on one model share its replacement.
      if (model === current) {
        provider = "cpu";
        model = undefined;
      }
      return run(use);
    }
  };
}
