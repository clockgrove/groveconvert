import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

/** Compiles a draft 2020-12 `schema` with Ajv in strict mode; the result returns the errors of a value, `[]` when it conforms. */
export function compileValidator(schema: object): (value: unknown) => string[] {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats.default(ajv);
  const check = ajv.compile(schema);
  return (value) => {
    if (check(value)) return [];
    return (check.errors ?? []).map((e) => `${e.instancePath || "/"}: ${e.message ?? e.keyword}`);
  };
}

/** Validates `value` against a draft 2020-12 `schema` with Ajv in strict mode; returns the errors, `[]` when it conforms. */
export function validate(schema: object, value: unknown): string[] {
  return compileValidator(schema)(value);
}
