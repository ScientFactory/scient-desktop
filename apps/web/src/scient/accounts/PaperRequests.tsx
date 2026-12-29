import { msg, T, useGT, useMessages, plural, part, type Msg } from "gt-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  PaperItem,
  PaperQueueSummary,
  PaperRequest,
} from "@t3tools/contracts/scient/accounts";
import { useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useState, useEffect } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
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
import type { MessageResolver } from "~/i18n/messages";

function requestLine(request: PaperRequest, resolve: MessageResolver) {
  const site = request.site?.replace(/^www\./iu, "");
  switch (request.kind) {
    case "university":
      return resolve(msg("University access needed"));
    case "sign-in":
      return site ? resolve(msg`Sign in to ${{ site }}`) : resolve(msg("Sign-in needed"));
    case "check":
      return site
        ? resolve(msg`${{ site }} requires verification`)
        : resolve(msg("Publisher verification needed"));
    case "terms":
      return site
        ? resolve(msg`Review terms from ${{ site }}`)
        : resolve(msg("Review publisher terms"));
    case "access":
      return site
        ? resolve(msg`An agent needs access to ${{ site }}`)
        : resolve(msg("An agent needs browser access"));
  }
}

const paperName = (item: PaperItem) =>
  item.title?.trim() || item.doi || (item.url && URL.parse(item.url)?.hostname);

const ACTION_LABELS: Readonly<Record<PaperRequest["kind"], string | Msg>> = {
  university: msg("Connect your university"),
  "sign-in": msg("Sign in"),
  check: msg("Verify"),
  terms: msg("Review terms"),
  access: msg("Turn on for agents"),
};

/** One line per thing only the user can do; acting on it releases every paper waiting on it. */
export function PaperActions({
  environmentId,
  queue,
  papers,
  canWrite,
  threadId,
}: {
  environmentId: EnvironmentId;
  queue: PaperQueueSummary;
  papers?: readonly PaperItem[] | undefined;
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
    if (request.kind === "access" && !request.accountId) return gt`Open settings`;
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
      {queue.requests.map((request) => {
        const { kind, accountId, site, profileId, tabId, count } = request;
        const waiting = papers?.filter(
          ({ state, needed }) =>
            state === "needs-you" &&
            needed?.kind === kind &&
            needed.accountId === accountId &&
            needed.site === site &&
            needed.profileId === profileId &&
            (!tabId || needed.tabId === tabId),
        );
        const matching = waiting?.length === count ? waiting : undefined;
        const amount = gt`${plural({ count }, { one: part`${{ count }} paper waiting`, other: part`${{ count }} papers waiting` })}`;
        return (
          <div
            key={JSON.stringify([kind, accountId, site, profileId, tabId])}
            className="flex flex-wrap items-center gap-2"
          >
            <div className="min-w-0 flex-1 basis-36">
              <div className="text-sm font-medium">{requestLine(request, messages)}</div>
              {matching && count > 1 ? (
                <details className="text-xs text-muted-foreground">
                  <summary className="cursor-pointer">{amount}</summary>
                  <ul className="max-h-36 overflow-y-auto">
                    {matching.map((item) => (
                      <li key={item.itemId}>{paperName(item)}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                <div className="text-xs text-muted-foreground">
                  {(matching?.[0] && paperName(matching[0])) || amount}
                </div>
              )}
            </div>
            <Button
              size="xs"
              variant="outline"
              disabled={!canWrite || working(requestedRow(request))}
              onClick={() => act(request)}
            >
              {label(request)}
            </Button>
          </div>
        );
      })}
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
  papers,
  canWrite,
  onDismiss,
  reload,
  readFailed,
}: {
  environmentId: EnvironmentId;
  root: string;
  count: number;
  papers: readonly PaperItem[] | undefined;
  canWrite: boolean;
  onDismiss: () => void;
  reload: () => Promise<boolean>;
  readFailed: boolean;
}) {
  const resume = useAccountCommand(accountsState.continuePapers, environmentId);
  const kept = speaksUniversityProtocol(useAccounts(environmentId).data);
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const items = papers?.filter(
    (item) => !item.dismissed && (item.state === "no-access" || item.state === "not-found"),
  );
  return (
    <>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 text-sm text-muted-foreground">
          {gt`${plural({ count }, { one: part`${{ count }} paper couldn't be reached.`, other: part`${{ count }} papers couldn't be reached.` })}`}
        </span>
        {readFailed || (count > 1 && !expanded) ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={async () => {
              if (items || (await reload())) setExpanded(true);
            }}
          >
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
      {(count === 1 || expanded) &&
        items?.map((item) => (
          <div key={item.itemId} className="text-xs text-muted-foreground">
            <span className="text-foreground">{paperName(item)}</span>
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
  const list = useStableCallback(useAccountCommand(accountsState.listPapers, environmentId));
  const [details, setDetails] = useState<{ key: string; items?: readonly PaperItem[] }>();
  // Keep titles in the open project's Activity dialog, outside the shared accounts snapshot.
  const key =
    queue && (failed || queue.requests.length)
      ? JSON.stringify([environmentId, root, failed, queue.requests])
      : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the project's paper list when the server reports a new wait or failure.
  useEffect(() => {
    if (!key) return;
    let current = true;
    void list({ root }, { quiet: true }).then((result) => {
      if (current) setDetails(result.ok ? { key, items: result.value } : { key });
    });
    return () => {
      current = false;
    };
  }, [key, list, root]);
  if (!queue || (queue.waiting === 0 && queue.requests.length === 0 && failed === 0)) return null;
  const papers = details?.key === key ? details?.items : undefined;
  const waiting = queue.waiting;
  const saved = queue.saved;
  return (
    <div className="grid gap-2">
      {waiting > 0 ? (
        <div className="text-xs text-muted-foreground">
          {gt`${plural({ count: waiting }, { one: part`${{ waiting }} paper in progress`, other: part`${{ waiting }} papers in progress` })}`}
          {saved > 0 ? ` · ${gt`${{ saved }} saved`}` : null}
          {queue.paused.length > 0 ? (
            <div>{gt`${{ sites: queue.paused.map((item) => item.site).join(", ") }} asked Scient to slow down`}</div>
          ) : null}
        </div>
      ) : null}
      <PaperActions
        papers={papers}
        environmentId={environmentId}
        queue={queue}
        canWrite={canWrite}
        threadId={threadId}
      />
      {failed > 0 ? (
        <UnreachedPapers
          papers={papers}
          environmentId={environmentId}
          root={root}
          count={failed}
          canWrite={canWrite}
          readFailed={details !== undefined && details.key === key && !details.items}
          reload={async () => {
            if (!key) return false;
            const result = await list({ root });
            if (result.ok) setDetails({ key, items: result.value });
            return result.ok;
          }}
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
      <PaperActions
        environmentId={environmentId}
        queue={queue}
        canWrite={canWrite}
        threadId={threadId}
      />
    </div>
  );
}
