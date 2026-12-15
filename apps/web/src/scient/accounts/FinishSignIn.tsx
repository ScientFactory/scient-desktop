import { useAtomValue } from "@effect/atom-react";
import { AuthPreviewOperateScope, type EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { ChevronRightIcon, LockKeyholeIcon, MonitorIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import { ServerBrowserSurface } from "~/browser/ServerBrowserSurface";
import { Button } from "~/components/ui/button";
import { StandalonePage, StandalonePageHeader } from "~/components/ui/standalone-page";
import { useClientSettings } from "~/hooks/useSettings";
import { isHostedStaticApp } from "~/hostedPairing";
import {
  initialSignInRequest,
  watchFinishSignInLinks,
  type SignInRequest,
} from "~/lib/finishSignInLink";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatShortTimestamp } from "~/timestampFormat";
import { accountsState } from "./accountsState";
import { reviewSignIn, type SignInView } from "./finishSignInSession";

const accessPermissions = environmentAtomList(
  "sign-in-viewer",
  accountsState.accessHandoff.permissionAtom,
);

type Computer = { environmentId: EnvironmentId; label: string };
type Session = ReturnType<typeof reviewSignIn> & Computer;

export function FinishSignIn() {
  const [request, setRequest] = useState(() => (isHostedStaticApp() ? initialSignInRequest : null));
  const run = useAtomCommand(accountsState.accessHandoff, {
    reportFailure: false,
    reportDefect: false,
  });
  const { environments, isReady } = useEnvironments();
  const connected = environments.filter(({ connection }) => connection.phase === "connected");
  const allowed = useAtomValue(
    accessPermissions(environmentIdsKey(connected.map(({ environmentId }) => environmentId))),
  );
  const preview = useEnvironmentsWithScope(connected, AuthPreviewOperateScope);
  const computers = connected.filter(
    ({ environmentId }, index) => allowed[index] && preview.has(environmentId),
  );
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<SignInView | null>(null);
  const online = computers.some(({ environmentId }) => environmentId === session?.environmentId);
  const clock = useClientSettings((settings) => settings.timestampFormat);

  function cancel() {
    session?.close();
    setSession(null);
    setView(null);
  }

  const receive = useEffectEvent((next: SignInRequest | null) => {
    cancel();
    setRequest(() => (isHostedStaticApp() ? next : null));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the bootstrap link and handle later fragments opened in this tab
  useLayoutEffect(() => watchFinishSignInLinks((next) => receive(next)), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- suspend the private viewer when its authenticated connection goes away
  useLayoutEffect(() => session?.setConnected(online), [session, online]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release the claim and its timers when the page closes
  useEffect(() => {
    if (!session) return;
    window.addEventListener("pagehide", session.stop);
    return () => {
      window.removeEventListener("pagehide", session.stop);
      session.close();
    };
  }, [session]);

  function review({ environmentId, label }: Computer) {
    if (!request) return;
    session?.close();
    const viewer = reviewSignIn(async (action) => {
      const result = await run({ environmentId, input: request(action) });
      return result._tag === "Success" ? result.value : null;
    }, setView);
    setSession({ ...viewer, environmentId, label });
  }

  if (session && view?.kind === "viewing" && online) {
    const { site, profileName, threadId, tabId } = view.details;
    return (
      <main className="flex h-full flex-col bg-background pr-safe pb-safe pl-safe text-foreground">
        <header className="flex items-center gap-3 border-b px-3 py-2">
          <LockKeyholeIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <h1 className="text-sm font-medium wrap-anywhere">
              <bdi dir="ltr">{site}</bdi>
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              <bdi>{session.label}</bdi> · <bdi>{profileName}</bdi>
            </p>
          </div>
          <Button variant="outline" size="lg" onClick={session.stop}>
            <T>Stop viewing</T>
          </Button>
        </header>
        <ServerBrowserSurface
          environmentId={session.environmentId}
          threadId={threadId}
          tabId={tabId}
          privateSignIn={view.details.viewerKey}
          visible
          controlPosition="bottom"
          className="min-h-0 flex-1"
        />
      </main>
    );
  }

  const title = <T>Finish signing in</T>;
  const help = (
    <T>
      Open the latest link on a device connected to Scient, or finish signing in on your computer.
    </T>
  );
  if (view?.kind === "stopped" || view?.kind === "ended") {
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={view.kind === "stopped" ? <T>You stopped viewing</T> : <T>Session ended</T>}
          description={<T>Return to Scient to check whether the sign-in finished.</T>}
        />
      </StandalonePage>
    );
  }
  if (session && view && "details" in view) {
    const { site, profileName, expiresAt } = view.details;
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={<T>Review sign-in</T>}
          description={
            view.kind === "busy" ? (
              <T>This sign-in is open on another device.</T>
            ) : (
              <T>Open the page only if you recognize this request.</T>
            )
          }
        />
        <dl className="mt-5 grid grid-cols-[fit-content(48%)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm text-muted-foreground">
          <dt className="col-span-2 sm:col-span-1">
            <T>Site</T>
          </dt>
          <dd className="col-span-2 font-medium wrap-anywhere text-foreground max-sm:-mt-1 max-sm:mb-2 max-sm:text-base sm:col-span-1">
            <bdi dir="ltr">{site}</bdi>
          </dd>
          <dt>
            <T>Computer</T>
          </dt>
          <dd className="wrap-anywhere text-foreground">
            <bdi>{session.label}</bdi>
          </dd>
          <dt>
            <T>Browser profile</T>
          </dt>
          <dd className="wrap-anywhere text-foreground">
            <bdi>{profileName}</bdi>
          </dd>
          <dt>
            <T>Expires</T>
          </dt>
          <dd className="text-foreground">
            <time dateTime={expiresAt}>{formatShortTimestamp(expiresAt, clock)}</time>
          </dd>
        </dl>
        <div className="mt-6 grid grid-cols-1 gap-2 sm:flex sm:flex-row-reverse">
          {view.kind === "busy" ? (
            <Button size="lg" disabled={!online} onClick={() => review(session)}>
              <T>Try again</T>
            </Button>
          ) : (
            <Button
              size="multiline"
              disabled={!online || view.kind === "opening"}
              onClick={() => void session.open()}
            >
              {!online ? (
                <T>Reconnecting…</T>
              ) : view.kind === "opening" ? (
                <T>Opening…</T>
              ) : (
                <T>Open sign-in page</T>
              )}
            </Button>
          )}
          <Button variant="ghost" size="lg" onClick={cancel}>
            <T>Cancel</T>
          </Button>
        </div>
      </StandalonePage>
    );
  }

  if (session && (view?.kind === "reconnecting" || view?.kind === "viewing")) {
    return (
      <StandalonePage>
        <StandalonePageHeader title={title} description={<T>Reconnecting…</T>} />
        <div className="mt-5 grid">
          <Button variant="outline" size="lg" onClick={session.stop}>
            <T>Stop viewing</T>
          </Button>
        </div>
      </StandalonePage>
    );
  }

  const checking = view?.kind === "checking";
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={view?.kind === "unavailable" ? <T>Sign-in unavailable</T> : title}
        description={
          !request || view?.kind === "unavailable" ? (
            help
          ) : !isReady || checking ? (
            <T>Checking…</T>
          ) : computers.length === 0 ? (
            help
          ) : (
            <T>Choose the computer running your task to review the sign-in.</T>
          )
        }
      />
      {request && computers.length > 0 && (
        <div className="mt-5 grid gap-2">
          {computers.map((computer) => (
            <Button
              key={computer.environmentId}
              size="multiline"
              variant="outline"
              disabled={checking}
              onClick={() => review(computer)}
            >
              <MonitorIcon aria-hidden />
              <span className="min-w-0 flex-1 py-1 text-start wrap-anywhere">
                <bdi>{computer.label}</bdi>
              </span>
              <T>Review</T>
              <ChevronRightIcon aria-hidden className="rtl:rotate-180" />
            </Button>
          ))}
        </div>
      )}
    </StandalonePage>
  );
}
