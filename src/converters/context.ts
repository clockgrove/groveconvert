import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { gfm } from "micromark-extension-gfm";
import type { Converter } from "../converter.ts";
import { ConvertError } from "../errors.ts";
import {
  type HostedOptions,
  checkKeyEnv,
  checkRetention,
  countPages,
  hostedFailure,
  quote,
  readKey,
} from "../hosted.ts";
import { contextPeer, loadPeer, peerProblem } from "../peers.ts";

export interface ContextDevOptions extends HostedOptions {
  id?: string;
}

const loadSdk = () => loadPeer(contextPeer, () => import("context.dev"));

export function contextDevConverter(options: ContextDevOptions): Converter {
  const id = options.id ?? "context-dev";
  const keyEnv = checkKeyEnv(id, options.keyEnv);
  const retention = checkRetention(id, options.retention);
  if (retention !== "provider-terms") {
    throw new ConvertError(
      "invalid_input",
      `${id}: Context.dev OCR requires retention: "provider-terms"`,
      { converter: id, option: "retention" },
    );
  }
  return {
    id,
    revision: "1",
    accepts: ["application/pdf"],
    leavesMachine: true,
    paid: true,
    deterministic: false,
    retention,
    options: { retention, ocr: true },
    async available() {
      return (await loadSdk()) !== undefined;
    },
    async unavailableReason() {
      await loadSdk();
      return peerProblem(contextPeer);
    },
    async estimate(input) {
      const { pages, pagesExact } = await countPages(input);
      return {
        mediaType: input.mediaType,
        bytes: input.bytes.byteLength,
        pages,
        pagesExact,
        calls: 1,
        price: quote("context-dev", "*", pages),
      };
    },
    async convert(input) {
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
          fetch: options.fetch ?? globalThis.fetch,
          fetchOptions: { redirect: "error" },
          maxRetries: 0,
          timeout: input.limits.timeoutMs,
          logLevel: "off",
        });
        const file = new File([input.bytes], "document.pdf");
        const reply = await client.parse.handle(file, { extension: "pdf", ocr: true });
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
