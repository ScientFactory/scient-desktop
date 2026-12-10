import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const catalogs = vi.hoisted(() => ({
  he: { greeting: "שלום" } as Record<string, string> | undefined,
  fr: undefined as Record<string, string> | undefined,
}));

// A missing catalog stands for a failed load: GT resolves it to an empty catalog. German's load
// rejects outright.
vi.mock("gt-react", () => ({
  getTranslationsSnapshot: async (locale: "he" | "fr" | "de") => {
    if (locale === "de") throw new Error("catalog unavailable");
    return { [locale]: catalogs[locale] ?? {} };
  },
}));
vi.mock("./locales", () => ({
  DEFAULT_LOCALE: "en",
  resolveWebLocaleSelection: (language: string) => ({
    catalogLocale: language === "system" ? "en" : language,
    formattingLocale: undefined,
  }),
}));
vi.mock("./initializeI18n", () => ({ initializeI18n: () => {} }));
vi.mock("./messages", () => ({ setActiveLocale: () => {} }));

describe("interface direction in the i18n runtime", () => {
  let documentElement: { dir: string };

  beforeEach(() => {
    vi.resetModules();
    documentElement = { dir: "" };
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    vi.stubGlobal("document", { documentElement });
    vi.stubGlobal("localStorage", { getItem: () => null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sets the document direction with the language, both ways", async () => {
    const { setI18nLanguage, startI18n } = await import("./runtime");
    startI18n();

    await setI18nLanguage("en");
    expect(documentElement.dir).toBe("ltr");

    await setI18nLanguage("he");
    expect(documentElement.dir).toBe("rtl");

    await setI18nLanguage("en");
    expect(documentElement.dir).toBe("ltr");
  });

  it("keeps the current language and direction when a catalog fails to load", async () => {
    const { getI18nSnapshot, setI18nLanguage, startI18n } = await import("./runtime");
    startI18n();
    await setI18nLanguage("he");

    await setI18nLanguage("fr");

    expect(getI18nSnapshot().locale).toBe("he");
    expect(documentElement.dir).toBe("rtl");
  });

  it("keeps the current language and direction when a catalog load rejects", async () => {
    const { getI18nSnapshot, setI18nLanguage, startI18n } = await import("./runtime");
    startI18n();
    await setI18nLanguage("he");

    await setI18nLanguage("de");

    expect(getI18nSnapshot().locale).toBe("he");
    expect(documentElement.dir).toBe("rtl");
  });
});
