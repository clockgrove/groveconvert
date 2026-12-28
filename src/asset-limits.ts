import type { Asset, Warning } from "./document.ts";

/** A bounded download can stop before the pipeline has any bytes to check. */
export function assetOverLimit(asset: Asset, message: string, anchor?: string): Warning {
  return { code: "asset_over_limit", message, asset: asset.id, ...(anchor && { anchor }) };
}
