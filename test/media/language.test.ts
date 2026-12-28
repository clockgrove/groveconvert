import assert from "node:assert/strict";
import { test } from "node:test";
import { languageCode, languageTag } from "../../src/media/language.ts";

test("a language keeps its region, its script and a code of three letters", () => {
  const cases: [string, string | undefined, string | undefined][] = [
    ["yue", "yue", "yue"],
    ["haw", "haw", "haw"],
    ["zh-TW", "zh-TW", "zh"],
    ["pt_BR", "pt-BR", "pt"],
    ["zh-Hant-TW", "zh-Hant-TW", "zh"],
    ["en_us", "en-US", "en"],
    ["eng", "en", "en"],
    ["english", "en", "en"],
    ["Cantonese", "yue", "yue"],
    ["Romanian", "ro", "ro"],
    ["Yiddish", "yi", "yi"],
    ["Tagalog", "tl", "tl"],
    ["tgl", "tl", "tl"],
    ["Filipino", "tl", "tl"],
    ["not a language", undefined, undefined],
    ["", undefined, undefined],
  ];
  for (const [said, tag, code] of cases) {
    assert.equal(languageTag(said), tag, said);
    assert.equal(languageCode(said), code, said);
  }
});
