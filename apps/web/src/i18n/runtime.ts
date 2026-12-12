import { SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
import { getTranslationsSnapshot } from "gt-react";

// SCIENT-FORK:START
import { interfaceDirection } from "~/scient/bidi/interfaceDirection";
// SCIENT-FORK:END

import { initializeI18n } from "./initializeI18n";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale } from "./messages";

export interface I18nSnapshot {
  readonly locale: string;
  readonly formattingLocale: string | undefined;
}

const listeners = new Set<() => void>();
let snapshot: I18nSnapshot = { locale: DEFAULT_LOCALE, formattingLocale: undefined };
let requestedLocale: ReturnType<typeof resolveWebLocaleSelection> = {
  catalogLocale: DEFAULT_LOCALE,
  formattingLocale: undefined,
};

function activateLocale(locale: string): void {
  if (requestedLocale.catalogLocale !== locale) return;
  // SCIENT-FORK: the direction is on the document before the first frame in the new language.
  // The runtime's unit tests run without a document.
  if (typeof document !== "undefined") document.documentElement.dir = interfaceDirection(locale);
  const { formattingLocale } = requestedLocale;
  if (snapshot.locale === locale && snapshot.formattingLocale === formattingLocale) return;
  snapshot = { locale, formattingLocale };
  setActiveLocale(locale);
  for (const listener of listeners) listener();
}

// SCIENT-FORK:START — callers supply the language; the runtime does not read app settings.
let requestedLanguage: string = SYSTEM_LANGUAGE;

export function setI18nLanguage(language: string = SYSTEM_LANGUAGE): Promise<void> {
  requestedLanguage = language;
  applyLanguageSetting();
  return whenLocaleReady();
}
// SCIENT-FORK:END

function applyLanguageSetting(): void {
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  requestedLocale = resolveWebLocaleSelection(
    // SCIENT-FORK:START
    requestedLanguage,
    // SCIENT-FORK:END
    navigator.languages,
    window.desktopBridge?.getPreferredSystemLanguages(),
  );
  void whenLocaleReady();
}

// SCIENT-FORK:START — the host applies the language through setI18nLanguage.
export function startI18n(): void {
  initializeI18n();
  // SCIENT-FORK:END
  window.addEventListener("languagechange", applyLanguageSetting);
}

/**
 * Resolves once the requested locale's catalog is in GT's cache; immediate for English. GT's
 * provider then renders that locale without a fallback first, so the splash screen is replaced
 * by the app and the language, dates and call-time formatting switch together. A catalog that
 * fails to load does not activate (SCIENT-FORK): GT warns and the current language stays.
 */
export function whenLocaleReady(): Promise<void> {
  const locale = requestedLocale.catalogLocale;
  // SCIENT-FORK:START — GT resolves a failed load to an empty catalog. The current language and
  // direction then stay, as they do when the load rejects.
  return getTranslationsSnapshot(locale).then(
    (loaded) => {
      if (locale === DEFAULT_LOCALE || Object.keys(loaded[locale] ?? {}).length > 0) {
        activateLocale(locale);
      }
    },
    () => {},
  );
  // SCIENT-FORK:END
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getI18nSnapshot(): I18nSnapshot {
  return snapshot;
}

export function getFormattingLocale(): string | undefined {
  return snapshot.formattingLocale;
}
