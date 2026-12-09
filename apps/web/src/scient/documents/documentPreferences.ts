import * as Schema from "effect/Schema";

import { getLocalStorageItem, useLocalStorage } from "~/hooks/useLocalStorage";
import { normalizeLatexCompilerChoice, type LatexCompilerChoice } from "../latex/latexCompiler";

import {
  NEW_DOCUMENT_LANGUAGES,
  isDocumentTemplateId,
  type DocumentTemplateId,
  type NewDocumentLanguage,
} from "./documentTemplates";

/**
 * Settings ▸ Documents preferences that live on this device, beside the views
 * the LaTeX and Markdown editors already remember here. `scient.` keys, so none
 * can collide with an inherited `t3code.*` key.
 */
export const NEW_DOCUMENT_TEMPLATE_STORAGE_KEY = "scient.newDocumentTemplate";
export const NEW_DOCUMENT_LANGUAGE_STORAGE_KEY = "scient.newDocumentLanguage";
export const NEW_DOCUMENT_COMPILER_STORAGE_KEY = "scient.newDocumentCompiler";

const DEFAULT_NEW_DOCUMENT_TEMPLATE: DocumentTemplateId = "blank";
export const DEFAULT_NEW_DOCUMENT_LANGUAGE: NewDocumentLanguage = "english";
export const DEFAULT_NEW_DOCUMENT_COMPILER: LatexCompilerChoice = "automatic";

/** Templates that were renamed, so a default chosen before still applies. */
const RENAMED_TEMPLATES: Readonly<Record<string, DocumentTemplateId>> = {
  assignment: "problem-set",
  report: "lab-report",
  proposal: "grant-proposal",
};

export function normalizeNewDocumentTemplate(value: string | null | undefined): DocumentTemplateId {
  const id = (value && RENAMED_TEMPLATES[value]) ?? value;
  return id && isDocumentTemplateId(id) ? id : DEFAULT_NEW_DOCUMENT_TEMPLATE;
}

export function normalizeNewDocumentLanguage(
  value: string | null | undefined,
): NewDocumentLanguage {
  return (
    NEW_DOCUMENT_LANGUAGES.find((language) => language.id === value)?.id ??
    DEFAULT_NEW_DOCUMENT_LANGUAGE
  );
}

/** The template new documents start as on this device, and its setter. */
export function useNewDocumentTemplatePreference() {
  const [stored, setStored] = useLocalStorage(
    NEW_DOCUMENT_TEMPLATE_STORAGE_KEY,
    DEFAULT_NEW_DOCUMENT_TEMPLATE,
    Schema.String,
  );
  return [normalizeNewDocumentTemplate(stored), setStored] as const;
}

function readStored(key: string): string | null {
  try {
    return getLocalStorageItem(key, Schema.String);
  } catch (error) {
    console.error(error);
    return null;
  }
}

/** Where a new LaTeX document starts. The row on the new page still changes it. */
export function readNewDocumentDefaults(): {
  readonly template: DocumentTemplateId;
  readonly language: NewDocumentLanguage;
  readonly compiler: LatexCompilerChoice;
} {
  return {
    template: normalizeNewDocumentTemplate(readStored(NEW_DOCUMENT_TEMPLATE_STORAGE_KEY)),
    language: normalizeNewDocumentLanguage(readStored(NEW_DOCUMENT_LANGUAGE_STORAGE_KEY)),
    compiler: normalizeLatexCompilerChoice(readStored(NEW_DOCUMENT_COMPILER_STORAGE_KEY)),
  };
}
