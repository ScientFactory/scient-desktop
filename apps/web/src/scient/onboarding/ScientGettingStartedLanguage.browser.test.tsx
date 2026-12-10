import "../../index.css";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { ScientGettingStartedShell } from "./ScientGettingStartedView";

function freshClientSettings() {
  const keys = [
    SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey,
    `${SCIENT_DESKTOP_IDENTITY.clientSettingsStorageKey}:resets`,
  ];
  const saved = keys.map((key) => [key, localStorage.getItem(key)] as const);
  for (const key of keys) localStorage.removeItem(key);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  return {
    [Symbol.dispose]() {
      for (const [key, value] of saved) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

it("offers the language on the first onboarding screen, English by default, and saves the choice", async () => {
  using _settings = freshClientSettings();
  await using screen = await render(
    <ScientGettingStartedShell
      canGoBack={false}
      currentStep="agent"
      journey={["agent", "preferences", "start"]}
      onBack={() => undefined}
      onSkip={() => undefined}
    >
      <p>First step</p>
    </ScientGettingStartedShell>,
  );
  const language = screen.getByRole("combobox", { name: "Language" });
  await expect.element(language).toHaveTextContent("English");

  await language.click();
  await page.getByRole("option", { name: "System default" }).click();
  expect(getClientSettings().language).toBe("system");
  await vi.waitFor(async () =>
    expect((await ensureLocalApi().persistence.getClientSettings())?.language).toBe("system"),
  );
  await expect.element(language).toHaveTextContent("System default");

  await language.click();
  await page.getByRole("option", { name: "עברית" }).click();
  expect(getClientSettings().language).toBe("he");
  await vi.waitFor(async () =>
    expect((await ensureLocalApi().persistence.getClientSettings())?.language).toBe("he"),
  );
});
