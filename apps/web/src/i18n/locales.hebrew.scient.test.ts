import { expect, it } from "vite-plus/test";

import { interfaceDirection } from "../scient/bidi/interfaceDirection";
import { resolveWebLocaleSelection } from "./locales";

// Hebrew is chosen by the setting or by a Hebrew system, and lays the interface out right to left.
it.each([
  ["he", ["en-US"], "he"],
  ["system", ["he-IL", "en-US"], "he"],
  ["system", ["he_IL"], "he"],
  ["en", ["he-IL"], "en"],
] as const)("language %s with system %j selects %s", (language, system, catalog) => {
  const { catalogLocale } = resolveWebLocaleSelection(language, system);
  expect(catalogLocale).toBe(catalog);
  expect(interfaceDirection(catalogLocale)).toBe(catalog === "he" ? "rtl" : "ltr");
});
