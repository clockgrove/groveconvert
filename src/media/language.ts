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

export function languageCode(said: string | null | undefined): string | undefined {
  const text = said?.trim();
  if (!text) return undefined;
  try {
    if (/^[A-Za-z]{2,3}([-_][A-Za-z0-9]+)*$/.test(text)) {
      const language = new Intl.Locale(text.replace(/_/g, "-")).language.toLowerCase();
      if (language.length === 2) return language;
      const name = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" }).of(
        language,
      );
      return name ? names().get(name.toLowerCase()) : undefined;
    }
    return names().get(text.toLowerCase());
  } catch {
    return undefined;
  }
}
