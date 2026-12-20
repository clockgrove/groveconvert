import type { ConverterInput, PriceQuote } from "./converter.ts";
import { pdfConverter } from "./converters/pdf.ts";
import { ConvertError } from "./errors.ts";
import { type PriceEntry, priceFor } from "./prices.ts";

export interface HostedOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** fetch used for every request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** Reads the key from the environment; the value goes nowhere but the return. */
export function readKey(converter: string, keyEnv: string): string {
  const key = process.env[keyEnv];
  if (key === undefined || key === "") {
    throw new ConvertError(
      "credential_missing",
      `${converter} needs a key in the environment variable ${keyEnv}, which is not set`,
      { converter, keyEnv },
    );
  }
  return key;
}

/** Checks the variable name given at construction. */
export function checkKeyEnv(converter: string, keyEnv: unknown): string {
  if (typeof keyEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) {
    throw new ConvertError(
      "credential_missing",
      `${converter} needs keyEnv, the name of the environment variable that holds its key`,
      { converter },
    );
  }
  return keyEnv;
}

export function redact(text: string, key: string): string {
  return key === "" ? text : text.split(key).join("[redacted]");
}

/** Turns anything an SDK threw into `convert_failed`, with the key removed and no cause kept. */
export function hostedFailure(converter: string, key: string, e: unknown): ConvertError {
  if (e instanceof ConvertError) {
    return new ConvertError(e.code, redact(e.message, key), e.details);
  }
  const msg = e instanceof Error ? e.message : String(e);
  const raw = e as { statusCode?: unknown; status?: unknown } | null;
  const status = [raw?.statusCode, raw?.status].find((s) => typeof s === "number");
  return new ConvertError(
    "convert_failed",
    redact(`${converter} request failed: ${msg}`, key),
    status === undefined ? { converter } : { converter, status },
  );
}

/** Pages of a PDF, counted, or 1 for an image. */
export async function countPages(
  input: ConverterInput,
): Promise<{ pages: number; pagesExact: boolean }> {
  if (input.mediaType === "application/pdf") {
    const e = await pdfConverter.estimate(input);
    return { pages: e.pages, pagesExact: e.pagesExact };
  }
  return { pages: 1, pagesExact: true };
}

/** pages x rate rounded to 6 decimals; "unknown" when the entry has no rate or no read date. */
export function quoteFrom(entry: PriceEntry | undefined, pages: number): PriceQuote | "unknown" {
  if (entry === undefined || entry.usdPerPage === "unknown" || entry.read === undefined) {
    return "unknown";
  }
  return {
    usd: Math.round(pages * entry.usdPerPage * 1e6) / 1e6,
    source: entry.source,
    read: entry.read,
  };
}

export function quote(converter: string, model: string, pages: number): PriceQuote | "unknown" {
  return quoteFrom(priceFor(converter, model), pages);
}

export function dataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}
