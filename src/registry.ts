import type { Converter } from "./converter.ts";
import { ConvertError } from "./errors.ts";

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
        reasons.length === 0 ? { mediaType } : { mediaType, reasons },
      );
    }
    if (candidates.length > 0) {
      throw new ConvertError(
        "hosted_not_named",
        `Only converters that leave this machine handle ${mediaType}; name one to use it`,
        { mediaType },
      );
    }
    throw new ConvertError("converter_missing", `No converter for ${mediaType}`, { mediaType });
  }
}
