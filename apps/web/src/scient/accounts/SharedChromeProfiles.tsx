import {
  defaultBrowserProfileRecord,
  type BrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";
import type { DesktopChromeProfile } from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { AccessChip, ControlsMenu, ScopeSubmenu } from "./AccountControls";
import { ProfilePicture } from "./ProfilePicture";

/** Settings can address permissions only by the shared profile's stable id. A
 * connection id expires on restart, and several profiles can have the same name. */
export function SharedChromeProfiles({
  environmentId,
  disabled,
  records,
  profiles,
}: {
  environmentId: EnvironmentId;
  disabled: boolean;
  records: readonly BrowserProfileRecord[];
  profiles: readonly DesktopChromeProfile[];
}) {
  return profiles.map(({ id, name, profileId }) => {
    if (!name) return null;
    // Older hosts can open Chrome's sharing page but can't identify a persistent permission.
    const record = profileId
      ? (records.find((row) => row.profileId === profileId) ??
        defaultBrowserProfileRecord(profileId))
      : undefined;
    const target = record && { type: "profile" as const, profileId: record.profileId };
    return (
      <SettingsRow
        key={id}
        title={
          <div className="flex min-w-0 items-center gap-3">
            <ProfilePicture name={name} browser="chrome" />
            <span className="grid min-w-0 text-start">
              <span className="break-words text-sm text-foreground">{name}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {record ? (
                  <T>Shared from Chrome</T>
                ) : (
                  <T>Update Scient Agent to manage access here.</T>
                )}
              </span>
            </span>
          </div>
        }
        control={
          record && target ? (
            <div className="flex items-center gap-2">
              <AccessChip
                environmentId={environmentId}
                target={target}
                access={record.access}
                disabled={disabled}
              />
              <ControlsMenu disabled={disabled}>
                <ScopeSubmenu environmentId={environmentId} target={target} scope={record.scope} />
              </ControlsMenu>
            </div>
          ) : null
        }
      />
    );
  });
}
