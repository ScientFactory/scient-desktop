import { describe, expect, it } from "vite-plus/test";

import { visibleSettingsNavGroups } from "./settingsNavigationVisibility";

const GROUPS = [
  {
    heading: "Preferences",
    paths: ["/settings/general", "/settings/transcription", "/settings/accounts"],
  },
  { heading: "Connections", paths: ["/settings/connections", "/settings/secrets"] },
] as const;

describe("settings navigation visibility", () => {
  it.each([
    {
      name: "keeps Secrets reachable where the server has no Accounts",
      options: { isDesktop: true, accountsAvailable: false },
      paths: [
        ["/settings/general", "/settings/transcription"],
        ["/settings/connections", "/settings/secrets"],
      ],
    },
    {
      name: "swaps Secrets for Accounts, and hides Voice in a browser",
      options: { isDesktop: false, accountsAvailable: true },
      paths: [["/settings/general", "/settings/accounts"], ["/settings/connections"]],
    },
  ])("$name", ({ options, paths }) => {
    expect(visibleSettingsNavGroups(GROUPS, options).map((group) => group.paths)).toEqual(paths);
  });
});
