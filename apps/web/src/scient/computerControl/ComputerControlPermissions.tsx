import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ToolHostPermission } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { useState } from "react";

import { MacAccessibilityIcon, MacScreenRecordingIcon } from "~/components/Icons";
import { PermissionChecklist } from "~/components/permissions/PermissionChecklist";
import { Button } from "~/components/ui/button";
import { useOpenPermission } from "../permissions/PermissionHelp";
import { usePermissionStatus } from "~/components/permissions/usePermissionStatus";
import { SettingsRow } from "~/components/settings/settingsLayout";
import { usePrimaryEnvironmentId } from "~/state/environments";

import {
  COMPUTER_CONTROL_PERMISSIONS as ALL,
  COMPUTER_CONTROL_PERMISSION_COPY as COPY,
  computerControlPermissionDescription,
} from "./ComputerControlPermissions.logic";

const desktopBridge = () => (typeof window === "undefined" ? undefined : window.desktopBridge);

/** This window can check and open the panes only for the Mac it runs on. */
function useComputerControlPermissionsHere(environmentId: EnvironmentId | null): boolean {
  const primary = usePrimaryEnvironmentId();
  const bridge = desktopBridge();
  return (
    bridge?.getClientPlatform?.() === "darwin" &&
    environmentId !== null &&
    environmentId === primary
  );
}

const check = async (): Promise<Record<ToolHostPermission, boolean>> => {
  const bridge = desktopBridge();
  if (!bridge) throw new Error("Permission status unavailable");
  const [screen, accessibility] = await Promise.all([
    bridge.checkSystemPermission("screen-recording"),
    bridge.checkSystemPermission("accessibility"),
  ]);
  return { "screen-recording": screen, accessibility };
};

/**
 * Only an explicit action requests a permission. Checking progress never opens a pane.
 */
function ComputerControlPermissionChecklist({
  status,
}: {
  status: Record<ToolHostPermission, boolean>;
}) {
  const m = useMessages();
  const open = useOpenPermission();
  const [requested, setRequested] = useState<ToolHostPermission | null>(null);
  const [busy, setBusy] = useState(false);
  const request = async (permission: ToolHostPermission) => {
    setBusy(true);
    const opened = await open(permission).finally(() => setBusy(false));
    if (opened) setRequested(permission);
  };
  return (
    <PermissionChecklist
      guided
      busy={busy}
      permissions={ALL.map((permission) => ({
        id: permission,
        icon:
          permission === "screen-recording" ? (
            <MacScreenRecordingIcon className="size-8 shrink-0 drop-shadow-sm" />
          ) : (
            <MacAccessibilityIcon className="size-8 shrink-0 drop-shadow-sm" />
          ),
        title: m(COPY[permission].title),
        description: computerControlPermissionDescription(
          permission,
          {
            granted: status[permission],
            requested: requested === permission,
          },
          m,
        ),
        granted: status[permission],
        onAllow: () => void request(permission),
      }))}
    />
  );
}

function LiveComputerControlPermissions({ refused }: { refused: boolean }) {
  const gt = useGT();
  const [paused, setPaused] = useState(false);
  const { status, error, isReady } = usePermissionStatus(
    check,
    { "screen-recording": false, accessibility: false },
    !paused,
  );
  if (paused)
    return (
      <Button size="sm" variant="outline" focus="edge" onClick={() => setPaused(false)}>
        <T>Resume setup</T>
      </Button>
    );
  const ready = isReady(ALL);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm font-medium">
          {error ??
            (ready
              ? refused
                ? gt`Both permissions are on. Ask the agent to try again.`
                : gt`Computer Control is ready.`
              : ALL.some((permission) => status[permission])
                ? gt`One more permission to go`
                : gt`Set up Computer Control`)}
        </p>
        {!ready ? (
          <Button variant="ghost-muted" focus="edge" size="compact" onClick={() => setPaused(true)}>
            <T>Not now</T>
          </Button>
        ) : null}
      </div>
      {error ? null : <ComputerControlPermissionChecklist status={status} />}
    </div>
  );
}

/**
 * Shown under a computer call macOS refused. On the Mac running the conversation it offers
 * both panes. Elsewhere macOS charges the app that started the agent there, which may be a
 * terminal, so it points to the app the agent named.
 */
export function ComputerControlPermissionNotice({
  permissions,
  environmentId,
}: {
  permissions: ReadonlyArray<ToolHostPermission>;
  environmentId: EnvironmentId | null;
}) {
  const m = useMessages();
  const locale = useLocale();
  const here = useComputerControlPermissionsHere(environmentId);
  if (permissions.length === 0) return null;
  const panes = new Intl.ListFormat(locale, { type: "conjunction" }).format(
    permissions.map((permission) => m(COPY[permission].title)),
  );
  return (
    <div className="mt-1 ms-7 max-w-md text-sm" data-computer-control-permissions>
      {here ? (
        <LiveComputerControlPermissions refused />
      ) : (
        <p className="text-muted-foreground">
          <T>
            macOS refused the agent on the Mac running this conversation. On that Mac, open System
            Settings → Privacy & Security → <Var>{panes}</Var> and turn on the app the agent named
            in its message.
          </T>
        </p>
      )}
    </div>
  );
}

const computerControlOn = (config: unknown) =>
  !(
    typeof config === "object" &&
    config !== null &&
    (config as Record<string, unknown>).computerControl === false
  );

/** The Scient Agent card shows these panes while computer control is on, on the Mac it runs on. */
export function ScientAgentComputerControlPermissionsRow({
  config,
  environmentId,
}: {
  config: unknown;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const here = useComputerControlPermissionsHere(environmentId);
  if (!here || !computerControlOn(config)) return null;
  return (
    <SettingsRow title={gt`macOS permissions`}>
      <LiveComputerControlPermissions refused={false} />
    </SettingsRow>
  );
}
