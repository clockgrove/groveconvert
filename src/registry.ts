import type { Converter } from "./converter.ts";
import { ConvertError } from "./errors.ts";

/** Whether a converter runs only when the caller names it: it sends the file away, or costs money. */
const mustBeNamed = (c: Converter): boolean => c.leavesMachine || c.paid;

function namingHint(converters: Converter[]): string {
  const ids = converters.map((c) => c.id);
  const one = ids.length === 1;
  const named = ids.map((id) => `{ converter: "${id}" }`).join(" or ");
  const all = ids.join(" or ");
  if (converters.every((c) => c.leavesMachine)) {
    return `Pass ${named} to send it to ${all} (${one ? "it leaves" : "they leave"} this machine)`;
  }
  return `Pass ${named} to use ${all} (${one ? "it costs" : "they cost"} money or send the file away)`;
}

/** Holds converters and picks one for a media type: free local ones first, the others only when named. */
export class Registry {
  readonly #converters: Converter[] = [];

  constructor(converters: Iterable<Converter> = []) {
    for (const c of converters) this.register(c);
  }

  register(c: Converter): this {
    this.#converters.push(c);
    return this;
  }

  list(): Converter[] {
    return [...this.#converters];
  }

  get(id: string): Converter | undefined {
    return this.#converters.find((c) => c.id === id);
  }

  async select(mediaType: string, named?: string): Promise<Converter> {
    if (named !== undefined) {
      const c = this.get(named);
      if (!c) {
        throw new ConvertError("converter_missing", `No converter named ${named}`, {
          converter: named,
        });
      }
      if (!c.accepts.includes(mediaType)) {
        throw new ConvertError(
          "converter_missing",
          `Converter ${named} does not accept ${mediaType}`,
          {
            converter: named,
            mediaType,
          },
        );
      }
      if (!(await c.available())) {
        const reason = await c.unavailableReason?.();
        throw new ConvertError(
          "unavailable",
          `Converter ${named} is not available${reason === undefined ? "" : `: ${reason}`}`,
          { converter: named, mediaType, ...(reason === undefined ? {} : { reasons: [reason] }) },
        );
      }
      return c;
    }
    const candidates = this.#converters.filter((c) => c.accepts.includes(mediaType));
    const local = candidates.filter((c) => !mustBeNamed(c));
    const toName = candidates.filter(mustBeNamed);
    const converters = toName.map((c) => c.id);
    for (const c of local) if (await c.available()) return c;
    if (local.length > 0) {
      const reasons: string[] = [];
      for (const c of local) {
        const reason = await c.unavailableReason?.();
        if (reason !== undefined) reasons.push(reason);
      }
      const why = reasons.length === 0 ? "" : `: ${reasons.join("; ")}`;
      throw new ConvertError(
        "unavailable",
        `No local converter for ${mediaType} is available${why}`,
        {
          mediaType,
          ...(reasons.length === 0 ? {} : { reasons }),
          ...(toName.length === 0 ? {} : { hint: namingHint(toName), converters }),
        },
      );
    }
    if (toName.length > 0) {
      const hint = namingHint(toName);
      throw new ConvertError(
        "hosted_not_named",
        `Only converters that leave this machine${toName.every((c) => c.leavesMachine) ? "" : " or cost money"} handle ${mediaType}; name one to use it. ${hint}`,
        { mediaType, hint, converters },
      );
    }
    if (/^(?:audio|video)\//.test(mediaType)) {
      const hint =
        "Pass transcriptionConverter from @clockgrove/groveconvert/media, or a hosted converter, in `converters`";
      throw new ConvertError("converter_missing", `No converter for ${mediaType}. ${hint}`, {
        mediaType,
        hint,
      });
    }
    throw new ConvertError("converter_missing", `No converter for ${mediaType}`, { mediaType });
  }
}
