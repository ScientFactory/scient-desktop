import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";

export function languageLabel(code: string, locale = "en"): string {
  return speechLanguageLabel(code, locale);
}
