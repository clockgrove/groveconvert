import { setTimeout as delay } from "node:timers/promises";
import type { ConverterInput, ConverterResult } from "./converter.ts";
import { ConvertError, refuse } from "./errors.ts";
import {
  checkKeyEnv,
  checkRetention,
  type HostedOptions,
  hostedFailure,
  readKey,
  redact,
  deadlineOf,
  hostedFetch,
} from "./hosted.ts";

export interface AzureOptions extends HostedOptions {
  /** Environment variable holding the HTTPS resource origin. */
  endpointEnv: string;
  /** Resume this analysis instead of uploading the file. */
  operationId?: string;
  /** Called once after a successful submission, before polling starts. */
  onOperationId?: (id: string) => void;
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

export function azureSettings(converter: string, settings: AzureOptions) {
  const { endpointEnv, operationId, onOperationId, fetch } = settings;
  const keyEnv = checkKeyEnv(converter, settings.keyEnv);
  if (typeof endpointEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(endpointEnv)) {
    throw new ConvertError(
      "credential_missing",
      `${converter} needs an endpointEnv variable name`,
      { converter },
    );
  }
  if (checkRetention(converter, settings.retention) !== "provider-terms") {
    throw new ConvertError("invalid_input", `${converter} requires retention: "provider-terms"`, {
      converter,
      option: "retention",
    });
  }
  if (operationId !== undefined && !validId(operationId)) {
    throw new ConvertError("invalid_input", `${converter} requires a valid operationId`, {
      converter,
      option: "operationId",
    });
  }
  return {
    converter,
    options: { keyEnv, endpointEnv, operationId, retention: "provider-terms" as const },
    onOperationId,
    fetch,
  };
}

function resourceOrigin(converter: string, endpointEnv: string): string {
  const value = process.env[endpointEnv];
  if (!value) {
    throw new ConvertError(
      "credential_missing",
      `${converter} needs its endpoint environment variable set`,
      { converter, option: "endpointEnv" },
    );
  }
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new ConvertError("invalid_input", `${converter} needs an HTTPS resource origin`, {
      converter,
      option: "endpointEnv",
    });
  }
  return url.origin;
}

/** Azure's error: a general message, with the exact one in the innermost `innererror`. */
export interface AzureError {
  message?: unknown;
  innererror?: AzureError;
}

function reasonIn(error: AzureError | undefined, key: string): string | undefined {
  let said: string | undefined;
  for (let e = error; e && typeof e === "object"; e = e.innererror) {
    if (typeof e.message === "string" && e.message.trim() !== "") said = e.message.trim();
  }
  return said && redact(said, key).slice(0, 500);
}

type Header = string | null | undefined;
interface Operation<T> {
  submit(): Promise<{ location: Header; retryAfter?: Header }>;
  poll(
    id: string,
  ): Promise<{ status: string; result?: T; error?: AzureError; retryAfter?: Header }>;
  finish(result: T, id: string): ConverterResult | Promise<ConverterResult>;
}

function retryMs(header: Header) {
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  return 2000;
}

export async function runAzure<T>(
  settings: ReturnType<typeof azureSettings>,
  input: ConverterInput,
  create: (context: {
    endpoint: string;
    key: string;
    fetch: typeof fetch;
    signal: AbortSignal;
  }) => Operation<T>,
): Promise<ConverterResult> {
  const {
    converter,
    options: { keyEnv, endpointEnv, operationId },
  } = settings;
  const endpoint = resourceOrigin(converter, endpointEnv);
  const key = readKey(converter, keyEnv);
  const { timeoutMs } = input.limits;
  const signal = deadlineOf(input);
  const send = hostedFetch(input, settings.fetch, signal);
  const failed = (error?: AzureError) => {
    const reason = reasonIn(error, key);
    return new ConvertError(
      "convert_failed",
      `${converter} analysis failed${reason ? `: ${reason}` : ""}`,
      { converter },
    );
  };
  try {
    const operation = create({
      endpoint,
      key,
      signal,
      fetch: (url, init) => send(url, { ...init, redirect: "error" }),
    });
    let id = operationId;
    let wait = 0;
    if (!id) {
      const { location, retryAfter } = await operation.submit();
      // Keep only the identifier. The polling host always comes from endpointEnv.
      id = location ? URL.parse(location, endpoint)?.pathname.split("/").at(-1) : undefined;
      if (!validId(id)) throw failed();
      settings.onOperationId?.(id);
      wait = retryMs(retryAfter);
    }
    for (;;) {
      await delay(Math.min(wait, timeoutMs), undefined, { signal });
      signal.throwIfAborted();
      const reply = await operation.poll(id);
      if (reply.status === "succeeded" && reply.result != null)
        return await operation.finish(reply.result, id);
      if (reply.status !== "running" && reply.status !== "notStarted") throw failed(reply.error);
      wait = retryMs(reply.retryAfter);
    }
  } catch (error) {
    if (signal.aborted) throw refuse("timeoutMs", `Conversion took longer than ${timeoutMs} ms`);
    if (error instanceof ConvertError) throw hostedFailure(converter, key, keyEnv, error);
    const {
      status,
      statusCode,
      error: said,
    } = (error ?? {}) as { status?: number; statusCode?: number; error?: AzureError };
    throw hostedFailure(
      converter,
      key,
      keyEnv,
      Object.assign(new Error(reasonIn(said, key) ?? "Azure request failed"), {
        status,
        statusCode,
      }),
    );
  }
}
