// Reading direction of a language, from the script it is written in: right to left for Hebrew,
// Arabic and the other right-to-left scripts of living languages (CLDR script metadata).
const RTL_SCRIPTS = new Set(["Adlm", "Arab", "Hebr", "Nkoo", "Rohg", "Syrc", "Thaa"]);

export function localeDirection(locale: string): "ltr" | "rtl" {
  try {
    // `maximize` adds the likely script: "he" and the legacy "iw" both give "Hebr".
    const { script } = new Intl.Locale(locale.trim().replaceAll("_", "-")).maximize();
    return script !== undefined && RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
  } catch {
    return "ltr";
  }
}
