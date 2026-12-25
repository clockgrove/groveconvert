import { findPackageJSON } from "node:module";
import type { Converter } from "../converter.ts";
import { ConvertError, refuse } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  deadlineOf,
  hostedFailure,
  hostedFetch,
  quote,
  readKey,
} from "../hosted.ts";
import { defaultLimits } from "../limits.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { reductoPeer } from "../services/reducto.ts";
import { mapReducto } from "./reducto-map.ts";

export type ReductoOptions = HostedOptions;

const id = "reducto";
const baseURL = "https://platform.reducto.ai";
// The SDK export map hides package.json from require.resolve.
const manifest = () => findPackageJSON(reductoPeer.name, import.meta.url) ?? "";
const loadSdk = () => loadPeer(reductoPeer, () => import("reductoai"), manifest);

async function download(
  url: string,
  send: typeof fetch,
  signal: AbortSignal,
  limit: number,
  kind: "result" | "crop",
) {
  const target = new URL(url);
  if (
    target.protocol !== "https:" ||
    target.port ||
    target.username ||
    target.password ||
    !(
      target.hostname.endsWith(".reducto.ai") ||
      /(^|\.)s3([.-][a-z0-9-]+)?\.amazonaws\.com$/.test(target.hostname)
    )
  )
    return undefined;
  const response = await send(url, { signal, redirect: "error", credentials: "omit" });
  if (!response.ok || !response.body) return undefined;
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const bytes of response.body) {
    length += bytes.byteLength;
    if (length > limit) {
      if (kind === "crop") return undefined;
      throw refuse("maxInflatedBytes", "Reducto download exceeds maxInflatedBytes");
    }
    chunks.push(bytes);
  }
  return {
    bytes: Buffer.concat(chunks),
    mediaType: response.headers.get("content-type")?.split(";")[0] ?? "",
  };
}

export function reductoConverter(options: ReductoOptions): Converter {
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms") {
    throw new ConvertError("invalid_input", 'Reducto requires retention: "provider-terms"', {
      converter: id,
      option: "retention",
    });
  }
  return {
    id,
    revision: "2",
    accepts: ["application/pdf"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { retention },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(reductoPeer, manifest);
    },
    async estimate(input) {
      const counts = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        ...counts,
        calls: 2,
        price: quote(id, "*", counts.pages),
      };
    },
    async convert(input) {
      const key = readKey(id, keyEnv);
      const sdk = await loadSdk();
      if (!sdk)
        throw new ConvertError(
          "unavailable",
          peerProblem(reductoPeer, manifest) ?? "Could not load Reducto",
          { converter: id },
        );
      const { timeoutMs, maxPages, maxInflatedBytes } = input.limits;
      const signal = deadlineOf(input);
      const send = hostedFetch(input, options.fetch, signal);
      try {
        const client = new sdk.Reducto({
          baseURL,
          // The SDK can log request headers in debug mode. Add the key only at dispatch.
          apiKey: "[redacted]",
          maxRetries: 0,
          timeout: timeoutMs,
          // The SDK types its HTTP transport against node-fetch v2.
          fetch: ((url: string, init?: RequestInit) => {
            if (new URL(url).origin !== baseURL) throw new Error("Unexpected Reducto API origin");
            const headers = new Headers(init?.headers);
            headers.set("authorization", `Bearer ${key}`);
            // Node fetch requires duplex for the SDK's multipart upload stream.
            const request = {
              ...init,
              headers,
              signal,
              redirect: "error",
              duplex: "half",
            } as const;
            return send(url, request);
          }) as unknown as import("reductoai").ClientOptions["fetch"],
        });
        const file = await sdk.toFile(input.bytes, "document.pdf", { type: "application/pdf" });
        const upload = await client.upload({ file }, { signal });
        const response = await client.parse.run(
          {
            input: upload.file_id,
            formatting: { table_output_format: "md" },
            settings: { return_images: ["figure"] },
          },
          { signal },
        );
        if (!("result" in response)) throw new Error("Expected a synchronous Reducto result");
        const { result, usage } = response;
        const pageCount = usage.num_pages;
        if (pageCount > maxPages) throw refuse("maxPages", "Reducto response exceeds maxPages");
        if (!Number.isInteger(pageCount) || pageCount < 1)
          throw new Error("Invalid Reducto page count");
        let full = result;
        if (result.type === "url") {
          const payload = await download(result.url, send, signal, maxInflatedBytes, "result");
          if (!payload) throw new Error("Could not download Reducto result");
          const data = JSON.parse(payload.bytes.toString("utf8"));
          full = Array.isArray(data) ? { type: "full", chunks: data } : data;
        }
        if ((full.type !== undefined && full.type !== "full") || !Array.isArray(full.chunks))
          throw new Error("Invalid Reducto result");
        // Retention limits apply in keepAssetBytes, after the crop has been listed and hashed.
        const cropLimit = Math.max(defaultLimits.maxBytes, input.limits.maxBytes);
        const mapped = await mapReducto(full.chunks, input, async (url) => {
          const image = await download(url, send, signal, cropLimit, "crop");
          return image?.mediaType.startsWith("image/") && image.bytes.length ? image : undefined;
        });
        return { ...mapped, metadata: { pageCount } };
      } catch (error) {
        throw hostedFailure(id, key, keyEnv, error);
      }
    },
  };
}
