import type { Estimate } from "./converter.ts";
import { type ConvertInput, type ConvertOptions, dispatch } from "./convert.ts";

/** Reports pages and bytes without converting, in a worker thread like `convert()`. */
export function estimate(input: ConvertInput, options: ConvertOptions = {}): Promise<Estimate> {
  return dispatch<Estimate>("estimate", input, options);
}
