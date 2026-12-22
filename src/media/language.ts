let byName: Map<string, string> | undefined;

function names(): Map<string, string> {
  if (!byName) {
    byName = new Map();
    const display = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
    for (const a of "abcdefghijklmnopqrstuvwxyz") {
      for (const b of "abcdefghijklmnopqrstuvwxyz") {
        const name = display.of(a + b);
        if (name && !byName.has(name.toLowerCase())) byName.set(name.toLowerCase(), a + b);
      }
    }
  }
  return byName;
}

/** The two-letter code where the language has one (`eng` is `en`), else the subtag as it is (`yue`). */
function shortest(language: string): string {
  if (language.length === 2) return language;
  const name = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(language);
  return (name && names().get(name.toLowerCase())) ?? language;
}

/**
 * A language as a BCP 47 tag, keeping its script and region: `pt_BR` is `pt-BR`, `eng` is `en`,
 * `yue` stays `yue`, and a name such as Whisper's `english` is `en`. An unknown name gives undefined.
 */
export function languageTag(said: string | null | undefined): string | undefined {
  const text = said?.trim();
  if (!text) return undefined;
  try {
    if (/^[A-Za-z]{2,3}([-_][A-Za-z0-9]+)*$/.test(text)) {
      const locale = new Intl.Locale(text.replace(/_/g, "-"));
      return [shortest(locale.language.toLowerCase()), locale.script, locale.region]
        .filter(Boolean)
        .join("-");
    }
    return names().get(text.toLowerCase());
  } catch {
    return undefined;
  }
}

/** The language subtag of `languageTag`: `pt-BR` is `pt`, `yue` is `yue`. */
export function languageCode(said: string | null | undefined): string | undefined {
  return languageTag(said)?.split("-")[0];
}
