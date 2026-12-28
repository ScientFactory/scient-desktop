import type { SystemSettingsPane } from "@t3tools/contracts/ipc";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { usePermissionStatus } from "~/components/permissions/usePermissionStatus";
import { InlineButton } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";

export function desktopPlatform() {
  const bridge = window.desktopBridge;
  const platform = bridge?.getClientPlatform?.();
  return bridge?.openSystemSettings &&
    (platform === "darwin" || platform === "win32" || platform === "linux")
    ? platform
    : null;
}

export function useOpenPermission() {
  const gt = useGT();
  return async (pane: SystemSettingsPane) => {
    const opened = await window.desktopBridge?.openSystemSettings(pane).catch(() => false);
    if (!opened) {
      const platform = desktopPlatform();
      toastManager.add({
        type: "error",
        title: gt`Couldn't open system settings`,
        description:
          platform === "darwin"
            ? gt`Open System Settings → Privacy & Security and look for Scient.`
            : platform === "win32"
              ? gt`In Windows Settings, search for camera or microphone privacy. If the switches are locked, ask your administrator.`
              : pane === "camera"
                ? gt`Check camera access in your desktop or app privacy settings, then try again.`
                : gt`Open Sound settings, choose an input and unmute it. Check app permissions, then try again.`,
      });
    }
    return opened;
  };
}

export function MicrophoneHelp({
  compact = false,
  message,
}: {
  compact?: boolean;
  message: string;
}) {
  const platform = desktopPlatform();
  const open = useOpenPermission();
  const [requested, setRequested] = useState(false);
  const request = async () => {
    // Only a new macOS grant is conclusive. A device-level switch alone is insufficient on Windows.
    const before =
      platform === "darwin"
        ? await window.desktopBridge?.checkSystemPermission?.("microphone").catch(() => undefined)
        : undefined;
    const opened = await open("microphone");
    setRequested(opened === true && before === false);
  };
  const { status, error } = usePermissionStatus(
    async () => ({
      microphone: (await window.desktopBridge?.checkSystemPermission?.("microphone")) ?? false,
    }),
    { microphone: false },
    requested && platform === "darwin",
  );
  if (!platform) return message;
  if (platform === "darwin" && requested && !error && status.microphone)
    return (
      <span role="status" className="text-success">
        <T>Access allowed. Try again.</T>
      </span>
    );
  return (
    <>
      {!compact ? <>{message} </> : null}
      <InlineButton
        type="button"
        title={compact ? message : undefined}
        tone={compact ? "destructive" : "default"}
        onClick={() => void request()}
      >
        {compact ? (
          <T>Microphone settings</T>
        ) : platform === "linux" ? (
          <T>Sound settings</T>
        ) : (
          <T>Open Settings</T>
        )}
      </InlineButton>
    </>
  );
}
