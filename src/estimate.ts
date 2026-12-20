import type { Estimate } from "./converter.ts";
import { type ConvertInput, type ConvertOptions, readInput, withTimeout } from "./convert.ts";
import { defaultRegistry } from "./converters/index.ts";
import { detectMediaType } from "./detect.ts";
import { resolveLimits } from "./limits.ts";

/** Reports pages and bytes without converting. */
export async function estimate(
  input: ConvertInput,
  options: ConvertOptions = {},
): Promise<Estimate> {
  const limits = resolveLimits(options.limits);
  const bytes = await readInput(input, limits);
  const registry = defaultRegistry();
  for (const c of options.converters ?? []) registry.register(c);
  return withTimeout(
    (async () => {
      const hints = options.hints ?? {};
      const mediaType = await detectMediaType(bytes, options.name, hints);
      const converter = await registry.select(mediaType, options.converter);
      return converter.estimate({
        bytes,
        name: options.name,
        mediaType,
        hints,
        limits,
        depth: 0,
      });
    })(),
    limits,
  );
}
