import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { databaseReclaimMinutes, type DatabaseStorageStatus } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useMessages, msg, T, useGT, Var } from "gt-react";
import { type ReactNode, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { formatBytes, formatFixed } from "../../lib/formatBytes";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const DismissedEnvironmentIds = Schema.Array(Schema.String);
const reclaimPermissionsAtom = environmentAtomList(
  "web-database-reclaim-permissions",
  serverEnvironment.reclaimDatabaseSpace.permissionAtom,
);

// SCIENT-FORK:START — share the subscription with the offline reclaim notice.
const databaseStatuses = environmentAtomList("web-history-storage", (environmentId) =>
  serverEnvironment.databaseStorage({ environmentId, input: {} }),
);
const historyPermissions = environmentAtomList(
  "web-history-permissions",
  serverEnvironment.optimizeHistory.permissionAtom,
);
// SCIENT-FORK:END

const storageAmount = (bytes: number) =>
  bytes >= 1024 ** 3 ? formatGiB(bytes) : formatBytes(bytes);
const formatGiB = (bytes: number) => `${formatFixed(bytes / 1024 ** 3, 1)} GiB`;

/** Offers to reclaim the space on every machine whose database still holds at least 1 GiB of freed pages. */
export function DatabaseStorageNotice({
  environments,
}: {
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly label: string }>;
}) {
  const gt = useGT();
  const environmentIds = environments.map((environment) => environment.environmentId);
  const recommendations = useAtomValue(
    serverEnvironment.databaseCompactionRecommendations(JSON.stringify(environmentIds)),
  );
  const permissions = useAtomValue(reclaimPermissionsAtom(environmentIdsKey(environmentIds)));
  const [dismissed, setDismissed] = useLocalStorage(
    "database-storage-notice-dismissed",
    [],
    DismissedEnvironmentIds,
  );
  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "command",
      unavailableMessage: msg("Clipboard API is unavailable while copying command."),
      failureMessage: msg("Failed to copy command to the clipboard."),
    },
  });
  const visible = recommendations
    .filter((recommendation) => !dismissed.includes(recommendation.environmentId))
    .map((recommendation) => ({
      ...recommendation,
      label:
        environments.find(
          (environment) => environment.environmentId === recommendation.environmentId,
        )?.label ?? recommendation.environmentId,
      reclaimable:
        recommendation.status.canReclaim === true &&
        permissions[environmentIds.indexOf(recommendation.environmentId)] === true,
    }));
  // SCIENT-FORK:START
  const key = environmentIdsKey(environmentIds);
  const statuses = useAtomValue(databaseStatuses(key));
  const allowed = useAtomValue(historyPermissions(key));
  const online = environments.flatMap(({ environmentId, label }, i) => {
    const result = statuses[i];
    const status = result?._tag === "Success" ? result.value : null;
    return status?.history
      ? [
          <HistoryRow
            key={environmentId}
            environmentId={environmentId}
            label={label}
            status={status}
            history={status.history}
            allowed={allowed[i] === true}
          />,
        ]
      : [];
  });
  if (visible.length === 0 && online.length === 0) return null;
  // SCIENT-FORK:END
  return (
    <SettingsSection id="storage-database" title={gt`Database`}>
      {online}
      {visible.length > 0 && (
        <SettingsRow
          title={gt`Reclaim freed database space`}
          description={
            visible.every((recommendation) => recommendation.reclaimable)
              ? gt`These databases still hold space freed by history cleanup.`
              : gt`These databases still hold space freed by history cleanup. Run the command on each machine to reclaim it. It restarts the background service. Quit the desktop app first if it hosts the environment.`
          }
        />
      )}
      {visible.map(({ environmentId, status, label, reclaimable }) => {
        const dismiss = (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setDismissed((current) => [...current, environmentId])}
          >
            <T>Dismiss</T>
          </Button>
        );
        return reclaimable ? (
          <ReclaimRow
            key={environmentId}
            environmentId={environmentId}
            label={label}
            status={status}
            dismiss={dismiss}
          />
        ) : (
          <SettingsRow
            key={environmentId}
            title={gt`${{ amount: formatGiB(status.reclaimableBytes) }} on ${{ environment: label }}`}
            description={<code className="select-text break-all">{status.compactCommand}</code>}
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => copyToClipboard(status.compactCommand, undefined)}
                >
                  <T>Copy command</T>
                </Button>
                {dismiss}
              </div>
            }
          />
        );
      })}
    </SettingsSection>
  );
}

