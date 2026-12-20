import type { Converter } from "./converter.ts";
import { ConvertError } from "./errors.ts";

function hostedHint(ids: string[]): string {
  const [first] = ids;
  if (ids.length === 1) {
    return `Pass { converter: "${first}" } to send it to ${first} (it leaves this machine)`;
  }
  const named = ids.map((id) => `{ converter: "${id}" }`).join(" or ");
  return `Pass ${named} to send it to ${ids.join(" or ")} (they leave this machine)`;
}

/** Holds converters and picks one for a media type: local ones first, hosted ones only when named. */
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
    const local = candidates.filter((c) => !c.leavesMachine);
    const hosted = candidates.filter((c) => c.leavesMachine).map((c) => c.id);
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
          ...(hosted.length === 0 ? {} : { hint: hostedHint(hosted), converters: hosted }),
        },
      );
    }
    if (hosted.length > 0) {
      const hint = hostedHint(hosted);
      throw new ConvertError(
        "hosted_not_named",
        `Only converters that leave this machine handle ${mediaType}; name one to use it. ${hint}`,
        { mediaType, hint, converters: hosted },
      );
    }
    throw new ConvertError("converter_missing", `No converter for ${mediaType}`, { mediaType });
  }
}
