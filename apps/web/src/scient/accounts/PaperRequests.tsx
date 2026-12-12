import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  PaperItem,
  PaperQueueSummary,
  PaperRequest,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircleIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { accountsState } from "./accountsState";
import { manualUniversityLogin } from "@t3tools/shared/scientUniversityGroups";
import { UniversityPicker } from "./University";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import {
  universityHandoff,
  UNIVERSITY_STATUS_LABELS,
  shownUniversities,
  signInRow,
  speaksUniversityProtocol,
} from "./universityView";
import { useSignIn } from "./useSignIn";
import { showPublisher } from "./BackgroundBrowser";
import { useAccountBrowser } from "./useAccountBrowser";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { m, type MessageResolver } from "~/i18n/messages";

function requestLine(request: PaperRequest, resolve: MessageResolver = m) {
  const count = request.count;
  const site = request.site;
  switch (request.kind) {
    case "university":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} paper waits`, other: part`${{ count }} papers wait` })} for your university.`,
      );
    case "sign-in":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} paper waits`, other: part`${{ count }} papers wait` })} for you to sign in to ${{ site }}.`,
      );
    case "check":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} paper waits`, other: part`${{ count }} papers wait` })} for you to pass ${{ site }}'s check.`,
      );
    case "terms":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} paper waits`, other: part`${{ count }} papers wait` })} for you to review and accept ${{ site }}'s terms.`,
      );
    case "access":
      return resolve(
        msg`${plural({ count }, { one: part`${{ count }} paper waits`, other: part`${{ count }} papers wait` })}: this conversation may not use ${{ site }}.`,
      );
  }
}

const ACTION_LABELS: Readonly<Record<PaperRequest["kind"], string | Msg>> = {
  university: msg("Connect your university"),
  "sign-in": msg("Sign in"),
  check: msg({ context: "verb, opens the site's check page" })`Open`,
  terms: msg({ context: "verb, opens the site's terms page" })`Open`,
  access: msg("Turn on for agents"),
};

/** One line per thing only the user can do; acting on it releases every paper waiting on it. */
function Requests({
  environmentId,
  queue,
  canWrite,
  threadId,
}: {
  environmentId: EnvironmentId;
  queue: PaperQueueSummary;
  canWrite: boolean;
  /** The conversation it shows in; a sign-in opens beside it. */
  threadId?: ThreadId;
}) {
  const resume = useAccountCommand(accountsState.continuePapers, environmentId);
  const setControls = useAccountCommand(accountsState.setControls, environmentId);
  const openBrowser = useAccountBrowser(environmentId);
  const signIn = useSignIn(environmentId);
  const navigate = useNavigate();
  const messages = useMessages();
  const [connecting, setConnecting] = useState(false);
  const snapshot = useAccounts(environmentId).data;
  const groups = shownUniversities(snapshot);
  const gt = useGT();
  const active = (id: string) =>
    snapshot?.attempts?.some((item) => item.accountId === id && item.state === "person");
  const connected =
    groups.length === 1 && groups[0]!.memberships.length === 1
      ? (groups[0]!.rows.find((row) => active(row.accountId)) ?? signInRow(groups[0]!))
      : undefined;
  const requestedRow = (request: PaperRequest) =>
    request.kind === "university"
      ? connected
      : request.kind === "sign-in"
        ? snapshot?.accounts.find((item) => item.accountId === request.accountId)
        : undefined;
  const working = (row: ReturnType<typeof requestedRow>) =>
    Boolean(
      row &&
      universityDetails(row.details) &&
      active(row.accountId) &&
      !universityHandoff(row.accountId, snapshot),
    );
  const label = (request: PaperRequest) => {
    const row = requestedRow(request);
    if (!row) return messages(ACTION_LABELS[request.kind]);
    if (working(row)) return messages(UNIVERSITY_STATUS_LABELS["signing-in"]);
    if (active(row.accountId)) return gt`Continue sign-in`;
    return manualUniversityLogin(row) ? gt`Sign in manually` : messages(ACTION_LABELS["sign-in"]);
  };
  const act = (request: PaperRequest) => {
    if (request.kind === "university" && connected)
      return void signIn(connected.accountId, threadId ? { threadId } : {});
    if (request.kind === "university") return setConnecting((current) => !current);
    if (
      (request.kind === "check" || request.kind === "terms") &&
      request.site &&
      request.profileId &&
      snapshot?.supportsPaperHandoff
    ) {
      const { kind, site, profileId, tabId } = request;
      if (tabId) showPublisher(environmentId, tabId, site);
      return void resume({
        root: queue.root,
        publisher: { kind, site, profileId, ...(tabId ? { tabId } : {}) },
      }).then((result) => {
        if (result.ok && result.value.tabId && result.value.tabId !== tabId)
          showPublisher(environmentId, result.value.tabId, site, true);
      });
    }
    if (request.kind === "terms" && request.site && request.profileId)
      return void resume({
        root: queue.root,
        terms: { site: request.site, profileId: request.profileId },
      });
    // In place: the papers waiting on it go on.
    if (request.kind === "access" && request.accountId)
      return void setControls({
        target: { type: "account", accountId: request.accountId },
        access: "allowed",
      }).then((result) =>
        result.ok ? resume({ root: queue.root, allowedAccount: request.accountId }) : undefined,
      );
    if (request.kind === "access")
      return void navigate({ to: "/settings/accounts", search: { machine: environmentId } });
    // Papers go on by themselves when the sign-in finishes.
    if (request.kind === "sign-in" && request.accountId)
      return void signIn(request.accountId, threadId ? { threadId } : {});
    if (request.openUrl)
      void openBrowser(
        request.openUrl,
        request.profileId,
        threadId ? scopeThreadRef(environmentId, threadId) : undefined,
      );
    void resume({ root: queue.root });
  };
  return (
    <>
      {queue.requests.map((request) => (
        <div
          key={`${request.kind}:${request.accountId ?? ""}:${request.site ?? ""}:${request.profileId ?? ""}`}
          className="flex items-center gap-2"
        >
          <span className="min-w-0 flex-1 text-sm text-muted-foreground">
            {requestLine(request, messages)}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={!canWrite || working(requestedRow(request))}
            onClick={() => act(request)}
          >
            {label(request)}
          </Button>
        </div>
      ))}
      {connecting && !connected
        ? groups.flatMap((group) =>
            group.rows.map((row) => (
              <Button
                key={row.accountId}
                variant="outline"
                size="xs"
                disabled={!canWrite}
                onClick={() => void signIn(row.accountId, threadId ? { threadId } : {})}
              >
                {group.name}
                {row.details.kind === "website" && row.details.username
                  ? " · " + row.details.username
                  : ""}
              </Button>
            )),
          )
        : null}
      {connecting ? (
        <UniversityPicker
          environmentId={environmentId}
          {...(threadId ? { threadId } : {})}
          autoFocus
          onChosen={() => setConnecting(false)}
        />
      ) : null}
    </>
  );
}