function ReclaimRow({
  environmentId,
  label,
  status,
  dismiss,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
  readonly dismiss: ReactNode;
}) {
  const m = useMessages();
  const gt = useGT();
  const reclaim = useAtomCommand(serverEnvironment.reclaimDatabaseSpace);
  const [confirming, setConfirming] = useState(false);
  const [requested, setRequested] = useState(false);
  // A failed repair reports back after the restart, which ends the wait.
  const restarting = requested && status.reclaimFailure === undefined;
  const minutes = databaseReclaimMinutes(status);
  const amount = formatGiB(status.reclaimableBytes);
  const start = async () => {
    setConfirming(false);
    setRequested(true);
    const result = await reclaim({ environmentId, input: {} });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`Reclaiming ${{ amount }} on ${{ environment: label }}`,
        description: gt`Scient there restarts and is back in about ${{ minutes }} min.`,
      });
      return;
    }
    setRequested(false);
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not reclaim space on ${{ environment: label }}`,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : gt`An error occurred.`,
    });
  };
  return (
    <SettingsRow
      title={gt`${{ amount }} on ${{ environment: label }}`}
      description={
        status.reclaimFailure === undefined
          ? gt`Restarts Scient there. It will be offline for about ${{ minutes }} min.`
          : gt`The last attempt failed: ${{ reason: status.reclaimFailure }}`
      }
      control={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={restarting}
            onClick={() => setConfirming(true)}
          >
            {restarting ? gt`Restarting…` : gt`Reclaim`}
          </Button>
          {dismiss}
          <AlertDialog open={confirming} onOpenChange={setConfirming}>
            <AlertDialogPopup>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  <T>
                    Reclaim <Var>{amount}</Var> on <Var>{label}</Var>?
                  </T>
                </AlertDialogTitle>
                <AlertDialogDescription>
                  <T>
                    Scient on <Var>{label}</Var> stops, rebuilds its database, and starts again. It
                    will be offline for about <Var>{minutes}</Var> min. Running agents stop when it
                    restarts.
                  </T>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogClose render={<Button variant="outline" />}>
                  <T>Cancel</T>
                </AlertDialogClose>
                <Button onClick={() => void start()}>
                  <T>Restart and reclaim</T>
                </Button>
              </AlertDialogFooter>
            </AlertDialogPopup>
          </AlertDialog>
        </div>
      }
    />
  );
}

// SCIENT-FORK:START
function HistoryRow({
  environmentId,
  label,
  status,
  history,
  allowed,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly status: DatabaseStorageStatus;
  readonly history: NonNullable<DatabaseStorageStatus["history"]>;
  readonly allowed: boolean;
}) {
  const gt = useGT();
  const optimize = useAtomCommand(serverEnvironment.optimizeHistory);
  const [pending, setPending] = useState(false);
  const blocked = history.pacing?.blocked || history.powerBlocked;
  const working = history.activity === "working" && !blocked;
  const paused = history.activity === "paused";
  const canPause =
    history.activity === "working" ||
    history.activity === "idle" ||
    history.activity === "checkpoint" ||
    history.activity === "low-space" ||
    history.activity === "active" ||
    history.activity === "unavailable" ||
    history.activity === "retry";
  const pace = history.pacing;
  const change = async (action: "pause" | "optimize" | "boost" | "automatic") => {
    setPending(true);
    const result = await optimize({
      environmentId,
      input: { action },
    }).finally(() => setPending(false));
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result))
      toastManager.add({
        type: "error",
        title: gt`Could not change history optimization on ${{ environment: label }}`,
      });
  };
  const activity = working
    ? gt`Optimizing history`
    : paused
      ? gt`Paused`
      : history.activity === "low-space"
        ? gt`Waiting for free disk space`
        : history.activity === "checkpoint"
          ? gt`Waiting for database readers`
          : history.activity === "unavailable"
            ? gt`Disk space check unavailable`
            : history.activity === "retry"
              ? gt`Some records will retry later`
              : history.activity === "complete"
                ? gt`Up to date`
                : gt`Automatic`;
  const phase =
    pace?.phase === "reclaim"
      ? gt`Returning space to disk`
      : pace?.phase === "summaries"
        ? gt`Compressing archived messages`
        : pace?.phase === "turn_items"
          ? gt`Compressing tool results`
          : pace?.phase === "forks"
            ? gt`Sharing fork history`
            : pace?.phase === "imports"
              ? gt`Checking imported records`
              : pace?.phase === "context_handoffs"
                ? gt`Compressing handoffs`
                : activity;
  const labelText = paused
    ? activity
    : blocked
      ? gt`Waiting for the host’s power settings`
      : working
        ? phase
        : activity;
  const speed = pace?.requested
    ? pace.speed !== "background"
      ? gt`Accelerated`
      : pace.limited
        ? gt`Running at reduced speed`
        : undefined
    : pace?.speed === "idle"
      ? gt`Faster while idle`
      : undefined;
  return (
    <SettingsRow
      title={gt`History on ${{ environment: label }}`}
      status={
        <>
          <span>{labelText}</span>
          {working && speed && <> · {speed}</>}
          {working && pace?.minutes !== undefined && (
            <> · {gt`About ${{ minutes: pace.minutes }} min left in this step`}</>
          )}
        </>
      }
      description={
        <>
          {gt`${{ size: storageAmount(status.databaseBytes) }} database · ${{ free: storageAmount(status.reclaimableBytes) }} available for reuse`}
          {history.packed + history.removed > 0 && (
            <span className="block">{gt`${{ packed: history.packed.toLocaleString() }} records optimized · ${{ removed: history.removed.toLocaleString() }} import duplicates removed`}</span>
          )}
          {pace && pace.reclaimed > 0 && (
            <span className="block">{gt`${{ size: storageAmount(pace.reclaimed) }} returned to disk this session`}</span>
          )}
        </>
      }
      control={
        allowed && (
          <div className="flex flex-wrap gap-2">
            {pace &&
              !paused &&
              (history.activity !== "complete" ||
                (status.incrementalVacuumEnabled && status.reclaimableBytes > 0)) && (
                <Button
                  focus="edge"
                  disabled={pending}
                  variant="outline"
                  size="xs"
                  onClick={() => change(pace.requested ? "automatic" : "boost")}
                >
                  {pace.requested ? gt`Return to automatic` : gt`Optimize now`}
                </Button>
              )}
            <Button
              focus="edge"
              disabled={pending}
              variant="outline"
              size="xs"
              onClick={() => change(canPause ? "pause" : "optimize")}
            >
              {canPause ? gt`Pause` : paused ? gt`Resume` : pace ? gt`Rescan` : gt`Optimize now`}
            </Button>
          </div>
        )
      }
    />
  );
}
// SCIENT-FORK:END
