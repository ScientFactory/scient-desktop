import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { useGT, useLocale } from "gt-react";

export function useVoiceLanguageLabels() {
  const gt = useGT();
  const locale = useLocale();
  const labelForLanguage = (code: string) =>
    code === "tl" ? gt`Tagalog` : speechLanguageLabel(code, locale);
  const recommendationFor = (code: string) =>
    gt`Recommended for ${{ language: labelForLanguage(code) }}`;
  return { locale, labelForLanguage, recommendationFor };
}
