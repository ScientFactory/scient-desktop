import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, Var } from "gt-react";
import { useLayoutEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { StandalonePage, StandalonePageHeader } from "~/components/ui/standalone-page";
import { SignInDetails, SignInViewer } from "./SignInPage";
import { watchGuestSignIn, type GuestView } from "./guestSignInSession";

export function GuestSignIn() {
  const [view, setView] = useState<GuestView>({ kind: "checking" });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume the scrubbed link and release the viewer on navigation.
  useLayoutEffect(() => watchGuestSignIn(setView), []);

  if (view.kind === "viewing") {
    const isNew = view.details.kind === "new";
    return (
      <SignInViewer
        site={view.details.site}
        computer={view.details.computer}
        environmentId={EnvironmentId.make("sign-in-guest")}
        guestSignIn
        claim={view.claim}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="lg" onClick={view.cancel}>
            {isNew ? <T>Cancel</T> : <T>Stop viewing</T>}
          </Button>
          {isNew && (
            <Button size="lg" onClick={view.finish}>
              <T>Finish</T>
            </Button>
          )}
        </div>
      </SignInViewer>
    );
  }

  if ("details" in view) {
    const { site, computer, expiresAt, kind } = view.details;
    const approval = view.kind === "approval";
    return (
      <StandalonePage>
        <StandalonePageHeader
          title={approval ? <T>Approve this browser</T> : <T>Review sign-in</T>}
          description={
            approval ? (
              kind === "whatsapp" ? (
                <T>
                  In WhatsApp, reply directly to the original invitation in Message Yourself with
                  this command. You can also approve the code on the requesting computer.
                </T>
              ) : (
                <T>Enter this code in Scient on the computer that requested the sign-in.</T>
              )
            ) : (
              <T>Continue only if you recognize the site and trust this computer.</T>
            )
          }
        />
        {approval && (
          <p
            role="status"
            className="mt-5 text-center font-mono text-lg font-medium wrap-anywhere select-all"
          >
            <bdi dir="ltr">{kind === "whatsapp" ? `/approve ${view.code}` : view.code}</bdi>
          </p>
        )}
        <SignInDetails site={site} computer={computer} expiresAt={expiresAt} />
        {!approval && (
          <p className="mt-5 text-sm wrap-anywhere">
            {kind === "new" ? (
              <T>
                This opens a separate browser profile. After signing in, choose Finish to let Scient
                keep this sign-in on{" "}
                <bdi>
                  <Var>{computer}</Var>
                </bdi>{" "}
                for later use. Choose Cancel to discard it.
              </T>
            ) : (
              <T>
                You’ll control a sign-in page on{" "}
                <bdi>
                  <Var>{computer}</Var>
                </bdi>
                . That computer can keep using the account after you sign in.
              </T>
            )}
          </p>
        )}
        <div className="mt-6 grid grid-cols-1 gap-2">
          {!approval && (
            <Button size="multiline" disabled={view.kind === "opening"} onClick={view.open}>
              {view.kind === "opening" ? (
                <T>Opening…</T>
              ) : kind === "new" ? (
                <T>Agree and open sign-in page</T>
              ) : (
                <T>Open sign-in page</T>
              )}
            </Button>
          )}
          {kind !== "new" && view.kind !== "opening" && (
            <Button size="multiline" variant="link" onClick={view.connected}>
              <T>Use an already connected browser</T>
            </Button>
          )}
          <Button variant="ghost" size="lg" onClick={view.cancel}>
            <T>Cancel</T>
          </Button>
        </div>
      </StandalonePage>
    );
  }

  return (
    <StandalonePage>
      {view.kind === "busy" ? (
        <>
          <StandalonePageHeader
            title={<T>Finish signing in</T>}
            description={<T>This sign-in is open on another device.</T>}
          />
          <div className="mt-5 grid">
            <Button size="lg" onClick={view.retry}>
              <T>Try again</T>
            </Button>
          </div>
        </>
      ) : view.kind === "checking" || view.kind === "finishing" ? (
        <StandalonePageHeader
          title={<T>Finish signing in</T>}
          description={view.kind === "checking" ? <T>Checking…</T> : <T>Saving sign-in…</T>}
        />
      ) : view.kind === "finished" || view.kind === "cancelled" ? (
        <StandalonePageHeader
          title={view.kind === "finished" ? <T>Sign-in saved</T> : <T>You stopped viewing</T>}
          description={<T>You can close this page.</T>}
        />
      ) : (
        <StandalonePageHeader
          title={view.kind === "unavailable" ? <T>Sign-in unavailable</T> : <T>Session ended</T>}
          description={
            view.kind === "unconfirmed" ? (
              <T>Check the requesting computer to see whether the sign-in was saved.</T>
            ) : (
              <T>Return to Scient to check the sign-in or request a new link.</T>
            )
          }
        />
      )}
    </StandalonePage>
  );
}
