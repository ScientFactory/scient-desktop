import * as Schema from "effect/Schema";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { removeLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

import {
  NEW_DOCUMENT_COMPILER_STORAGE_KEY,
  NEW_DOCUMENT_LANGUAGE_STORAGE_KEY,
  NEW_DOCUMENT_TEMPLATE_STORAGE_KEY,
  normalizeNewDocumentLanguage,
  normalizeNewDocumentTemplate,
  readNewDocumentDefaults,
} from "./documentPreferences";

afterEach(() => {
  removeLocalStorageItem(NEW_DOCUMENT_TEMPLATE_STORAGE_KEY);
  removeLocalStorageItem(NEW_DOCUMENT_LANGUAGE_STORAGE_KEY);
  removeLocalStorageItem(NEW_DOCUMENT_COMPILER_STORAGE_KEY);
});

describe("new document defaults", () => {
  it("fall back to Blank and English for anything Scient no longer offers", () => {
    setLocalStorageItem(NEW_DOCUMENT_TEMPLATE_STORAGE_KEY, "poster", Schema.String);
    setLocalStorageItem(NEW_DOCUMENT_LANGUAGE_STORAGE_KEY, "klingon", Schema.String);
    setLocalStorageItem(NEW_DOCUMENT_COMPILER_STORAGE_KEY, "custom-command", Schema.String);
    expect(readNewDocumentDefaults()).toEqual({
      template: "blank",
      language: "english",
      compiler: "automatic",
    });
    expect(normalizeNewDocumentTemplate(null)).toBe("blank");
    expect(normalizeNewDocumentLanguage(undefined)).toBe("english");
  });

  it("keep a default whose template was renamed", () => {
    expect(normalizeNewDocumentTemplate("assignment")).toBe("problem-set");
    expect(normalizeNewDocumentTemplate("report")).toBe("lab-report");
    expect(normalizeNewDocumentTemplate("proposal")).toBe("grant-proposal");
  });
});
