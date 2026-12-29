import { ACCOUNTS_PROTOCOL_2, type AccountsSnapshot } from "@t3tools/contracts/scient/accounts";

/** The badge and Needs you show the same requests. Optional connection checks stay in Accounts. */
export function activeAccountRequests(
  snapshot: Pick<
    AccountsSnapshot,
    "approvals" | "handoffs" | "accountsProtocol" | "needsYou" | "pendingSecrets" | "paperQueues"
  >,
) {
  const handoffs = snapshot.handoffs ?? [];
  // Entries and their Dismiss are protocol 2's.
  const needs =
    (snapshot.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_2 ? (snapshot.needsYou ?? []) : [];
  const waiting = snapshot.pendingSecrets ?? [];
  const queues = snapshot.paperQueues?.filter((queue) => queue.requests.length) ?? [];
  const hasRequests =
    snapshot.approvals.length > 0 ||
    handoffs.length > 0 ||
    needs.length > 0 ||
    waiting.length > 0 ||
    queues.length > 0;
  return { handoffs, needs, waiting, queues, hasRequests };
}
