import {
  GOOGLE_SITE,
  type AccountNeedsYou,
  type AccountsSnapshot,
  type AccountTaskPin,
} from "@t3tools/contracts/scient/accounts";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { googleAddresses } from "./googleRecovery";

/** A task wait belongs to the scheduler's own request or to its sign-in.
 * Dismissing a request must not cause a second, inferred one to appear.
 * Never identify a task by its display name or a site shared with another login. */
type WaitingTask = Pick<ScheduledTask, "id" | "title">;
export function waitingTasksByNeed(
  pins: readonly AccountTaskPin[],
  tasks: readonly WaitingTask[],
  needs: readonly AccountNeedsYou[],
) {
  const links = new Map(tasks.map((task) => [String(task.id), task]));
  const requests = new Set(needs.map((need) => need.needId));
  const linked = new Map<string, WaitingTask[]>();
  for (const pin of pins) {
    if (!pin.waiting) continue;
    const task = links.get(pin.scheduledTaskId);
    if (!task) continue;
    const request = `scheduled-task:${pin.scheduledTaskId}`;
    const id = requests.has(request) ? request : pin.accountId && `sign-in:${pin.accountId}`;
    if (!id || !requests.has(id)) continue;
    const group = linked.get(id) ?? [];
    group.push(task);
    linked.set(id, group);
  }
  return linked;
}

/** A known repair is different from a live request. Keep both out of each other's counts. */
export function connectionRepairs(
  snapshot: Pick<AccountsSnapshot, "accounts" | "needsYou" | "handoffs" | "attempts">,
  profiles: readonly { id: string; name: string }[],
  connectors: readonly ConnectorSummary[],
) {
  const outstanding = new Set([
    ...(snapshot.needsYou ?? []).map((need) => need.accountId),
    ...(snapshot.handoffs ?? []).map((handoff) => handoff.accountId),
    ...(snapshot.attempts ?? []).map((attempt) => attempt.accountId),
  ]);
  // Group once, even when the user has imported hundreds of sites in many profiles.
  const byProfile = Map.groupBy(snapshot.accounts, ({ details }) =>
    details.kind === "website" && details.sites.length === 1 && details.sites[0] === GOOGLE_SITE
      ? details.profileId
      : undefined,
  );
  const google = profiles.flatMap((profile) => {
    const rows = byProfile.get(profile.id);
    if (!rows) return [];
    const busy = new Set(
      rows.flatMap((row) =>
        outstanding.has(row.accountId) && row.details.kind === "website" && row.details.username
          ? [row.details.username.toLowerCase()]
          : [],
      ),
    );
    const missing = googleAddresses(rows, profile.id).filter(
      (row) => row.state === "signed-out" && !busy.has(row.email.toLowerCase()),
    );
    return missing.length ? [{ profile, missing: missing.map((row) => row.email) }] : [];
  });
  const inReview = new Set(snapshot.needsYou?.map((need) => need.connectorId));
  return {
    google,
    connectors: connectors.filter(
      (connector) =>
        connector.enabled &&
        (connector.status === "needs-auth" || connector.status === "needs-credential") &&
        !inReview.has(connector.connectorId),
    ),
  };
}

export const browserProfileTarget = (host: string, profile: string) =>
  `accounts-profile-${encodeURIComponent(host)}:${encodeURIComponent(profile)}`;
