import type { Limits } from "./limits.ts";

/** Why a conversion, or the capture of a page, failed. */
export type ErrorCode =
  | "unsupported_media"
  | "converter_missing"
  | "input_refused"
  | "hosted_not_named"
  | "credential_missing"
  | "convert_failed"
  | "page_failed"
  | "service_failed"
  | "unavailable"
  | "invalid_input";

export const errorCodes: readonly ErrorCode[] = [
  "unsupported_media",
  "converter_missing",
  "input_refused",
  "hosted_not_named",
  "credential_missing",
  "convert_failed",
  "page_failed",
  "service_failed",
  "unavailable",
  "invalid_input",
];

/** Structured context of an error. */
export interface ErrorDetails {
  mediaType?: string;
  /** The limit that refused the input. */
  limit?: keyof Limits;
  reason?: string;
  converter?: string;
  [key: string]: unknown;
}

/** Typed conversion error. */
export class ConvertError extends Error {
  readonly code: ErrorCode;
  readonly details: ErrorDetails;

  constructor(
    code: ErrorCode,
    message: string,
    details: ErrorDetails = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ConvertError";
    this.code = code;
    this.details = details;
  }
}

/** Plain-data form of a `ConvertError`, safe to send across a worker boundary. */
export interface ErrorRecord {
  code: ErrorCode;
  message: string;
  details: ErrorDetails;
}

/** Turns any thrown value into a record; anything but a `ConvertError` becomes `convert_failed`. */
export function toErrorRecord(e: unknown): ErrorRecord {
  if (e instanceof ConvertError) return { code: e.code, message: e.message, details: e.details };
  return {
    code: "convert_failed",
    message: e instanceof Error ? e.message : String(e),
    details: {},
  };
}

/** Rebuilds a `ConvertError` from a record. */
export function fromErrorRecord(r: ErrorRecord): ConvertError {
  return new ConvertError(r.code, r.message, r.details);
}

/** An `input_refused` error naming the limit that refused the input. */
export function refuse(
  limit: keyof Limits,
  message: string,
  details: ErrorDetails = {},
): ConvertError {
  return new ConvertError("input_refused", message, { ...details, limit });
}
