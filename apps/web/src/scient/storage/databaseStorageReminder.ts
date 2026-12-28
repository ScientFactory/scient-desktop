/** SCIENT-OWNED. Settings > Storage already offers to reclaim freed database space, but few
 * people look there. This reminds once per environment, until dismissed, when a database
 * holds at least the recommended amount of freed space, and leads to that existing control. */
import { databaseReclaimMinutes, type DatabaseStorageStatus } from "@t3tools/contracts/settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg, plural, part } from "gt-react";

import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "../../i18n/messages";
import { getLocalStorageItem, setLocalStorageItem } from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentSummaries } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

/** A database that shrinks on its own needs no restart, so it gets no reminder. */
export const needsReclaimReminder = ({ status }: { readonly status: DatabaseStorageStatus }) =>
  !status.incrementalVacuumEnabled;

const reclaimableEnvironmentsAtom = Atom.make((get) => {
  const identities = get(environmentSummaries.identitiesAtom);
  const key = JSON.stringify(identities.map((identity) => identity.environmentId));
  return get(serverEnvironment.databaseCompactionRecommendations(key))
    .filter(needsReclaimReminder)
    .map((recommendation) => ({
      ...recommendation,
      label:
        identities.find((identity) => identity.environmentId === recommendation.environmentId)
          ?.label ?? recommendation.environmentId,
    }));
}).pipe(Atom.withLabel("web-database-storage-reminders"));

const dismissalKey = (environmentId: EnvironmentId) =>
  `scient:database-storage-reminder:v1:${environmentId}`;

const formatGiB = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

export function startDatabaseStorageReminders(router: AnyRouter, m: MessageResolver): () => void {
  const shown = new Set<EnvironmentId>();
  return appAtomRegistry.subscribe(
    reclaimableEnvironmentsAtom,
    (environments) => {
      for (const { environmentId, label, status } of environments) {
        if (shown.has(environmentId)) continue;
        try {
          if (getLocalStorageItem(dismissalKey(environmentId), Schema.Boolean)) continue;
        } catch {}
        shown.add(environmentId);
        const persistDismissal = () => {
          try {
            setLocalStorageItem(dismissalKey(environmentId), true, Schema.Boolean);
          } catch {}
        };
        const dismiss = () => {
          persistDismissal();
          toastManager.close(id);
        };
        const minutes = databaseReclaimMinutes(status);
        const id = toastManager.add({
          title: m(
            msg`Scient can free ${{ size: formatGiB(status.reclaimableBytes) }} on ${{ computer: label }}`,
          ),
          description: m(
            msg`${plural({ minutes }, { one: part`Cleaned-up history left unused space in its database. Reclaiming it restarts Scient, which is unavailable for about ${{ minutes }} minute. You choose when.`, other: part`Cleaned-up history left unused space in its database. Reclaiming it restarts Scient, which is unavailable for about ${{ minutes }} minutes. You choose when.` })}`,
          ),
          timeout: 0,
          onClose: persistDismissal,
          actionProps: {
            children: m(msg("Open Storage")),
            onClick: () => {
              dismiss();
              void router.navigate({ to: "/settings/storage" });
            },
          },
          data: {
            actionLayout: "stacked-end",
            secondaryActionProps: { children: m(msg("Not now")), onClick: dismiss },
            secondaryActionVariant: "ghost",
          },
        });
      }
    },
    { immediate: true },
  );
}
