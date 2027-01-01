import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  AccountId,
  AccountNeedsYou,
  AccountSummary,
  AccountsSnapshot,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { accountHandoffInstruction } from "@t3tools/shared/scientSignInPage";
import { Link, useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { useGT, useMessages } from "gt-react";
import { XIcon } from "lucide-react";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import { useEnvironment } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useClientSettings } from "~/hooks/useSettings";
import { formatShortTimestamp } from "~/timestampFormat";
import { environmentShell } from "~/state/shell";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ConnectorNeedRepair } from "../extensions/ConnectorRecoveryAction";
import {
  observeCredentialRepair,
  type CredentialRepairOutcome,
} from "../analytics/accountBrowserAnalytics";
import { showBackgroundBrowser } from "./BackgroundBrowser";
import { PaperActions } from "./PaperRequests";
import { ConnectionReview, useConnectionReview } from "./ConnectionReview";
import { waitingTasksByNeed } from "./accountContinuity";
import { AccountApprovals } from "./AccountApprovals";
import { accountsState } from "./accountsState";
import { accountRepairPrompt, startedOutcome } from "./credentialRepair";
import { HandoffSignInLink } from "./SignInLink";
import { HandoffCodeButtons } from "./HandoffCodes";
import { useAccountCommand } from "./useAccounts";
import { useSignIn } from "./useSignIn";
import { activeAccountRequests } from "./accountRequests";

/**
 * Everything waiting for the person, in one place: approvals and sign-ins handed to them, each
 * with its chat, and keys and connectors to repair. Scient's own upkeep has no chat, so its
 * sign-ins show without one.
 */
