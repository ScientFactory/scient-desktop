import {
  ACCOUNTS_PROTOCOL_2,
  ACCOUNTS_PROTOCOL_6,
  AccountsError,
  type AccountNeedsYou,
  type AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";

/** One chat's requests, or those of no chat the phone lists, as the desktop's Accounts band. */
export type AccountRequestsScope =
  | { readonly threadId: ThreadId }
  | { readonly outside: ReadonlySet<string> };

export function accountRequestsIn(
  data: AccountsSnapshot | null | undefined,
  scope: AccountRequestsScope,
) {
  const here = (threadId: string | undefined) =>
    "threadId" in scope
      ? threadId === scope.threadId
      : threadId === undefined || !scope.outside.has(threadId);
  // Insert and Dismiss are protocol 2's.
  const speaks2 = (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_2;
  return {
    speaks2,
    approvals: data?.approvals.filter((item) => here(item.threadId)) ?? [],
    handoffs: data?.handoffs?.filter((item) => here(item.threadId)) ?? [],
    needs: speaks2 ? (data?.needsYou?.filter((item) => here(item.threadId)) ?? []) : [],
    publisherSteps: (data?.paperQueues ?? [])
      .filter((queue) => here(queue.threadId))
      .flatMap((queue) =>
        queue.requests.flatMap(({ kind, site, profileId, count, tabId }) =>
          (kind === "terms" || kind === "check") && site && profileId && data?.supportsPaperHandoff
            ? [
                {
                  root: queue.root,
                  count,
                  publisher: { kind, site, profileId, ...(tabId ? { tabId } : {}) },
                },
              ]
            : [],
        ),
      ),
    // A sign-in can also be answered from Home for a library without an open chat.
    // Keep access changes inside the conversation that explains who will receive it.
    papers: (data?.paperQueues ?? [])
      .filter((queue) => here(queue.threadId))
      .flatMap((queue) =>
        queue.requests.flatMap((request) =>
          (request.kind === "sign-in" || (request.kind === "access" && "threadId" in scope)) &&
          request.accountId &&
          data?.accounts.some((account) => account.accountId === request.accountId)
            ? [
                {
                  root: queue.root,
                  request,
                  accountId: request.accountId,
                  threadId: queue.threadId ?? PHONE_SIGN_IN_THREAD,
                },
              ]
            : [],
        ),
      ),
  };
}

/** Only a rejected, locally held key can be replaced here. Linked stores need their editor. */
export const repairableKey = (need: AccountNeedsYou, data: AccountsSnapshot | undefined | null) => {
  if (
    !data ||
    (data.accountsProtocol ?? 0) < ACCOUNTS_PROTOCOL_6 ||
    need.reviewKey ||
    !need.accountId ||
    need.needId !== `key:${need.accountId}`
  )
    return undefined;
  const row = data.accounts.find((item) => item.accountId === need.accountId);
  return row?.details.kind === "api-key" &&
    row.secrets.token?.source.type === "scient" &&
    !row.secrets.token.copies?.length
    ? row
    : undefined;
};

/** Where a sign-in started from the phone opens when its entry came from no chat. */
const PHONE_SIGN_IN_THREAD = ThreadId.make("scient-accounts-phone");

/**
 * The person's own sign-in for a waiting entry, started from the phone: beside the chat it came
 * from, else on its own. Its steps (a push number, a code, the computer's tab) show here too.
 */
export const needSignIn = (need: AccountNeedsYou, scope: AccountRequestsScope) =>
  need.action === "sign-in" && need.accountId !== undefined
    ? {
        accountId: need.accountId,
        threadId: need.threadId ?? ("threadId" in scope ? scope.threadId : PHONE_SIGN_IN_THREAD),
      }
    : undefined;

const isAccountsError = Schema.is(AccountsError);

/** Account errors are written for the person, such as a code that lost to another. */
export const accountsErrorMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return isAccountsError(error) ? error.message : undefined;
};
