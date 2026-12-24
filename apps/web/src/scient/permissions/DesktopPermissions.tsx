import { Link } from "@tanstack/react-router";
import type { SystemSettingsPane } from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { ShieldCheckIcon } from "lucide-react";
import { useState } from "react";
import { usePermissionStatus } from "~/components/permissions/usePermissionStatus";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { desktopPlatform, useOpenPermission } from "./PermissionHelp";

type Platform = NonNullable<ReturnType<typeof desktopPlatform>>;

function PermissionRows({ platform }: { platform: Platform }) {
  const gt = useGT();
  const open = useOpenPermission();
  const mac = platform === "darwin";
  const linux = platform === "linux";
  // Do not inspect Safari cookies or Messages just because someone opened Settings.
  const { status, error } = usePermissionStatus(
    async () => {
      const check = (pane: SystemSettingsPane) =>
        window.desktopBridge?.checkSystemPermission?.(pane) ?? false;
      const [microphone, camera, screen, accessibility] = await Promise.all([
        check("microphone"),
        check("camera"),
        mac && check("screen-recording"),
        mac && check("accessibility"),
      ]);
      return { microphone, camera, screen, accessibility };
    },
    { microphone: false, camera: false, screen: false, accessibility: false },
    mac,
  );
  const row = (pane: SystemSettingsPane, title: string, description: string, allowed = false) => (
    <SettingsRow
      title={title}
      description={description}
      status={
        mac && allowed && !error ? (
          <span role="status" className="text-xs text-success">
            <T>Allowed</T>
          </span>
        ) : null
      }
      control={
        <Button
          size="sm"
          focus="edge"
          variant="outline"
          aria-label={
            mac && !allowed && pane !== "full-disk-access"
              ? gt`Set up ${{ title }}`
              : gt`Open settings for ${{ title }}`
          }
          onClick={() => void open(pane)}
        >
          {linux && pane === "microphone" ? (
            <T>Sound settings</T>
          ) : mac && !allowed && pane !== "full-disk-access" ? (
            <T>Set up</T>
          ) : (
            <T>Open Settings</T>
          )}
        </Button>
      }
    />
  );
  return (
    <>
      {row(
        "microphone",
        gt`Microphone`,
        linux
          ? gt`For dictation and recordings. Select an input and check that it’s unmuted.`
          : gt`For dictation, recordings and calls.`,
        status.microphone,
      )}
      {row(
        "camera",
        gt`Camera`,
        gt`For video on sites you approve in Scient’s browser.`,
        status.camera,
      )}
      {mac ? (
        <>
          {row(
            "screen-recording",
            gt`Screen & System Audio Recording`,
            gt`For SnapShots and windows the agent needs to see.`,
            status.screen,
          )}
          {row(
            "accessibility",
            gt`Accessibility`,
            gt`For including app text in SnapShots and letting the agent click and type.`,
            status.accessibility,
          )}
          {row(
            "full-disk-access",
            gt`Full Disk Access`,
            gt`For importing Safari logins or reading sign-in codes from Messages and Mail. This grants broad file access.`,
          )}
        </>
      ) : (
        <>
          <SettingsRow
            title={gt`Screen capture`}
            description={
              linux
                ? gt`Set up SnapShots for your desktop. On Wayland, choose what to share when prompted.`
                : gt`SnapShots need no extra Windows permission.`
            }
            control={
              <Button
                size="sm"
                focus="edge"
                variant="outline"
                render={<Link to="/settings/snap-shot" />}
              >
                <T>SnapShots</T>
              </Button>
            }
          />
          <SettingsRow
            title={gt`Computer control`}
            description={
              linux
                ? gt`On Wayland, approve the desktop request when it appears. Availability depends on your session.`
                : gt`If an app runs as administrator, handle that step yourself or reopen the app normally.`
            }
            control={
              <Button
                size="sm"
                focus="edge"
                variant="outline"
                render={<Link to="/settings/providers" />}
              >
                <T>Providers</T>
              </Button>
            }
          />
          <SettingsRow
            title={gt`Project files`}
            description={
              linux
                ? gt`Check the folder’s read and write permissions. For a sandboxed app, check which folders it can use.`
                : gt`If Windows blocks a save, choose another folder. Check Protection history in Windows Security or ask your administrator.`
            }
          />
        </>
      )}
      <SettingsRow
        title={gt`Browser sign-ins`}
        description={
          platform === "win32"
            ? gt`Approve imports in Chrome or Edge. If your organization blocks imports, sign in directly in Scient.`
            : mac
              ? gt`Choose which browser profiles to import. Safari needs Full Disk Access.`
              : gt`Choose which browser profiles to import. Your keyring may ask you to unlock it.`
        }
        control={
          <Button
            size="sm"
            focus="edge"
            variant="outline"
            render={<Link to="/settings/accounts" />}
          >
            <T>Accounts</T>
          </Button>
        }
      />
      {error ? (
        <p role="status" className="px-4 py-2 text-xs text-muted-foreground">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function DesktopPermissions() {
  const gt = useGT();
  const platform = desktopPlatform();
  const [expanded, setExpanded] = useState(false);
  if (!platform) return null;
  return (
    <SettingsSection
      variant={expanded ? "grouped" : "plain"}
      id="desktop-permissions"
      title={gt`Permissions`}
      icon={<ShieldCheckIcon className="size-4" aria-hidden="true" />}
      description={
        platform === "win32"
          ? gt`Windows shares microphone and camera settings across desktop apps on this PC.`
          : platform === "linux"
            ? gt`On this computer, your desktop and app package determine which controls are available.`
            : gt`Review access on this Mac. macOS lists Scient after a feature first asks for access.`
      }
      headerAction={
        <Button
          size="sm"
          variant="outline"
          focus="edge"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <T>Hide</T> : <T>Review access</T>}
        </Button>
      }
    >
      {expanded ? <PermissionRows platform={platform} /> : null}
    </SettingsSection>
  );
}
