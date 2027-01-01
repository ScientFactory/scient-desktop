import { getMessages, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";

import { useLayoutEffect, useRef } from "react";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isElectron } from "~/env";
import { useRunningAppVersion } from "~/state/desktopUpdate";
import { useEnvironments } from "~/state/environments";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import { environmentSessionStatesAtom } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  getProviderUpdateRunOutcome,
  type ProviderUpdateRunOutcome,
} from "@t3tools/client-runtime/provider-update-all";
import { useProviderUpdates, useUncheckedProvidersNote } from "../ProviderUpdatesAction";
import { canUpdateServer, type ServerUpdateOutcome, useServerUpdate } from "../ServerUpdateAction";
import {
  closeFinishedUpdateRun,
  collectRestartingMachines,
  collectServerUpdateTargets,
  collectUpdateEverythingResult,
  describeUpdateEverything,
  finishMachineProviders,
  machineProviderFailure,
  runUpdateEverything,
  type UpdateRunMachine,
  type SkippedMachine,
} from "./updateEverything.logic";
import {
  clearSavedUpdateEverythingResult,
  saveUpdateEverythingResult,
  setUpdateEverythingRun,
  settleUpdateRunMachine,
  showUpdateEverythingResult,
  waitForServerUpdateHandoff,
} from "./updateEverythingRun";
// SCIENT-FORK:START — T3 npm publication does not qualify a Scient server artifact.
import { useScientServerReleasePublished } from "~/scient/desktopUpdate/serverReleaseAvailability";
import {
  currentConfirmedServerTargets,
  supportedBulkServerTargets,
  unsupportedBulkServerMachines,
} from "./updateEverything.logic";
import { publishQualifiedUpdateRunServers } from "./updateEverythingRun";
import {
  collectOtherServerUpdates,
  isSelfUpdatingSshRemote,
} from "~/scient/desktopUpdate/otherUpdates.logic";
import {
  managedRuntimeProviderMachines,
  managedRuntimeRunOutcomes,
  useManagedRuntimeUpdates,
} from "~/scient/providerConnection/useManagedRuntimeUpdates";
import { isMachineUpdating } from "~/scient/desktopUpdate/useOtherUpdates";
import { releaseUpdateRunServer } from "~/scient/desktopUpdate/updateRunServers";
import type { ServerUpdateTarget } from "../ServerUpdateAction";
// SCIENT-FORK:END

/** Servers this desktop app runs; they update with it. */
export function isHostedByThisApp(
  environment: ReturnType<typeof useEnvironments>["environments"][number],
) {
  return (
    isElectron &&
    (environment.entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(environment.entry.target))
  );
}

export type ReportLocalUpdateError = (title: string, description: string) => void;

/**
 * Remote desktops follow their own feeds; exact server-package targets need owned availability proof.
 * Relaunch locally only after remote restarts, preserving unfinished restart tracking across relaunch.
 */
