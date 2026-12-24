// SCIENT-FORK:START — the voice catalog distinguishes Tagalog and Filipino.
import { VOICE_LANGUAGE_NAMES, type VoiceTranscriptionLanguage } from "@t3tools/contracts/voice";
// SCIENT-FORK:END
import type { EnvironmentSpeechModel } from "@t3tools/contracts/speech";
import { foldSearchText } from "@t3tools/shared/path";

const languageNames = new Map<string, Intl.DisplayNames>();

export function speechLanguageLabel(code: string, locale: string): string {
  // Hermes builds without Intl.DisplayNames fall back to the code.
  if (typeof Intl.DisplayNames !== "function") return code.toUpperCase();
  // SCIENT-FORK:START — Chromium calls both tl and fil Filipino.
  const fallback = Object.hasOwn(VOICE_LANGUAGE_NAMES, code)
    ? VOICE_LANGUAGE_NAMES[code as VoiceTranscriptionLanguage]
    : code;
  if (code === "tl") return fallback;
  try {
    let names = languageNames.get(locale);
    if (!names) {
      names = new Intl.DisplayNames([locale], { type: "language", fallback: "none" });
      languageNames.set(locale, names);
    }
    return names.of(code) ?? fallback;
  } catch (error) {
    // The picker also uses the model’s code as its locale to search by native name.
    if (error instanceof RangeError) return fallback;
    throw error;
  }
  // SCIENT-FORK:END
}

export function speechModelMatchesSearch(
  model: Pick<EnvironmentSpeechModel, "name" | "description" | "languages">,
  search: string,
  locale: string,
): boolean {
  const query = foldSearchText(search.trim());
  if (!query) return true;
  return foldSearchText(
    [
      model.name,
      model.description,
      ...model.languages.flatMap((code) => [code, speechLanguageLabel(code, locale)]),
    ].join(" "),
  ).includes(query);
}
