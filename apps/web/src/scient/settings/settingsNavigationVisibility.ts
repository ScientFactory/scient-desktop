import type { SettingsPath } from "../../components/settings/settingsSearch";

/**
 * Drops the pages this window cannot use. Voice needs the desktop app. Accounts needs a server
 * that has it, and then holds Secrets under Password stores.
 */
export function visibleSettingsNavGroups<
  Group extends { readonly paths: ReadonlyArray<SettingsPath> },
>(
  groups: ReadonlyArray<Group>,
  { isDesktop, accountsAvailable }: { isDesktop: boolean; accountsAvailable: boolean },
) {
  const isVisible = (to: SettingsPath) => {
    if (to === "/settings/transcription") return isDesktop;
    if (to === "/settings/accounts") return accountsAvailable;
    return to !== "/settings/secrets" || !accountsAvailable;
  };
  return groups.map((group) => ({ ...group, paths: group.paths.filter(isVisible) }));
}
