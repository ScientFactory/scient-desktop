import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// GT's locale store: a switch lands once its catalog loads, and German's load rejects.
const gt = vi.hoisted(() => ({
  locale: "en",
  listeners: new Set<(locale: string) => void>(),
}));

vi.mock("gt-react", () => ({
  getLocale: () => gt.locale,
  onLocaleChange: (listener: (locale: string) => void) => {
    gt.listeners.add(listener);
    return () => gt.listeners.delete(listener);
  },
  setLocale: async (locale: string) => {
    if (locale === "de") throw new Error("catalog unavailable");
    if (gt.locale === locale) return;
    gt.locale = locale;
    for (const listener of gt.listeners) listener(locale);
  },
}));
vi.mock("./locales", () => ({
  DEFAULT_LOCALE: "en",
  resolveWebLocaleSelection: (language: string) => {
    const catalogLocale = language === "system" ? "en" : language;
    return { catalogLocale, formattingLocale: `${catalogLocale}-XX` };
  },
}));

describe("interface direction in the i18n runtime", () => {
  let documentElement: { dir: string };

  beforeEach(() => {
    vi.resetModules();
    gt.locale = "en";
    gt.listeners.clear();
    documentElement = { dir: "" };
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    vi.stubGlobal("document", { documentElement });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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

  it("retains Hebrew, its formatting and RTL when another catalog fails to load", async () => {
    const { getFormattingLocale, setI18nLanguage, startI18n } = await import("./runtime");
    startI18n();
    await setI18nLanguage("he");
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await setI18nLanguage("de");

    expect(gt.locale).toBe("he");
    expect(getFormattingLocale()).toBe("he-XX");
    expect(documentElement.dir).toBe("rtl");
  });
});
