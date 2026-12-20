import { refuse } from "./errors.ts";

/** Caller-tunable bounds on untrusted input; see `defaultLimits` for the defaults. */
export interface Limits {
  /** Largest accepted input in bytes. Default 104857600 (100 MiB). */
  maxBytes: number;
  /** Most entries accepted in a zip container. Default 10000. */
  maxZipEntries: number;
  /** Largest total size in bytes after inflating a container. Default 536870912 (512 MiB). */
  maxInflatedBytes: number;
  /** Deepest nesting of attachments inside attachments; the top-level file is depth 0. Default 3. */
  maxAttachmentDepth: number;
  /** Most pages (PDF pages, slides, sheets, declared document pages) a counted input may have. Default 10000. */
  maxPages: number;
  /** Conversion time allowed in milliseconds. Default 60000. */
  timeoutMs: number;
  /** Memory a conversion may use in MiB. Default 1024. */
  maxMemoryMb: number;
}

export const defaultLimits: Readonly<Limits> = Object.freeze({
  maxBytes: 104857600,
  maxZipEntries: 10000,
  maxInflatedBytes: 536870912,
  maxAttachmentDepth: 3,
  maxPages: 10000,
  timeoutMs: 60000,
  maxMemoryMb: 1024,
});

const positive: ReadonlySet<keyof Limits> = new Set(["timeoutMs", "maxMemoryMb"]);

/** Merges `partial` over the defaults; throws an `input_refused` `ConvertError` naming the limit, with `details.reason: "invalid_limit"`, for a value that is not a non-negative integer (positive for time and memory). */
export function resolveLimits(partial: Partial<Limits> = {}): Limits {
  const limits: Limits = { ...defaultLimits };
  for (const key of Object.keys(defaultLimits) as Array<keyof Limits>) {
    const value = partial[key];
    if (value === undefined) continue;
    if (!Number.isInteger(value) || value < 0 || (positive.has(key) && value === 0)) {
      throw refuse(
        key,
        `limit ${key} must be ${positive.has(key) ? "a positive" : "a non-negative"} integer, got ${String(value)}`,
        { reason: "invalid_limit" },
      );
    }
    limits[key] = value;
  }
  return limits;
}
