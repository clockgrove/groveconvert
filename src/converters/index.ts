import { Registry } from "../registry.ts";
import { anydocConverter } from "./anydoc.ts";
import { captionsConverter } from "./captions.ts";
import { csvConverter } from "./csv.ts";
import { htmlConverter } from "./html.ts";
import { markdownConverter } from "./markdown.ts";
import { pdfConverter } from "./pdf.ts";
import { xlsxConverter } from "./xlsx.ts";

// TODO: add emailConverter (src/converters/email.ts) once it exists.
export const builtinConverters = [
  markdownConverter,
  htmlConverter,
  csvConverter,
  xlsxConverter,
  captionsConverter,
  pdfConverter,
  anydocConverter,
];

/** A registry with every built-in converter. */
export function defaultRegistry(): Registry {
  return new Registry(builtinConverters);
}

export {
  anydocConverter,
  captionsConverter,
  csvConverter,
  htmlConverter,
  markdownConverter,
  pdfConverter,
  xlsxConverter,
};
