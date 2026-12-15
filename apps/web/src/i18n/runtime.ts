// SCIENT-FORK:START
import { SYSTEM_LANGUAGE } from "@t3tools/client-runtime/locales";
// SCIENT-FORK:END
// SCIENT-FORK: getLocale names the locale on screen for the interface direction.
import { getLocale, onLocaleChange, setLocale } from "gt-react";

// SCIENT-FORK:START
import { interfaceDirection } from "~/scient/bidi/interfaceDirection";
// SCIENT-FORK:END

import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";

const listeners = new Set<() => void>();
let formattingLocale: string | undefined;
let requested: ReturnType<typeof resolveWebLocaleSelection> | undefined;
let pending = Promise.resolve();
let started = false;

async function activate(selection: ReturnType<typeof resolveWebLocaleSelection>): Promise<void> {
  let next = selection.formattingLocale;
  try {
    await setLocale(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn("Could not load language", selection.catalogLocale, error);
    // A failed switch keeps the working catalog. On startup a stale cookie isn't a loaded catalog.
    if (started) return;
    await setLocale(DEFAULT_LOCALE);
    next = undefined;
  }
  if (requested !== selection) return;
  started = true;
  // SCIENT-FORK: setLocale does not notify when the locale was already on screen.
  applyDirection(getLocale());
  applyFormatting(next);
}

function applyFormatting(next: string | undefined) {
  if (formattingLocale === next) return;
  formattingLocale = next;
  for (const listener of listeners) listener();
}

// SCIENT-FORK:START — the direction is on the document before the first frame in the new
// language, and before the app's first render. The runtime's unit tests run without a document.
function applyDirection(locale: string): void {
  if (typeof document !== "undefined") document.documentElement.dir = interfaceDirection(locale);
}
// SCIENT-FORK:END

// SCIENT-FORK:START — callers supply the language; the runtime does not read app settings, so
// pages without the app shell (the public share page) use it too.
let requestedLanguage: string = SYSTEM_LANGUAGE;

export function setI18nLanguage(language: string = SYSTEM_LANGUAGE): Promise<void> {
  requestedLanguage = language;
  applyLanguageSetting();
  return whenLocaleReady();
}
// SCIENT-FORK:END

function applyLanguageSetting(): void {
  // Not desktopBridge.getSystemLocale(): that is the regional/time locale, not the UI language.
  const selection = resolveWebLocaleSelection(
    // SCIENT-FORK:START
    requestedLanguage,
    // SCIENT-FORK:END
    navigator.languages,
    window.desktopBridge?.getPreferredSystemLanguages(),
  );
  if (
    requested?.catalogLocale === selection.catalogLocale &&
    requested.formattingLocale === selection.formattingLocale
  )
    return;
  requested = selection;
  pending = activate(selection);
}

export function startI18n(): void {
  // GT notifies the provider before setLocale resolves; the same catalog can also change region without notifying.
  onLocaleChange((locale) => {
    // SCIENT-FORK:START
    applyDirection(locale);
    // SCIENT-FORK:END
    if (requested?.catalogLocale === locale) applyFormatting(requested.formattingLocale);
  });
  // SCIENT-FORK:START — the host applies the language through setI18nLanguage.
  window.addEventListener("languagechange", applyLanguageSetting);
  // SCIENT-FORK:END
}

export async function whenLocaleReady(): Promise<void> {
  // Settings hydration can supersede the initial selection while its catalog loads.
  let current;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFormattingLocale(): string | undefined {
  return formattingLocale;
}
