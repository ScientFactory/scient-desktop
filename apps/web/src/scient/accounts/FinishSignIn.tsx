import { useAtomValue } from "@effect/atom-react";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T } from "gt-react";
import { ChevronRightIcon, MonitorIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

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
import { GuestSignIn } from "./GuestSignIn";
import { SignInDetails, SignInViewer } from "./SignInPage";
import { accountsState } from "./accountsState";
import { reviewSignIn, type SignInView } from "./finishSignInSession";

const accessPermissions = environmentAtomList(
  "sign-in-viewer",
  accountsState.accessHandoff.permissionAtom,
);

type Computer = { environmentId: EnvironmentId; label: string };
type Session = ReturnType<typeof reviewSignIn> & Computer;

export function FinishSignIn() {
  return isHostedStaticApp() ? <HostedSignIn /> : <GuestSignIn />;
}

function HostedSignIn() {
  const [request, setRequest] = useState(() => initialSignInRequest);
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
    setRequest(() => next);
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
    const { site, profileName } = view.details;
    return (
      <SignInViewer
        site={site}
        computer={session.label}
        profileName={profileName}
        environmentId={session.environmentId}
        claim={view.details}
      >
        <Button variant="outline" size="lg" onClick={session.stop}>
          <T>Stop viewing</T>
        </Button>
      </SignInViewer>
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
        <SignInDetails
          site={site}
          computer={session.label}
          profileName={profileName}
          expiresAt={expiresAt}
          clock={clock}
        />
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
