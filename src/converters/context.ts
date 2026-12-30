import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Converter } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  hostedFailure,
  providerTerms,
  readKey,
  uploadEstimate,
  uploadExtensions,
  hostedFetch,
} from "../hosted.ts";
import { loadPeer, peerProblem } from "../peers.ts";
import { contextPeer } from "../services/context-dev.ts";

export interface ContextDevOptions extends HostedOptions {
  id?: string;
}

const loadSdk = () => loadPeer(contextPeer, () => import("context.dev"));

export function contextDevConverter(options: ContextDevOptions): Converter {
  const id = options.id ?? "context-dev";
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = providerTerms(id, options.retention);
  return {
    id,
    revision: "2",
    accepts: Object.keys(uploadExtensions),
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { retention, pdfOcr: true },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(contextPeer);
    },
    estimate(input) {
      return uploadEstimate(input, "context-dev");
    },
    async convert(input) {
      const extension = uploadExtensions[input.mediaType];
      if (!extension) {
        throw new ConvertError("unsupported_media", "Unsupported Context.dev file type", {
          converter: id,
          mediaType: input.mediaType,
        });
      }
      const key = readKey(id, keyEnv);
      const sdk = await loadSdk();
      if (!sdk) {
        throw new ConvertError(
          "unavailable",
          peerProblem(contextPeer) ?? "context.dev could not be loaded",
          { converter: id },
        );
      }
      try {
        const client = new sdk.ContextDev({
          apiKey: key,
          baseURL: "https://api.context.dev/v1",
          fetch: hostedFetch(input, options.fetch),
          fetchOptions: { redirect: "error" },
          maxRetries: 0,
          timeout: input.limits.timeoutMs,
          logLevel: "off",
        });
        const file = new File([input.bytes as Uint8Array<ArrayBuffer>], `document.${extension}`);
        const reply = await client.parse.handle(file, { extension, ocr: extension === "pdf" });
        // Context.dev ParseHandleResponse specifies GitHub Flavored Markdown.
        if (
          reply?.success !== true ||
          typeof reply.markdown !== "string" ||
          typeof reply.type !== "string"
        ) {
          throw new Error("Invalid Context.dev parse response");
        }
        return {
          tree: fromMarkdown(reply.markdown, {
            extensions: [gfm()],
            mdastExtensions: [gfmFromMarkdown()],
          }),
          metadata: { properties: { type: reply.type } },
          anchors: [],
          assets: [],
          warnings: [],
        };
      } catch (error) {
        throw hostedFailure(id, key, keyEnv, error);
      }
    },
  };
}