export function useUpdateEverything(localUpdateVersion: string | null) {
  const { environments } = useEnvironments();
  const resolve = useMessages();
  const appVersion = useRunningAppVersion();
  const targetVersion = localUpdateVersion ?? appVersion;
  const environmentIds = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const sessionStates = useAtomValue(environmentSessionStatesAtom(environmentIds));
  const updateStates = useAtomValue(environmentUpdateStatesAtom(environmentIds));
  const machines = environments.map((environment, index) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    serverConfig: environment.serverConfig,
    connected: environment.connection.phase === "connected",
    connectionError: connectionErrorText(environment.connection, resolve),
    turnedOff: !environment.entry.enabled,
    hostedByThisApp: isHostedByThisApp(environment),
    canMaintain: canUpdateServer(sessionStates[index]!),
    updateState: updateStates[index]!,
  }));
  // SCIENT-FORK: exact artifact availability below gates servers.
  const {
    targets: behindServers,
    skipped: unreachable,
    hasRefusal,
  } = collectServerUpdateTargets(machines, targetVersion, resolve);
  // SCIENT-FORK:START — do not advertise or dispatch an unqualified exact artifact target.
  const needsExactArtifact = behindServers.some(
    (server) => server.selfUpdate !== "desktop-managed",
  );
  const exactArtifactAvailable = useScientServerReleasePublished(
    needsExactArtifact ? targetVersion : null,
  );
  const servers = supportedBulkServerTargets(behindServers, exactArtifactAvailable);
  const committedServersRef = useRef(servers);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed eligibility to the module-level update-run store
  useLayoutEffect(() => {
    committedServersRef.current = servers;
    // A failed server's Retry rechecks the same eligibility.
    publishQualifiedUpdateRunServers(servers);
  }, [committedServersRef, servers]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- withdraws published eligibility when the sidebar owner unmounts
  useLayoutEffect(
    () => () => {
      // A delayed pass or retry cannot retain eligibility after its sidebar owner leaves.
      committedServersRef.current = [];
      publishQualifiedUpdateRunServers([]);
    },
    [committedServersRef],
  );
  // An SSH remote this app launches from its own package follows it on the next connection.
  const selfUpdating = new Set(
    environments.filter(isSelfUpdatingSshRemote).map((environment) => environment.environmentId),
  );
  const skipped: ReadonlyArray<SkippedMachine> = [
    ...unreachable.filter((machine) => !selfUpdating.has(machine.environmentId)),
    ...unsupportedBulkServerMachines(behindServers, servers),
  ];
  // Reviewed Scient-managed runtimes update with the providers.
  const managedRuntimes = useManagedRuntimeUpdates();
  // The sidebar's circle lists each server a pass may update.
  const otherServers = collectOtherServerUpdates(machines, servers);
  // SCIENT-FORK:END
  const restarts = collectRestartingMachines(machines, servers, localUpdateVersion !== null);
  const providers = useProviderUpdates();
  const uncheckedProvidersNote = useUncheckedProvidersNote();
  const updateServer = useServerUpdate();
  const stageServerUpdate = useAtomCommand(serverEnvironment.stageServerUpdate, {
    reportFailure: false,
  });

  const view = describeUpdateEverything(
    {
      localVersion: localUpdateVersion,
      localMachines: machines.filter((machine) => machine.hostedByThisApp),
      servers,
      skipped,
      // SCIENT-FORK:START — managed runtimes are part of the pass.
      providerMachines: [
        ...providers.machines,
        ...managedRuntimeProviderMachines(managedRuntimes.targets),
      ],
      // SCIENT-FORK:END
    },
    resolve,
  );

  return {
    // SCIENT-FORK:START — managed runtimes are part of the pass.
    hasUpdates:
      servers.length > 0 || providers.machines.length > 0 || managedRuntimes.targets.length > 0,
    // SCIENT-FORK:END
    hasRefusedServer: hasRefusal,
    machines,
    ...view,
    restarts,
    // SCIENT-FORK:START — the sidebar's circle for other machines and providers.
    otherServers,
    // SCIENT-FORK:END
    uncheckedProvidersNote,
    run: async ({
      downloadLocal,
      installLocal,
      // SCIENT-FORK:START — the circle admits each server again when its restart is due.
      admitServer,
      // This app restarts at the end only when nothing here is working; otherwise Restart waits.
      localWorkBlocksRestart = () => true,
    }: {
      downloadLocal?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
      installLocal?: (reportError: ReportLocalUpdateError, version: string) => Promise<boolean>;
      admitServer?: (target: ServerUpdateTarget) => boolean;
      localWorkBlocksRestart?: () => boolean;
      // SCIENT-FORK:END
    }) => {
      const localFailures: Array<string> = [];
      const reportLocalError: ReportLocalUpdateError = (title, description) => {
        localFailures.push(`${title}: ${description}`);
      };
      const startedAt = Date.now();
      const machinesById = new Map<UpdateRunMachine["environmentId"], UpdateRunMachine>();
      for (const machine of providers.machines) {
        machinesById.set(machine.environmentId, {
          environmentId: machine.environmentId,
          label: machine.label,
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      for (const server of servers) {
        const existing = machinesById.get(server.environmentId);
        machinesById.set(server.environmentId, {
          environmentId: server.environmentId,
          label: server.serverLabel,
          updatesProviders: existing?.updatesProviders ?? false,
          server,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      const localVersion = installLocal ? localUpdateVersion : null;
      setUpdateEverythingRun(() => ({
        localVersion,
        phase: "updating",
        restartAt: null,
        machines: Array.from(machinesById.values()),
      }));
      // SCIENT-FORK:START — a server on a machine with a managed runtime update starts once that
      // runtime is handed off too.
      const managedMachineIds = new Set(
        managedRuntimes.targets.map(({ environmentId }) => environmentId),
      );
      const managedHandoff = Promise.withResolvers<void>();
      managedHandoff.promise.catch(() => undefined);
      // SCIENT-FORK:END
      const providerMachineIds = providers.machines.map(({ environmentId }) => environmentId);
      const providerMachineIdSet = new Set(providerMachineIds);
      const stageableServers = servers.filter(
        (server) =>
          // SCIENT-FORK:START — a server waiting on its machine's managed runtimes downloads
          // meanwhile, like one waiting on its providers.
          (providerMachineIdSet.has(server.environmentId) ||
            managedMachineIds.has(server.environmentId)) &&
          // SCIENT-FORK:END
          machines.find((machine) => machine.environmentId === server.environmentId)?.serverConfig
            ?.environment.capabilities.serverUpdateStaging === true,
      );
      const providerResults = new Map<
        UpdateRunMachine["environmentId"],
        { outcomes: ProviderUpdateRunOutcome[]; failure: string | null }
      >();
      const finishedServers: Array<{ label: string; outcome: ServerUpdateOutcome }> = [];
      try {
        const outcome = await runUpdateEverything({
          prepareLocal: () =>
            downloadLocal ? downloadLocal(reportLocalError) : Promise.resolve(localVersion),
          providerMachineIds,
          updateProviders: async (notifyMachineFinished) => {
            // SCIENT-FORK:START — managed runtimes update beside the providers; one staged to
            // switch when idle is handed off, so servers need not wait for its running turns.
            const managedUpdate = managedRuntimes.update(managedRuntimes.targets, { inPass: true });
            void managedUpdate.then(
              () => managedHandoff.resolve(),
              (error: unknown) => managedHandoff.reject(error),
            );
            // SCIENT-FORK:END
            await providers.updateAll({
              quiet: true,
              onMachineFinished(environmentId, completed) {
                const batch = completed.map((run) => getProviderUpdateRunOutcome(run, resolve));
                const failure = machineProviderFailure(batch, resolve);
                providerResults.set(environmentId, { outcomes: batch, failure });
                setUpdateEverythingRun(
                  (run) =>
                    run && {
                      ...run,
                      machines: run.machines.map((machine) =>
                        machine.environmentId === environmentId
                          ? finishMachineProviders(machine, failure)
                          : machine,
                      ),
                    },
                );
                notifyMachineFinished(environmentId);
              },
            });
            // SCIENT-FORK:START — managed runtimes are part of the pass.
            const managedRuns = await managedUpdate;
            return [
              ...providers.machines.flatMap(
                ({ environmentId }) => providerResults.get(environmentId)?.outcomes ?? [],
              ),
              ...managedRuntimeRunOutcomes(managedRuns),
            ];
            // SCIENT-FORK:END
          },
          ...(stageableServers.length > 0
            ? {
                stageServers: () =>
                  new Map(
                    stageableServers.map((server) => [
                      server.environmentId,
                      stageServerUpdate({
                        environmentId: server.environmentId,
                        input: { targetVersion: server.targetVersion, stageOnly: true },
                      }),
                    ]),
                  ),
              }
            : {}),
          servers,
          updateServer: async (server) => {
            // SCIENT-FORK:START — only servers still eligible after their machine's providers and
            // download update. A server withdrawn meanwhile (availability, eligibility, or the
            // sidebar leaving) is settled as not updated, named in the summary, and offered Retry
            // once eligible again.
            if (managedMachineIds.has(server.environmentId)) await managedHandoff.promise;
            if (currentConfirmedServerTargets([server], committedServersRef.current).length === 0) {
              const message = "Not updated; it was no longer eligible when servers updated.";
              settleUpdateRunMachine(server.environmentId, message, {
                providerFailure: providerResults.get(server.environmentId)?.failure ?? null,
              });
              const withdrawn = {
                label: server.serverLabel,
                outcome: { status: "failed" as const, message },
              };
              finishedServers.push(withdrawn);
              return withdrawn;
            }
            // A server whose machine is still updating a provider, or that the caller no longer
            // admits, is left to the sidebar's circle, which offers it again when it can restart.
            if (isMachineUpdating(server.environmentId) || !(admitServer?.(server) ?? true)) {
              releaseUpdateRunServer(
                server.environmentId,
                providerResults.get(server.environmentId)?.failure ?? null,
              );
              return null;
            }
            // SCIENT-FORK:END
            const serverStartedAt = Date.now();
            setUpdateEverythingRun(
              (run) =>
                run && {
                  ...run,
                  machines: run.machines.map((machine) =>
                    machine.environmentId === server.environmentId
                      ? { ...machine, startedAt: serverStartedAt }
                      : machine,
                  ),
                },
            );
            const serverOutcome = await updateServer(server, { quiet: true });
            const providerFailure = providerResults.get(server.environmentId)?.failure ?? null;
            settleUpdateRunMachine(
              server.environmentId,
              serverOutcome.status === "failed" ? serverOutcome.message : providerFailure,
              {
                serverUpdated: serverOutcome.status !== "failed",
                providerFailure,
              },
            );
            const finished = { label: server.serverLabel, outcome: serverOutcome };
            finishedServers.push(finished);
            return finished;
          },
          waitForServerHandoff: (server, finished) =>
            waitForServerUpdateHandoff(server.environmentId, finished),
        });
        const result = (finished: ReadonlyArray<{ label: string; outcome: ServerUpdateOutcome }>) =>
          collectUpdateEverythingResult(
            {
              localVersion: null,
              localFailures,
              servers: finished,
              providers: outcome.providers,
            },
            resolve,
          );
        if (outcome.localVersion !== null && installLocal) {
          // SCIENT-FORK: replaces upstream's restart countdown with an idle check.
          if (!localWorkBlocksRestart()) {
            setUpdateEverythingRun(
              (run) => run && { ...run, phase: "installing", restartAt: null },
            );
            saveUpdateEverythingResult({
              ...result(finishedServers),
              localVersion: outcome.localVersion,
            });
            if (await installLocal(reportLocalError, outcome.localVersion)) return;
            clearSavedUpdateEverythingResult();
          }
        }
        setUpdateEverythingRun(
          (run) =>
            run &&
            closeFinishedUpdateRun({
              ...run,
              phase: "updating",
              restartAt: null,
              localVersion: null,
            }),
        );
        // SCIENT-FORK:START — a server left to the sidebar's circle reports there, not here.
        const finishedRuns = (await Promise.all(outcome.servers)).filter((run) => run !== null);
        showUpdateEverythingResult(result(finishedRuns), await getMessages());
        // SCIENT-FORK:END
      } catch (error) {
        setUpdateEverythingRun(() => null);
        throw error;
      }
    },
  };
}
