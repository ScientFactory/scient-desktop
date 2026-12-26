import { T, useGT } from "gt-react";
import { useState } from "react";

import { isMacPlatform } from "~/lib/utils";
import { hasDesktopNotifications, hasNotificationSound } from "~/threadNotifications";
import { useNotificationMode } from "./useNotificationMode";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** Settings → General: closing the last window keeps Scient running. Per machine. */
export function BackgroundRunningSetting() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { mode, setMode, requesting, permissionMessage } = useNotificationMode();
  const bridge = window.desktopBridge;
  // The main process applies this computer's default; the renderer never assumes one.
  const [enabled, setEnabled] = useState(() => bridge?.getKeepRunningInBackground?.() === true);
  const [pending, setPending] = useState(false);
  const setKeepRunningInBackground = bridge?.setKeepRunningInBackground;
  if (!setKeepRunningInBackground) return null;

  // A save that fails simply does not take effect (AMENDMENTS 57).
  const change = (next: boolean) => {
    setEnabled(next);
    setPending(true);
    void setKeepRunningInBackground(next)
      .catch(() => setEnabled(bridge?.getKeepRunningInBackground?.() ?? !next))
      .finally(() => setPending(false));
  };

  return (
    <SettingsRow
      {...searchableSetting("keep-running-in-background")}
      devicePreference
      description={
        isMacPlatform(navigator.platform)
          ? gt`Changes take effect the next time Scient starts.`
          : navigator.platform.toLowerCase().includes("linux")
            ? gt`After you restart Scient, closing the last window keeps agents and remote connections running. Use the tray icon to open or quit Scient. Without a system tray, closing the last window quits Scient.`
            : gt`After you restart Scient, closing the last window keeps agents and remote connections running. Use the tray icon to open or quit Scient.`
      }
      status={permissionMessage}
      control={
        <>
          {!isMacPlatform(navigator.platform) && enabled && !hasDesktopNotifications(mode) ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={requesting}
              onClick={() =>
                void setMode(
                  hasNotificationSound(mode) ? "notifications-and-sound" : "notifications",
                )
              }
            >
              <T>Turn on notifications</T>
            </Button>
          ) : null}
          <Switch
            checked={enabled}
            disabled={pending}
            onCheckedChange={(checked) => change(Boolean(checked))}
            aria-label={gt`Keep Scient running in the background`}
          />
        </>
      }
    />
  );
}
