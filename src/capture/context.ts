import type { Retention } from "../document.ts";
import { ConvertError } from "../errors.ts";
import {
  checkKeyEnv,
  keyEnvLabel,
  providerTerms,
  quote,
  readKey,
  redact,
  retryAfter,
} from "../hosted.ts";
import {
  type CaptureOptions,
  type CapturedPage,
  checkOptions,
  type PageCapture,
  publicUrl,
} from "./page.ts";

export interface ContextDevCaptureOptions {
  /** Name of the environment variable holding the key. */
  keyEnv: string;
  /** Default `"context-dev"`. */
  id?: string;
  /** Only `"provider-terms"`, the default. */
  retention?: Retention;
  /** fetch used for the request; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** One output of the reply, as https://docs.context.dev and context.dev 3.44.1's WebScrapeResponse give it. */
interface Output<T> {
  success?: boolean | null;
  data?: T | null;
  error_code?: string;
  message?: string;
}

interface Reply {
  url?: string;
  html?: Output<string>;
  bytes?: Output<{ base64: string; contentType?: string }>;
  screenshot?: Output<string>;
  metadata?: { title?: string };
  cache_metadata?: { age_ms?: number };
  key_metadata?: { credits_consumed?: number };
  error_code?: unknown;
  message?: unknown;
}

/** What Context.dev calls a page's own faults, in the words of this package. */
const pageFaults: Record<string, string> = {
  NOT_FOUND: "not_found",
  WEBSITE_BLOCKED: "blocked",
  WEBSITE_NOT_FOUND: "no_such_host",
  WEBSITE_ACCESS_ERROR: "unreachable",
  UNSUPPORTED_CONTENT: "unsupported_content",
};

/** What a call that failed cost, when the service says. */
function cost(body: Reply | undefined): { credits?: number } {
  const credits = body?.key_metadata?.credits_consumed;
  return credits === undefined ? {} : { credits };
}

/** A redirect keeps the `#` part of an address, which a server never sees. */
function withFragment(final: string, asked: string): string {
  const url = new URL(final);
  if (url.hash === "") url.hash = new URL(asked).hash;
  return url.href;
}

/** Reads web pages with Context.dev, which runs their scripts and gets past most blocks on automated readers. */
export function contextDevCapture(options: ContextDevCaptureOptions): PageCapture {
  const id = options.id ?? "context-dev";
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = providerTerms(id, options.retention);
  const send = options.fetch ?? globalThis.fetch;

  const failed = (reason: string, message: string, details: Record<string, unknown> = {}) =>
    new ConvertError("service_failed", `${id}: ${message}`, { service: id, reason, ...details });

  /** The error for a reply that holds no page at all: the service's fault, or the call's. */
  function refused(reply: Response, body: Reply | undefined, key: string): ConvertError {
    const { status } = reply;
    const code = typeof body?.error_code === "string" ? body.error_code : undefined;
    const details = { status, ...(code === undefined ? {} : { serviceCode: code }), ...cost(body) };
    const said = Array.isArray(body?.message)
      ? body.message.map((m: { message?: unknown }) => m?.message).join("; ")
      : body?.message;
    const message = redact(typeof said === "string" ? said.slice(0, 500) : `HTTP ${status}`, key);
    if (status === 401 || status === 403) {
      return failed(
        "credential_rejected",
        `the service refused the key in ${keyEnvLabel(keyEnv)} (HTTP ${status}); check that it is a valid key`,
        details,
      );
    }
    if (status === 400 || status === 422) {
      return new ConvertError("invalid_input", `${id}: ${message}`, { service: id, ...details });
    }
    if (status === 402 || status === 429) {
      const wait = retryAfter(reply.headers.get("retry-after"));
      return failed("over_quota", message, {
        ...details,
        ...(wait === undefined ? {} : { retryAfterS: Math.ceil(wait / 1000) }),
      });
    }
    return failed(status === 408 || status === 504 ? "timeout" : "unavailable", message, details);
  }

  /** The error for a page that did not come. */
  function missing(body: Reply, output: Output<unknown>) {
    const { error_code: code = "", message = "No page came back" } = output;
    const reason = pageFaults[code];
    const details = { ...(code === "" ? {} : { serviceCode: code }), ...cost(body) };
    if (reason === undefined) {
      return failed(/TIMEOUT/.test(code) ? "timeout" : "unavailable", message, details);
    }
    const status = /\bHTTP (\d{3})\b/.exec(message)?.[1];
    return new ConvertError("page_failed", message, {
      service: id,
      reason,
      ...details,
      ...(status === undefined ? {} : { status: Number(status) }),
    });
  }

  async function capture(address: string, given: CaptureOptions = {}): Promise<CapturedPage> {
    const url = publicUrl(address);
    const { picture, viewport, maxAgeS, country, timeoutMs, maxBytes, signal } =
      checkOptions(given);
    const key = readKey(id, keyEnv);
    signal?.throwIfAborted();
    // The service stops first, so that its own words arrive.
    const deadline = AbortSignal.timeout(timeoutMs + 5000);

    let reply: Response;
    let body: Reply | undefined;
    try {
      reply = await send("https://api.context.dev/v1/web/scrape", {
        method: "POST",
        redirect: "error",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          url,
          formats: { html: true, bytes: true, ...(picture ? { screenshot: true } : {}) },
          ...(picture
            ? {
                screenshotParams: {
                  area: picture === "page" ? "fullPage" : "viewport",
                  format: "png",
                },
              }
            : {}),
          sharedParams: { viewport, ...(country ? { country: country.toLowerCase() } : {}) },
          maxAgeMs: Math.round(maxAgeS * 1000),
          timeoutOpts: { milliseconds: timeoutMs, behavior: "fail" },
        }),
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
      const text = await reply.text();
      try {
        body = JSON.parse(text) as Reply;
      } catch {
        // A proxy's page, or nothing.
      }
    } catch (e) {
      signal?.throwIfAborted();
      if (deadline.aborted) throw failed("timeout", `no reply in ${timeoutMs} ms`);
      const said = e instanceof Error ? e.message : String(e);
      throw failed("unavailable", redact(`the request failed: ${said}`, key));
    }
    if (!reply.ok || !body?.html) throw refused(reply, body, key);

    const { html, bytes: file, screenshot: shot } = body;
    const type = (file?.data?.contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    const isFile =
      file?.success === true &&
      type !== "" &&
      !/^(?:text\/html|application\/xhtml\+xml)$/.test(type);
    let bytes: Uint8Array;
    if (isFile) bytes = Buffer.from(file.data?.base64 ?? "", "base64");
    else if (html.success && html.data?.startsWith("<html><pdf>")) throw missing(body, file ?? {});
    else if (html.success && typeof html.data === "string") bytes = Buffer.from(html.data, "utf8");
    else throw missing(body, html);
    if (bytes.byteLength > maxBytes) {
      throw new ConvertError(
        "page_failed",
        `The page has ${bytes.byteLength} bytes; maxBytes is ${maxBytes}`,
        { service: id, reason: "too_large", bytes: bytes.byteLength, ...cost(body) },
      );
    }

    const finalUrl = withFragment(body.url ?? url, url);
    const png = /^data:image\/png;base64,(.+)$/s.exec(shot?.data ?? "")?.[1];
    const image = png === undefined ? undefined : Buffer.from(png, "base64");
    const fits = image !== undefined && image.byteLength <= maxBytes;
    const { title } = body.metadata ?? {};
    const age = body.cache_metadata?.age_ms;
    return {
      url: finalUrl,
      bytes,
      hints: isFile
        ? { mediaType: type, url: finalUrl }
        : { mediaType: "text/html", encoding: "utf-8", url: finalUrl },
      ...(title ? { title } : {}),
      ...(picture && fits ? { picture: image } : {}),
      ...(age === undefined ? {} : { ageS: age / 1000 }),
      ...cost(body),
      warnings:
        picture && !fits
          ? [
              {
                code: "picture_failed",
                message: image
                  ? "The picture is larger than maxBytes"
                  : (shot?.message ?? "No picture came back"),
              },
            ]
          : [],
    };
  }

  return {
    id,
    leavesMachine: true,
    paid: true,
    retention,
    price: quote("context-dev-capture", "*", 1),
    capture,
  };
}