export function NeedsYouBand({
  environmentId,
  snapshot,
  canWrite,
  onEdit,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  canWrite: boolean;
  /** Opens a login's editor, where an API key is replaced. */
  onEdit: (account: AccountSummary) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const cancel = useAccountCommand(accountsState.cancelHandoff, environmentId);
  const show = useAccountCommand(accountsState.showHandoff, environmentId);
  const dismiss = useAccountCommand(accountsState.dismissNeedsYou, environmentId);
  const pending = useAccountCommand(accountsState.pending, environmentId);
  const signIn = useSignIn(environmentId);
  const shell = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const { handoffs, needs, waiting, queues, hasRequests } = activeAccountRequests(snapshot);
  const machine = useEnvironment(environmentId);
  const live = machine?.connection?.phase === "connected";
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const review = useConnectionReview(environmentId, snapshot);
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const pins = snapshot.taskPins ?? [];
  const tasks = useEnvironmentQuery(
    live &&
      needs.length &&
      (pins.some((pin) => pin.waiting) ||
        needs.some((need) => need.needId.startsWith("browser-task:")))
      ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} })
      : null,
  );
  if (!hasRequests && (!live || !review.total)) return null;
  if (!live)
    return (
      <SettingsSection id="accounts-needs-you" title={gt`Needs you`} headerAction={machine?.label}>
        <SettingsRow title={gt`Waiting for this computer to reconnect`} />
      </SettingsSection>
    );
  const byNeed = waitingTasksByNeed(pins, tasks.error ? [] : (tasks.data?.tasks ?? []), needs);
  const nameOf = (accountId: AccountId) => {
    const row = snapshot.accounts.find((account) => account.accountId === accountId);
    return row?.details.kind === "website" ? (row.details.username ?? row.name) : (row?.name ?? "");
  };
  const isChat = (threadId: ThreadId) =>
    Option.isSome(shell.snapshot) && shell.snapshot.value.threads.some(({ id }) => id === threadId);
  const openChat = (threadId: ThreadId) =>
    isChat(threadId) ? (
      <Button
        size="xs"
        variant="outline"
        onClick={() =>
          void navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
          })
        }
      >
        {gt`Open chat`}
      </Button>
    ) : null;
  // A sign-in it asks for is a prompt to repair that login, broken since it was raised.
  const answer = <A,>(
    need: AccountNeedsYou,
    action: "reconnect" | "dismissed",
    run: () => Promise<A>,
    outcomeOf: (result: A) => CredentialRepairOutcome,
  ) => {
    const repair =
      need.action === "sign-in"
        ? accountRepairPrompt(
            snapshot.accounts.find((account) => account.accountId === need.accountId),
            "needs_you",
            need.since,
          )
        : undefined;
    return repair ? observeCredentialRepair(environmentId, repair, action, run, outcomeOf) : run();
  };
  return (
    <SettingsSection
      id="accounts-needs-you"
      title={gt`Needs you`}
      headerAction={
        <span className="truncate text-xs text-muted-foreground">{machine?.label}</span>
      }
    >
      {snapshot.approvals.map((approval) => (
        <SettingsRow
          key={approval.approvalId}
          title={
            <AccountApprovals
              environmentId={environmentId}
              approvals={[approval]}
              canWrite={canWrite}
            />
          }
          control={openChat(approval.threadId)}
        />
      ))}
      {handoffs.map((handoff) => (
        <SettingsRow
          key={handoff.handoffId}
          title={handoff.accountName}
          description={accountHandoffInstruction(handoff, messages)}
          status={gt`Expires ${{ time: formatShortTimestamp(handoff.expiresAt, timestampFormat) }}`}
          control={
            <span className="flex flex-wrap items-center gap-2">
              <HandoffSignInLink
                environmentId={environmentId}
                handoff={handoff}
                canWrite={canWrite}
              />
              <HandoffCodeButtons
                environmentId={environmentId}
                handoff={handoff}
                canWrite={canWrite}
              />
              {handoff.notLoaded ? (
                <Button
                  size="xs"
                  disabled={!canWrite}
                  onClick={() => void show({ handoffId: handoff.handoffId })}
                >
                  {gt`Open in browser`}
                </Button>
              ) : null}
              {openChat(handoff.threadId)}
              <Button
                size="xs"
                variant="ghost"
                disabled={!canWrite}
                onClick={() => void cancel({ handoffId: handoff.handoffId })}
              >
                {gt`Cancel sign-in`}
              </Button>
            </span>
          }
        />
      ))}
      {queues.map((queue) => {
        const owner = queue.threadId && isChat(queue.threadId) ? queue.threadId : undefined;
        const name = projects.find((project) => project.workspaceRoot === queue.root)?.title;
        return (
          <SettingsRow
            key={queue.root}
            title={name ? gt`Library · ${{ project: name }}` : gt`Library`}
            control={owner ? openChat(owner) : null}
          >
            <div className="grid gap-2 py-2">
              {/* Settings uses the standalone sign-in window. A thread-bound panel would open behind Settings. */}
              <PaperActions environmentId={environmentId} queue={queue} canWrite={canWrite} />
            </div>
          </SettingsRow>
        );
      })}
      {needs.map((need) => {
        const row = need.accountId
          ? snapshot.accounts.find((account) => account.accountId === need.accountId)
          : undefined;
        const linked = need.needId.startsWith("browser-task:")
          ? (tasks.data?.tasks ?? []).filter((task) => "browser-task:" + task.id === need.needId)
          : (byNeed.get(need.needId) ?? []);
        return (
          <SettingsRow
            key={need.needId}
            status={
              linked.length ? (
                <span className="flex flex-wrap gap-2">
                  {linked.map((task) => (
                    <Link
                      className="break-words underline underline-offset-2"
                      key={task.id}
                      to="/settings/scheduled-tasks"
                      search={{ environmentId, taskId: task.id }}
                    >{gt`Open task · ${{ title: task.title }}`}</Link>
                  ))}
                </span>
              ) : undefined
            }
            title={need.name}
            description={need.detail}
            control={
              <span className="flex flex-wrap items-center gap-2">
                {need.action === "sign-in" && need.accountId ? (
                  <Button
                    size="xs"
                    disabled={!canWrite}
                    onClick={() => {
                      const accountId = need.accountId;
                      if (accountId)
                        void answer(need, "reconnect", () => signIn(accountId), startedOutcome);
                    }}
                  >
                    {gt`Sign in`}
                  </Button>
                ) : null}
                {need.action === undefined && row?.details.kind === "api-key" ? (
                  <Button size="xs" disabled={!canWrite} onClick={() => onEdit(row)}>
                    {need.reviewKey ? gt`Review key` : gt`Replace key`}
                  </Button>
                ) : null}
                {need.connectorId ? (
                  <ConnectorNeedRepair
                    environmentId={environmentId}
                    connectorId={need.connectorId}
                  />
                ) : null}
                {need.browserTabId && need.threadId ? (
                  <Button
                    size="xs"
                    onClick={() => {
                      if (need.threadId && need.browserTabId)
                        showBackgroundBrowser({
                          environmentId,
                          threadId: need.threadId,
                          tabId: need.browserTabId,
                          name: need.name,
                        });
                    }}
                  >{gt`Open page`}</Button>
                ) : null}
                {need.threadId ? openChat(need.threadId) : null}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss`}
                  disabled={!canWrite}
                  onClick={() =>
                    void answer(
                      need,
                      "dismissed",
                      () => dismiss({ needId: need.needId }),
                      (result) => (result.ok ? "ok" : "error"),
                    )
                  }
                >
                  <XIcon />
                </Button>
              </span>
            }
          />
        );
      })}
      {waiting.map((held) => {
        const site = URL.parse(held.site)?.hostname ?? held.site;
        const what = held.universityCorrection
          ? gt`Update your saved university login?`
          : held.kind === "password"
            ? held.conflict
              ? gt`${{ name: held.accountId ? nameOf(held.accountId) : (held.label ?? site) }} changed since this new password for ${{ site }} was made. Both are kept.`
              : gt`Did ${{ site }} take the new password for ${{ name: held.accountId ? nameOf(held.accountId) : (held.label ?? site) }}?`
            : held.kind === "totp"
              ? held.label
                ? gt`A 2FA key for ${{ label: held.label }} from this site, waiting to be saved`
                : gt`A 2FA key from this site, waiting to be saved`
              : gt`Backup codes from this site, waiting to be saved`;
        // A factor goes where the person says: the login its label names first, then each other
        // login of the site (the server sends at most 20), or a new one.
        const choices = [
          ...(held.accountId ? [held.accountId] : []),
          ...(held.candidates ?? []).filter((id) => id !== held.accountId),
        ];
        // The login as shown here: changed meanwhile, the save is refused and asked again.
        const seenAt = (accountId: AccountId) =>
          snapshot.accounts.find((row) => row.accountId === accountId)?.updatedAt;
        return (
          <SettingsRow
            key={held.pendingId}
            title={site}
            description={what}
            control={
              <span className="flex flex-wrap items-center gap-2">
                {held.kind === "password" ? (
                  <Button
                    size="xs"
                    disabled={!canWrite}
                    onClick={() => {
                      const updatedAt = held.accountId ? seenAt(held.accountId) : undefined;
                      void pending({
                        type: "save",
                        pendingId: held.pendingId,
                        ...(held.conflict ? { replace: true as const } : {}),
                        ...(held.conflict && updatedAt ? { updatedAt } : {}),
                      });
                    }}
                  >
                    {held.universityCorrection
                      ? gt`Update saved login`
                      : held.conflict
                        ? gt`Use this one`
                        : gt`It took it`}
                  </Button>
                ) : (
                  <>
                    {choices.map((accountId) => {
                      const updatedAt = seenAt(accountId);
                      return (
                        <Button
                          key={accountId}
                          size="xs"
                          disabled={!canWrite}
                          onClick={() =>
                            void pending({
                              type: "save",
                              pendingId: held.pendingId,
                              accountId,
                              ...(updatedAt ? { updatedAt } : {}),
                            })
                          }
                        >
                          {gt`Save to ${{ name: nameOf(accountId) }}`}
                        </Button>
                      );
                    })}
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canWrite}
                      onClick={() => void pending({ type: "save", pendingId: held.pendingId })}
                    >
                      {gt`Save as a new login`}
                    </Button>
                  </>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canWrite}
                  onClick={() => void pending({ type: "discard", pendingId: held.pendingId })}
                >
                  {held.universityCorrection
                    ? gt`Just this time`
                    : held.kind !== "password"
                      ? gt`Discard`
                      : held.conflict
                        ? gt`Keep the saved one`
                        : gt`It didn't`}
                </Button>
              </span>
            }
          />
        );
      })}
      {review.total > 0 ? (
        <ConnectionReview environmentId={environmentId} canWrite={canWrite} review={review} />
      ) : null}
    </SettingsSection>
  );
}
