import { msg, useMessages } from "gt-react";
import {
  ACCOUNTS_PROTOCOL_2,
  type AccountId,
  type AccountSummary,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";
import { accountsState } from "./accountsState";
import { useAccountCommand, useAccounts } from "./useAccounts";

/** Long enough to read the notice and press Undo; Accounts keeps offering it for the hour. */
const UNDO_NOTICE_MS = 30_000;

type Receipt = { readonly accountId: AccountId; readonly removalId: string };
type Removed = NonNullable<AccountsSnapshot["removed"]>[number];

/**
 * Removals Undo can still bring back, as the person made them: the rows one press removed (a
 * university's) are one, with one Undo.
 */
/** A removal's Undo hour, as its receipt counts it. */
const REMOVED_FOR_MS = 60 * 60 * 1000;

export function removedItems(removed: ReadonlyArray<Removed>) {
  const items = new Map<
    string,
    { name: string; receipts: Array<Receipt>; threadId?: Removed["threadId"]; at: string }
  >();
  for (const entry of removed.toSorted((a, b) => a.until.localeCompare(b.until))) {
    const receipt = { accountId: entry.accountId, removalId: entry.removalId };
    const operation = entry.operationId ?? entry.removalId;
    const item = items.get(operation);
    if (item) item.receipts.push(receipt);
    else
      items.set(operation, {
        name: entry.name,
        receipts: [receipt],
        // When and by which chat, from the removal's own receipt.
        at: new Date(Date.parse(entry.until) - REMOVED_FOR_MS).toISOString(),
        ...(entry.threadId ? { threadId: entry.threadId } : {}),
      });
  }
  return [...items.values()];
}

/**
 * Remove at once, with Undo in the notice that says so and on Accounts for the hour. One item may
 * be several rows (a university's); one Undo brings every row back. `undo` is false on a server
 * older than Accounts protocol 2, which deletes for good; its callers keep their confirmation.
 */
export function useRemoveWithUndo(environmentId: EnvironmentId) {
  const remove = useAccountCommand(accountsState.remove, environmentId);
  const restore = useAccountCommand(accountsState.restore, environmentId);
  const undo = (useAccounts(environmentId).data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_2;
  const m = useMessages();
  const undoRemoval = async (receipts: ReadonlyArray<Receipt>): Promise<void> => {
    const results = await Promise.all(receipts.map((receipt) => restore(receipt)));
    const failed = receipts.filter((_, i) => !results[i]?.ok);
    if (failed.length && receipts.length > 1)
      toastManager.add({
        type: "error",
        title: m(
          msg`Restored ${{ count: receipts.length - failed.length }} of ${{ total: receipts.length }} copies`,
        ),
        actionProps: { children: m(msg("Retry")), onClick: () => void undoRemoval(failed) },
      });
  };
  const removeAccounts = async (
    rows: ReadonlyArray<Pick<AccountSummary, "accountId" | "updatedAt">>,
    name: string,
    uses: ReadonlyArray<string> = [],
  ) => {
    const operationId = randomUUID();
    const results = await Promise.all(
      rows.map(async ({ accountId, updatedAt }) => ({
        accountId,
        result: await remove({ accountId, updatedAt, operationId }),
      })),
    );
    const failed = rows.filter((_, i) => !results[i]?.result.ok);
    if (failed.length === rows.length) return false;
    const partial = failed.length > 0;
    const retry = rows.filter((_, i) => {
      const result = results[i]?.result;
      return result && !result.ok && !result.conflict;
    });
    const receipts = results.flatMap(({ accountId, result }) =>
      result.ok && result.value.removalId ? [{ accountId, removalId: result.value.removalId }] : [],
    );
    toastManager.add({
      type: partial ? "error" : "success",
      title: partial
        ? m(
            msg`Removed ${{ count: rows.length - failed.length }} of ${{ total: rows.length }} copies of ${{ name }}`,
          )
        : m(msg`Removed ${{ name }}`),
      ...(retry.length
        ? {
            data: {
              additionalActions: [
                {
                  id: "retry",
                  props: {
                    children: m(msg("Retry")),
                    onClick: () => void removeAccounts(retry, name, uses),
                  },
                },
              ],
            },
          }
        : {}),
      ...(uses.length
        ? {
            description: m(
              msg`Used by ${{ uses: new Intl.ListFormat(undefined, { type: "conjunction" }).format(uses) }}`,
            ),
          }
        : {}),
      ...(undo && receipts.length
        ? {
            timeout: UNDO_NOTICE_MS,
            actionProps: { children: m(msg("Undo")), onClick: () => undoRemoval(receipts) },
          }
        : {}),
    });
    return !partial;
  };
  const removeAccount = (
    account: Pick<AccountSummary, "accountId" | "name" | "updatedAt">,
    uses: ReadonlyArray<string> = [],
  ) => removeAccounts([account], account.name, uses);
  return { undo, removeAccount, removeAccounts, undoRemoval };
}
