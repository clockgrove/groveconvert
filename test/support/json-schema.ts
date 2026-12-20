type Obj = Record<string, unknown>;

const annotations = new Set(["$schema", "title", "description", "$defs"]);
const dateTime =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/;

const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isDateTime(value: string): boolean {
  const m = dateTime.exec(value);
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 60 &&
    Number(m[9] ?? 0) <= 23 &&
    Number(m[10] ?? 0) <= 59
  );
}

function matchesType(type: unknown, value: unknown): boolean {
  switch (type) {
    case "object":
      return isObj(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      throw new Error(`Unsupported type: ${String(type)}`);
  }
}

function resolve(root: Obj, ref: unknown): Obj {
  const name = typeof ref === "string" ? /^#\/\$defs\/([^/]+)$/.exec(ref)?.[1] : undefined;
  const defs = root.$defs;
  const target = name !== undefined && isObj(defs) ? defs[name] : undefined;
  if (!isObj(target)) throw new Error(`Unsupported $ref: ${String(ref)}`);
  return target;
}

function check(root: Obj, schema: unknown, value: unknown, path: string, errors: string[]): void {
  if (schema === true) return;
  if (schema === false) {
    errors.push(`${path || "/"}: not allowed`);
    return;
  }
  if (!isObj(schema)) throw new Error("Schema must be an object or boolean");
  const at = path || "/";
  const fail = (message: string) => errors.push(`${at}: ${message}`);

  for (const [keyword, arg] of Object.entries(schema)) {
    if (annotations.has(keyword)) continue;
    switch (keyword) {
      case "$ref":
        check(root, resolve(root, arg), value, path, errors);
        break;
      case "type":
        if (!matchesType(arg, value)) fail(`expected ${String(arg)}`);
        break;
      case "required":
        if (isObj(value) && Array.isArray(arg)) {
          for (const key of arg) if (!(key in value)) fail(`missing property ${String(key)}`);
        }
        break;
      case "properties":
        if (isObj(value) && isObj(arg)) {
          for (const [key, sub] of Object.entries(arg)) {
            if (key in value) check(root, sub, value[key], `${path}/${key}`, errors);
          }
        }
        break;
      case "additionalProperties":
        if (isObj(value)) {
          const known = isObj(schema.properties) ? schema.properties : {};
          for (const key of Object.keys(value)) {
            if (key in known) continue;
            if (arg === false) errors.push(`${path}/${key}: additional property not allowed`);
            else check(root, arg, value[key], `${path}/${key}`, errors);
          }
        }
        break;
      case "prefixItems":
        if (Array.isArray(value) && Array.isArray(arg)) {
          arg.forEach((sub, i) => {
            if (i < value.length) check(root, sub, value[i], `${path}/${i}`, errors);
          });
        }
        break;
      case "items":
        if (Array.isArray(value)) {
          const start = Array.isArray(schema.prefixItems) ? schema.prefixItems.length : 0;
          value.slice(start).forEach((item, i) => {
            check(root, arg, item, `${path}/${start + i}`, errors);
          });
        }
        break;
      case "minItems":
        if (Array.isArray(value) && typeof arg === "number" && value.length < arg) {
          fail(`expected at least ${arg} items`);
        }
        break;
      case "minimum":
        if (typeof value === "number" && typeof arg === "number" && value < arg) {
          fail(`expected at least ${arg}`);
        }
        break;
      case "minLength":
        if (typeof value === "string" && typeof arg === "number" && [...value].length < arg) {
          fail(`expected at least ${arg} characters`);
        }
        break;
      case "pattern":
        if (
          typeof value === "string" &&
          typeof arg === "string" &&
          !new RegExp(arg, "u").test(value)
        ) {
          fail(`does not match ${arg}`);
        }
        break;
      case "format":
        if (arg !== "date-time") throw new Error(`Unsupported format: ${String(arg)}`);
        if (typeof value === "string" && !isDateTime(value)) fail("expected an RFC 3339 date-time");
        break;
      case "oneOf": {
        if (!Array.isArray(arg)) throw new Error("oneOf must be an array");
        const matching = arg.filter((sub) => {
          const sink: string[] = [];
          check(root, sub, value, path, sink);
          return sink.length === 0;
        }).length;
        if (matching !== 1) fail(`expected exactly one match, got ${matching}`);
        break;
      }
      default:
        throw new Error(`Unsupported keyword: ${keyword}`);
    }
  }
}

/** Validates `value` against `schema`; returns error messages, empty when valid. */
export function validate(schema: object, value: unknown): string[] {
  const errors: string[] = [];
  check(schema as Obj, schema, value, "", errors);
  return errors;
}
