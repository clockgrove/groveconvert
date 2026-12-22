import type { Retention } from "./document.ts";
import { ConvertError } from "./errors.ts";
import { checkRetention } from "./hosted.ts";

/** A gateway that offers the models of many makers through one chat-completions API. */
export type VisionRoute = "vercel-ai-gateway" | "openrouter" | "cloudflare-ai-gateway";

const baseUrls: Record<VisionRoute, (accountId: string | undefined) => string> = {
  "vercel-ai-gateway": () => "https://ai-gateway.vercel.sh/v1",
  openrouter: () => "https://openrouter.ai/api/v1",
  "cloudflare-ai-gateway": (accountId) =>
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/v1`,
};

export interface GatewayOptions {
  route: VisionRoute;
  model: string;
  accountId?: string;
  retention?: Retention;
}

/** One model on one gateway, with the terms its requests ask for. */
export interface Gateway {
  readonly route: VisionRoute;
  readonly model: string;
  readonly retention: Retention;
  readonly baseUrl: string;
  /** What a request's body needs on top of the chat completion. */
  readonly body: Record<string, unknown>;
  /** Cloudflare is told not to log, and for zero retention not to cache. */
  readonly headers: Record<string, string>;
  /** The error for a failed reply that says no host of the model keeps nothing. */
  noZeroHost(reply: string | undefined): ConvertError | undefined;
}

/** Checks a converter's route, model, account and retention, and says how to reach the model. */
export function gatewayOf(id: string, options: GatewayOptions): Gateway {
  const { route, model, accountId } = options;
  if (!Object.hasOwn(baseUrls, route)) {
    throw new ConvertError(
      "unavailable",
      `${id} route must be "vercel-ai-gateway", "openrouter" or "cloudflare-ai-gateway"`,
      { converter: id },
    );
  }
  if (typeof model !== "string" || model.trim() === "") {
    throw new ConvertError("unavailable", `${id} needs the id of the model to use`, {
      converter: id,
    });
  }
  const cloudflare = route === "cloudflare-ai-gateway";
  if (cloudflare && (typeof accountId !== "string" || !/^[0-9a-f]{32}$/i.test(accountId))) {
    throw new ConvertError(
      "invalid_input",
      `${id} route "cloudflare-ai-gateway" needs accountId, the 32-character Cloudflare account id`,
      { converter: id, option: "accountId" },
    );
  }
  if (!cloudflare && accountId !== undefined) {
    throw new ConvertError(
      "invalid_input",
      `${id} accountId applies only to route "cloudflare-ai-gateway"`,
      { converter: id, option: "accountId" },
    );
  }
  const retention = checkRetention(id, options.retention);
  const zero = retention === "zero";
  // Cloudflare turns zero data retention on for other makers' models in the gateway's settings, not per request.
  if (cloudflare && zero && !model.startsWith("@cf/")) {
    throw new ConvertError(
      "invalid_input",
      `${id} cannot promise zero retention for ${model} through Cloudflare; choose a model Cloudflare hosts itself, whose id starts with @cf/, or pass retention: "provider-terms" to accept the provider's terms`,
      { converter: id, option: "retention" },
    );
  }
  const zeroBody: Record<VisionRoute, Record<string, unknown>> = {
    "vercel-ai-gateway": { providerOptions: { gateway: { zeroDataRetention: true } } },
    openrouter: { provider: { zdr: true } },
    "cloudflare-ai-gateway": {},
  };
  return {
    route,
    model,
    retention,
    baseUrl: baseUrls[route](accountId),
    body: zero ? zeroBody[route] : {},
    headers: cloudflare
      ? { "cf-aig-collect-log": "false", ...(zero ? { "cf-aig-skip-cache": "true" } : {}) }
      : {},
    noZeroHost(reply) {
      if (!zero || reply === undefined || cloudflare) return undefined;
      const none =
        route === "vercel-ai-gateway"
          ? reply.includes("no_zdr_providers_available")
          : /data policy/i.test(reply);
      if (!none) return undefined;
      return new ConvertError(
        "unavailable",
        `${id}: ${route} has no zero-data-retention host for ${model}; choose a model that has one, or pass retention: "provider-terms" to accept the provider's retention terms`,
        { converter: id, reason: "no_zdr_host", route, model },
      );
    },
  };
}

/** What a reply says it cost in US dollars, when the gateway reports it. */
export function costOf(reply: unknown): number | undefined {
  const cost = (reply as { usage?: { cost?: unknown } } | undefined)?.usage?.cost;
  return typeof cost === "number" && Number.isFinite(cost) ? cost : undefined;
}

/** The sum, only when every reply gave its cost, so that it is never a part of one. */
export function sumOfCosts(costs: readonly (number | undefined)[]): number | undefined {
  const known = costs.filter((c): c is number => c !== undefined);
  if (known.length === 0 || known.length !== costs.length) return undefined;
  return Math.round(known.reduce((a, b) => a + b, 0) * 1e9) / 1e9;
}

/** The text inside a code fence, which some models put around an answer. */
export function stripFence(text: string): string {
  const m = /^\s*```(?:markdown|md|json)?[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i.exec(text);
  return (m ? (m[1] ?? "") : text).trim();
}
