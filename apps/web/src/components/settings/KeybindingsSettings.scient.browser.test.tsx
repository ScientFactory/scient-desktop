// Scient keybinding settings in the real browser. Upstream's own cases stay in
// KeybindingsSettings.browser.test.tsx.
import "~/index.css";

import { RegistryProvider } from "@effect/atom-react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: ((environments: ReadonlyArray<{ environmentId: string }>) =>
    new Set(environments.map(({ environmentId }) => environmentId))) as never,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: vi.fn(() => vi.fn()) as never,
}));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environment = {
      environmentId: "env",
      label: "Build workstation",
      serverConfig: {
        keybindings: compileResolvedKeybindingsConfig([
          { command: "composer.sendBackground", key: "mod+alt+enter", when: "false" },
        ]),
        keybindingsConfigPath: null,
        availableEditors: [],
      },
    };
    return {
      scope: { kind: "environment" },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      targets: [],
      target: null,
    };
  }) as never,
}));
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";

it("keeps a when clause in its own order in a right-to-left interface", async () => {
  await using _screen = await render(
    <RegistryProvider>
      <KeybindingsSettingsPanel />
    </RegistryProvider>,
  );
  document.documentElement.dir = "rtl";
  using _direction = {
    [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
  };
  const clause = Array.from(document.querySelectorAll("button span")).find(
    (span) => span.textContent === "!terminalFocus",
  );
  // Read right to left, "!terminalFocus" would show as "terminalFocus!".
  expect(clause && getComputedStyle(clause).direction).toBe("ltr");
});