/** The papers that could not be reached, each with why; nothing is skipped silently. */
function UnreachedPapers({
  environmentId,
  root,
  count,
  canWrite,
  onDismiss,
}: {
  environmentId: EnvironmentId;
  root: string;
  count: number;
  canWrite: boolean;
  onDismiss: () => void;
}) {
  const list = useAccountCommand(accountsState.listPapers, environmentId);
  const resume = useAccountCommand(accountsState.continuePapers, environmentId);
  const kept = speaksUniversityProtocol(useAccounts(environmentId).data);
  const [items, setItems] = useState<ReadonlyArray<PaperItem> | null>(null);
  const gt = useGT();
  const show = async () => {
    const result = await list({ root });
    if (result.ok)
      setItems(
        result.value.filter((item) => item.state === "no-access" || item.state === "not-found"),
      );
  };
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {gt`${plural({ count }, { one: part`${{ count }} paper couldn't be reached.`, other: part`${{ count }} papers couldn't be reached.` })}`}
        </span>
        {items === null ? (
          <Button size="xs" variant="ghost" onClick={() => void show()}>
            <T>Show</T>
          </Button>
        ) : null}
        {kept ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!canWrite}
            onClick={() => void resume({ root, unreached: "retry" })}
          >
            <T>Retry</T>
          </Button>
        ) : null}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss`}
          disabled={kept && !canWrite}
          onClick={() => (kept ? void resume({ root, unreached: "dismiss" }) : onDismiss())}
        >
          <XIcon />
        </Button>
      </div>
      {items?.map((item) => (
        <div key={item.itemId} className="text-xs text-muted-foreground">
          <span className="text-foreground">{item.title ?? item.doi ?? item.url}</span>
          {item.message ? ` · ${item.message}` : ""}
        </div>
      ))}
    </>
  );
}

/** Progress of a project's papers above its Sources. Quiet when nothing is going on. */
export function PaperQueueBand({
  environmentId,
  root,
  threadId,
}: {
  environmentId: EnvironmentId;
  root: string;
  threadId: ThreadId;
}) {
  const { data, canWrite } = useAccounts(environmentId);
  const [dismissedFailed, setDismissedFailed] = useState(0);
  const queue = data?.paperQueues?.find((item) => item.root === root);
  const failed = queue && queue.failed !== dismissedFailed ? queue.failed : 0;
  const gt = useGT();
  if (!queue || (queue.waiting === 0 && queue.requests.length === 0 && failed === 0)) return null;
  return (
    <div className="grid gap-1.5 border-b px-3 py-2">
      {queue.waiting > 0 ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircleIcon className="size-3.5 animate-spin" />
          {queue.paused.length > 0
            ? gt`Getting ${plural({ count: queue.waiting }, { one: part`${{ count: queue.waiting }} paper`, other: part`${{ count: queue.waiting }} papers` })}, ${{ saved: queue.saved }} saved. ${{ sites: queue.paused.map((item) => item.site).join(", ") }} asked Scient to slow down`
            : queue.through
              ? gt`Getting ${plural({ count: queue.waiting }, { one: part`${{ count: queue.waiting }} paper`, other: part`${{ count: queue.waiting }} papers` })}, ${{ saved: queue.saved }} saved through ${{ university: queue.through }}`
              : gt`Getting ${plural({ count: queue.waiting }, { one: part`${{ count: queue.waiting }} paper`, other: part`${{ count: queue.waiting }} papers` })}, ${{ saved: queue.saved }} saved`}
        </div>
      ) : null}
      <Requests
        environmentId={environmentId}
        queue={queue}
        canWrite={canWrite}
        threadId={threadId}
      />
      {failed > 0 ? (
        <UnreachedPapers
          environmentId={environmentId}
          root={root}
          count={failed}
          canWrite={canWrite}
          onDismiss={() => setDismissedFailed(failed)}
        />
      ) : null}
    </div>
  );
}

/** What a conversation's papers need from the user, above its composer. */
export function ThreadPaperRequests({
  environmentId,
  queue,
  canWrite,
  threadId,
}: {
  environmentId: EnvironmentId;
  queue: PaperQueueSummary;
  canWrite: boolean;
  threadId: ThreadId;
}) {
  return (
    <div className="mb-2 grid gap-1.5 rounded-lg border bg-card p-3">
      <Requests
        environmentId={environmentId}
        queue={queue}
        canWrite={canWrite}
        threadId={threadId}
      />
    </div>
  );
}
