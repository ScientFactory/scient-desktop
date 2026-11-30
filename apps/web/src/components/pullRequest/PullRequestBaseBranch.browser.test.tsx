import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { I18nProvider } from "~/i18n/I18nProvider";
import { initializeI18n } from "~/i18n/initializeI18n";
import { setI18nLanguage, startI18n } from "~/i18n/runtime";
import { PullRequestBaseBranch } from "./PullRequestBaseBranch";

it("groups the commits-behind count in the app language, not the browser's", async () => {
  // The app shell normally subscribes to settings and calls this when the language changes.
  const setLanguage = (language: string) => act(() => setI18nLanguage(language));
  // Pick an app language whose grouping differs from the browser's, so the browser locale cannot pass.
  const [language, expected] =
    new Intl.NumberFormat().format(1234) === "1.234" ? ["en", "1,234"] : ["de", "1.234"];
  try {
    startI18n();
    await setLanguage(language);
    await using screen = await render(
      <I18nProvider>
        <PullRequestBaseBranch
          baseBranch="main"
          freshness={{ behindBy: 1234, methods: [] }}
          stacked={false}
          pending={false}
          onUpdate={() => {}}
        />
      </I18nProvider>,
    );
    await vi.waitFor(() =>
      expect(screen.container.querySelector("button")?.getAttribute("aria-label")).toContain(
        expected,
      ),
    );
  } finally {
    await setLanguage("en");
    // Restore the GT fallback locale for tests that render without an I18nProvider.
    initializeI18n(() => {});
  }
});
