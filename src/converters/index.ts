import { Registry } from "../registry.ts";
import { anydocConverter } from "./anydoc.ts";
import { captionsConverter } from "./captions.ts";
import { csvConverter } from "./csv.ts";
import { emailConverter } from "./email.ts";
import { htmlConverter } from "./html.ts";
import { liteparseConverter, liteparseWasmConverter } from "./liteparse.ts";
import { markdownConverter } from "./markdown.ts";
import { pdfConverter } from "./pdf.ts";
import { xlsxConverter } from "./xlsx.ts";

export const builtinConverters = [
  markdownConverter,
  htmlConverter,
  csvConverter,
  xlsxConverter,
  captionsConverter,
  liteparseConverter,
  liteparseWasmConverter,
  pdfConverter,
  anydocConverter,
  emailConverter,
];

/** A registry with every built-in converter. */
export function defaultRegistry(): Registry {
  return new Registry(builtinConverters);
}

export {
  anydocConverter,
  captionsConverter,
  csvConverter,
  emailConverter,
  htmlConverter,
  liteparseConverter,
  liteparseWasmConverter,
  markdownConverter,
  pdfConverter,
  xlsxConverter,
};
