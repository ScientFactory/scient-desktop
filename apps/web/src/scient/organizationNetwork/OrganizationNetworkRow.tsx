import {
  DEFAULT_ORGANIZATION_NETWORK_PORT,
  type OrganizationNetworkSettingsPatch,
  type OrganizationNetworkStatus,
} from "@t3tools/contracts/scient/organizationNetwork";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { SettingsRow } from "~/components/settings/settingsLayout";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";

const parsePort = (value: string): number | null => {
  const port = Number(value.trim());
  return /^\d+$/u.test(value.trim()) && port >= 1 && port <= 65_535 ? port : null;
};

/**
 * The switch and port of an environment's organization network listener, with what the listener
 * reports: listening, or why not.
 */
export function OrganizationNetworkRow({
  title,
  settings,
  status,
  canWrite,
  managed,
  onChange,
}: {
  readonly title: ReactNode;
  /** Absent from a sparse settings snapshot while both fields have their defaults. */
  readonly settings: { readonly enabled?: boolean; readonly port?: number } | undefined;
  readonly status: OrganizationNetworkStatus | null;
  readonly canWrite: boolean;
  /** Why an administrator's policy fixes this row. */
  readonly managed: string | undefined;
  readonly onChange: (patch: OrganizationNetworkSettingsPatch) => void;
}) {
  const gt = useGT();
  const enabled = settings?.enabled ?? false;
  const port = settings?.port ?? DEFAULT_ORGANIZATION_NETWORK_PORT;
  const [portDraft, setPortDraft] = useState(String(port));
  const [draftedFor, setDraftedFor] = useState(port);
  if (draftedFor !== port) {
    setDraftedFor(port);
    setPortDraft(String(port));
  }
  const commitPort = () => {
    const next = parsePort(portDraft);
    if (next === null) setPortDraft(String(port));
    else if (next !== port) onChange({ port: next });
  };
  const editable = canWrite && managed === undefined;
  // The server reports the state it reached for the saved settings; until then it is starting.
  const settled = status !== null && status.port === port;
  const statusText = !enabled
    ? null
    : !settled || status.state === "off"
      ? gt`Starting…`
      : status.state === "listening"
        ? gt`Listening on port ${{ port }}. To add a device, create a link under Authorized clients and choose Organization network.`
        : (status.message ?? gt`Not listening.`);
  const failed = enabled && settled && status.state !== "listening" && status.state !== "off";

  return (
    <SettingsRow
      title={title}
      description={gt`Lets the Scient desktop app on your organization's network or VPN reach this machine directly, over an encrypted connection, without Scient Connect.`}
      status={
        statusText === null ? null : (
          <span className={failed ? "block text-destructive" : "block"}>{statusText}</span>
        )
      }
      managed={managed}
      control={
        <div className="flex items-center gap-3">
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={65_535}
            className="w-24"
            value={portDraft}
            disabled={!editable}
            aria-label={gt`Organization network port`}
            aria-invalid={parsePort(portDraft) === null}
            onChange={(event) => setPortDraft(event.target.value)}
            onBlur={commitPort}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          <Switch
            checked={enabled}
            disabled={!editable}
            aria-label={gt`Turn on the organization network`}
            onCheckedChange={(checked) => onChange({ enabled: checked })}
          />
        </div>
      }
    />
  );
}
