import {
  azureContentUnderstandingConverter,
  azureDocumentIntelligenceConverter,
  type Converter,
  contextDevConverter,
  googleDocumentAiConverter,
  jinaReaderConverter,
  mistralOcrConverter,
  reductoConverter,
  textractConverter,
  type VisionRoute,
  visionConverter,
} from "../src/index.ts";

type Env = NodeJS.ProcessEnv;

const need = (env: Env, name: string): string => {
  const value = env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};

const retention = "provider-terms";

/** Builds each hosted converter from its settings in the environment. Keys are read by name only. */
export const hosted: Record<string, (env: Env) => Converter> = {
  "azure-content-understanding": () =>
    azureContentUnderstandingConverter({
      endpointEnv: "AZURE_CONTENT_UNDERSTANDING_ENDPOINT",
      keyEnv: "AZURE_CONTENT_UNDERSTANDING_KEY",
      retention,
    }),
  "azure-document-intelligence": () =>
    azureDocumentIntelligenceConverter({
      endpointEnv: "AZURE_DOCUMENT_INTELLIGENCE_ENDPOINT",
      keyEnv: "AZURE_DOCUMENT_INTELLIGENCE_KEY",
      retention,
    }),
  "context-dev": () => contextDevConverter({ keyEnv: "CONTEXT_DEV_API_KEY" }),
  "google-document-ai": (env) =>
    googleDocumentAiConverter({
      processor: need(env, "DOCUMENT_AI_PROCESSOR"),
      keyEnv: "DOCUMENT_AI_TOKEN",
      retention,
    }),
  "jina-reader": () => jinaReaderConverter({ keyEnv: "JINA_API_KEY" }),
  "mistral-ocr": () => mistralOcrConverter({ keyEnv: "MISTRAL_API_KEY", retention }),
  reducto: () => reductoConverter({ keyEnv: "REDUCTO_API_KEY", retention }),
  textract: (env) =>
    textractConverter({
      region: need(env, "AWS_REGION"),
      accessKeyIdEnv: "AWS_ACCESS_KEY_ID",
      secretAccessKeyEnv: "AWS_SECRET_ACCESS_KEY",
      ...(env.AWS_SESSION_TOKEN ? { sessionTokenEnv: "AWS_SESSION_TOKEN" } : {}),
      retention,
    }),
  vision: (env) => {
    const route = (env.VISION_ROUTE ?? "openrouter") as VisionRoute;
    return visionConverter({
      route,
      model: need(env, "VISION_MODEL"),
      keyEnv:
        route === "openrouter"
          ? "OPENROUTER_API_KEY"
          : route === "cloudflare-ai-gateway"
            ? "CLOUDFLARE_API_TOKEN"
            : "AI_GATEWAY_API_KEY",
      ...(route === "cloudflare-ai-gateway"
        ? { accountId: need(env, "CLOUDFLARE_ACCOUNT_ID") }
        : {}),
    });
  },
};
