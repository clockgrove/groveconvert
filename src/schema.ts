const id = { type: "string", minLength: 1 } as const;
const text = { type: "string", minLength: 1 } as const;

export const canonicalDocumentSchema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Canonical document",
  description:
    "Markdown plus metadata, anchors, segments, assets, warnings and producer for a converted document.",
  type: "object",
  additionalProperties: false,
  required: ["markdown", "metadata", "anchors", "segments", "assets", "warnings", "producer"],
  properties: {
    markdown: { type: "string" },
    metadata: { $ref: "#/$defs/metadata" },
    anchors: { type: "array", items: { $ref: "#/$defs/anchor" } },
    segments: { type: "array", items: { $ref: "#/$defs/segment" } },
    assets: { type: "array", items: { $ref: "#/$defs/asset" } },
    warnings: { type: "array", items: { $ref: "#/$defs/warning" } },
    producer: { $ref: "#/$defs/producer" },
    source: { $ref: "#/$defs/source" },
    children: { type: "array", items: { $ref: "#" } },
  },
  $defs: {
    metadata: {
      type: "object",
      additionalProperties: false,
      required: ["mediaType"],
      properties: {
        mediaType: text,
        title: { type: "string" },
        authors: { type: "array", items: { type: "string" } },
        language: { type: "string" },
        created: { type: "string", format: "date-time" },
        modified: { type: "string", format: "date-time" },
        pageCount: { type: "integer", minimum: 1 },
        properties: {
          type: "object",
          additionalProperties: {
            anyOf: [
              { type: "string" },
              { type: "number" },
              { type: "boolean" },
              { type: "array", items: { type: "string" } },
            ],
          },
        },
      },
    },
    boundingBox: {
      type: "array",
      prefixItems: [{ type: "number" }, { type: "number" }, { type: "number" }, { type: "number" }],
      minItems: 4,
      items: false,
    },
    pageAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "page"],
      properties: {
        id,
        page: { type: "integer", minimum: 1 },
        bbox: { $ref: "#/$defs/boundingBox" },
      },
    },
    sectionAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "section"],
      properties: { id, section: text },
    },
    timeAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "startS", "endS"],
      properties: {
        id,
        startS: { type: "number", minimum: 0 },
        endS: { type: "number", minimum: 0 },
      },
    },
    sheetAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "sheet", "range"],
      properties: { id, sheet: text, range: text },
    },
    slideAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "slide"],
      properties: { id, slide: { type: "integer", minimum: 1 } },
    },
    fragmentAnchor: {
      type: "object",
      additionalProperties: false,
      required: ["id", "fragment"],
      properties: { id, fragment: text },
    },
    anchor: {
      oneOf: [
        { $ref: "#/$defs/pageAnchor" },
        { $ref: "#/$defs/sectionAnchor" },
        { $ref: "#/$defs/timeAnchor" },
        { $ref: "#/$defs/sheetAnchor" },
        { $ref: "#/$defs/slideAnchor" },
        { $ref: "#/$defs/fragmentAnchor" },
      ],
    },
    segment: {
      type: "object",
      additionalProperties: false,
      required: ["start", "end", "anchors"],
      properties: {
        start: { type: "integer", minimum: 0 },
        end: { type: "integer", minimum: 0 },
        anchors: { type: "array", items: id },
      },
    },
    asset: {
      type: "object",
      additionalProperties: false,
      required: ["id", "name", "mediaType"],
      properties: {
        id,
        name: text,
        mediaType: text,
        byteLength: { type: "integer", minimum: 0 },
        sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        anchor: id,
      },
    },
    warning: {
      type: "object",
      additionalProperties: false,
      required: ["code", "message"],
      properties: { code: text, message: { type: "string" }, anchor: id },
    },
    source: {
      type: "object",
      additionalProperties: false,
      required: ["sha256", "byteLength"],
      properties: {
        sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        byteLength: { type: "integer", minimum: 0 },
      },
    },
    producer: {
      type: "object",
      additionalProperties: false,
      required: ["name", "version", "converter", "leavesMachine"],
      properties: {
        name: text,
        version: text,
        converter: text,
        leavesMachine: { type: "boolean" },
        retention: { enum: ["zero", "provider-terms"] },
      },
    },
  },
} as const;

export type CanonicalDocumentSchema = typeof canonicalDocumentSchema;
