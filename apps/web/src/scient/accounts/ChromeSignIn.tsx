import { msg, T, useGT, useMessages, Var } from "gt-react";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { GOOGLE_SITE } from "@t3tools/contracts/scient/accounts";
import type { DesktopChromeSignInResult } from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { accountSite } from "@t3tools/shared/scientBrowserSite";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";

import {
  beginAccountBrowserObservation,
  browserPlatform,
  chromiumBrowserName,
  GOOGLE_ACCOUNT_SITE,
  type AccountBrowserEvents,
} from "../analytics/accountBrowserAnalytics";
import { checkGoogle, missingGoogleAddresses } from "./googleRecovery";
import { noteGoogleCopy } from "./googleCopyObservation";
import { recordImportedSessions } from "./importedSessions";
import { chromeSignInIntoMain } from "./mainFill";
import { randomUUID } from "~/lib/utils";

const GOOGLE_SIGN_IN_URL = "https://accounts.google.com/";
/** A button label, resolved where it is shown. */
export const CHROME_WINDOW_ACTION = msg("Sign in in a Chrome window");

type WindowEvent = AccountBrowserEvents["accounts.browser_window"];

const isGoogle = (site: string) => site === GOOGLE_SITE || site.endsWith(`.${GOOGLE_SITE}`);

/** The copy as the person should read it: what was copied, what wasn't, and Google's answer. */
function copyReport(result: Extract<DesktopChromeSignInResult, { outcome: "copied" }>) {
  const units = result.main?.units ?? [{ sites: result.sites, outcome: "copied" as const }];
  const sitesWith = (keep: (outcome: string) => boolean) =>
    units.filter(({ outcome }) => keep(outcome)).flatMap(({ sites }) => sites);
  return {
    copied: sitesWith((outcome) => outcome === "copied" || outcome === "same"),
    held: sitesWith((outcome) => outcome === "conflict"),
    missed: sitesWith((outcome) => !["copied", "same", "conflict"].includes(outcome)),
    google: result.google,
  };
}

/** One observation per run, in fixed codes and the host of the site it signed in to. */
function windowEvent(
  result: DesktopChromeSignInResult,
  purpose: WindowEvent["purpose"],
  url: string,
): WindowEvent {
  const browser = chromiumBrowserName("browser" in result ? result.browser : undefined);
  const site = purpose === "google" ? GOOGLE_ACCOUNT_SITE : accountSite(url);
  const common = { browser, purpose, ...(site === undefined ? {} : { site }) };
  if (result.outcome !== "copied")
    return {
      ...common,
      variant: result.outcome === "no-browser" ? "no_browser" : result.outcome,
      google: "none",
    };
  const { held, missed, google } = copyReport(result);
  return {
    ...common,
    variant: held.length > 0 || missed.length > 0 ? "partial" : "copied",
    google: google ?? "none",
  };
}

/** What the person learns once the window has closed. */
function report(result: DesktopChromeSignInResult, into: string, m: MessageResolver) {
  const browser = "browser" in result ? result.browser : undefined;
  if (result.outcome === "copied") {
    const { copied, held, missed, google } = copyReport(result);
    const others = copied.filter((site) => !isGoogle(site));
    const alsoCopied =
      others.length > 0 ? m(msg`Also copied: ${{ sites: others.join(", ") }}.`) : undefined;
    if (held.length > 0)
      toastManager.add({
        type: "info",
        title: m(msg`${{ into }} already holds a sign-in for ${{ sites: held.join(", ") }}`),
        description: m(msg`Sign out of it in ${{ into }}, then sign in again.`),
      });
    else if (missed.length > 0)
      toastManager.add({
        type: "error",
        title: m(
          msg`Couldn't bring the sign-in for ${{ sites: missed.join(", ") }} into ${{ into }}`,
        ),
        ...(copied.length > 0
          ? { description: m(msg`Copied: ${{ sites: copied.join(", ") }}.`) }
          : {}),
      });
    else if (google === "rejected")
      toastManager.add({
        type: "error",
        title: m(msg("Google didn't accept the copied sign-in")),
        description: `${m(
          msg`Google turned down the copy in ${{ into }}. Using Google in your own browser is the reliable way.`,
        )}${alsoCopied ? ` ${alsoCopied}` : ""}`,
      });
    else if (google === "accepted")
      toastManager.add({
        type: "success",
        title: m(msg`Google accepted the sign-in in ${{ into }}`),
        ...(alsoCopied ? { description: alsoCopied } : {}),
      });
    else if (google === "unknown")
      toastManager.add({
        type: "info",
        title: m(msg`Copied the sign-in into ${{ into }}, but couldn't check it with Google`),
        ...(alsoCopied ? { description: alsoCopied } : {}),
      });
    else
      toastManager.add({
        type: "success",
        title: m(msg`Copied the sign-in for ${{ sites: copied.join(", ") }} into ${{ into }}`),
      });
  } else if (result.outcome === "nothing")
    toastManager.add({
      type: "info",
      title: browser
        ? m(msg`No sign-in found in the ${{ browser }} window`)
        : m(msg("No sign-in found in the browser window")),
    });
  else if (result.outcome === "no-browser")
    toastManager.add({
      type: "info",
      title: m(msg("Signing in this way needs Chrome or Edge on this computer")),
    });
  else if (result.outcome === "busy")
    toastManager.add({ type: "info", title: m(msg("A sign-in window is already open")) });
  else if (result.outcome === "failed")
    toastManager.add({
      type: "error",
      title: m(msg`Couldn't bring the sign-in into ${{ into }}`),
    });
}

/**
 * Sites that refuse Scient's browser, Google first: the person signs in in a small window of their
 * own Chrome (or Edge…), on a profile Scient owns, and the sign-in comes into a Scient profile.
 */
export function useChromeSignIn(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const accounts = window.desktopBridge?.accounts;
  const [open, setOpen] = useState<{
    readonly browser: string;
    readonly canQuit: boolean;
    readonly into: string;
    readonly purpose: WindowEvent["purpose"];
    /**
     * After Done, Cancel still stops a browser that doesn't quit, or a copy not yet written;
     * `committed` once the copy is past that point, when only its result is left to wait for.
     */
    readonly phase: "signing-in" | "finishing" | "cancelling" | "committed";
    /** Names this sign-in to the desktop, before it has even started there. */
    readonly attemptId: string;
  } | null>(null);
  const end = (keep: boolean) => {
    if (!open) return;
    // Cancel closes the card at once; the window is stopped meanwhile, wherever it opened.
    setOpen((current) => (!keep ? null : current ? { ...current, phase: "finishing" } : current));
    void accounts
      ?.endChromeSignIn?.(keep, open.attemptId)
      .then((ended) => {
        // A Cancel refused: the copy was already being written; its notice says how it ended.
        if (!keep && ended === false) return;
      })
      .catch(() => undefined);
  };
  const start = async (
    profile: {
      readonly id: string;
      readonly name: string;
      readonly expectedGoogle?: readonly string[];
    },
    url = GOOGLE_SIGN_IN_URL,
    purpose: WindowEvent["purpose"] = "google",
    onCopied?: () => void,
  ) => {
    if (!accounts?.chromeSignIn || open) return;
    const observation = beginAccountBrowserObservation(environmentId);
    const browser = await accounts.chromeSignInBrowser?.().catch(() => null);
    if (!browser) {
      const result = { outcome: "no-browser" } as const;
      observation.record("accounts.browser_window", windowEvent(result, purpose, url));
      report(result, profile.name, m);
      return;
    }
    const attemptId = randomUUID();
    setOpen({
      browser: browser.name,
      canQuit: browser.canQuit,
      into: profile.name,
      purpose,
      phase: "signing-in",
      attemptId,
    });
    const result: DesktopChromeSignInResult = await (
      profile.id === DEFAULT_BROWSER_PROFILE_ID
        ? chromeSignInIntoMain(environmentId, url, attemptId)
        : accounts.chromeSignIn({ environmentId, profileId: profile.id, url, attemptId })
    ).catch(() => ({ outcome: "failed" }) as const);
    observation.record("accounts.browser_window", windowEvent(result, purpose, url));
    // Google's cookies went in over no session it accepted: follow how long it accepts them.
    if (result.outcome === "copied" && result.google !== undefined && !result.googleHeldBefore)
      noteGoogleCopy(environmentId, profile.id, "browser_window", observation);
    if (result.outcome === "copied" && profile.id !== DEFAULT_BROWSER_PROFILE_ID)
      await recordImportedSessions(environmentId, profile.id, `${result.browser} window`, {
        fillMain: !profile.expectedGoogle?.length,
      });
    // Only this attempt's card: a newer one, opened after a Cancel, stays.
    setOpen((current) => (current?.attemptId === attemptId ? null : current));
    // Google and every row look again at what the window brought.
    window.dispatchEvent(new Event("scient-accounts-session-changed"));
    if (
      result.outcome === "copied" &&
      profile.expectedGoogle?.length &&
      (result.google === "accepted" || result.google === undefined)
    ) {
      const missing = missingGoogleAddresses(
        profile.expectedGoogle,
        await checkGoogle(profile.id, environmentId),
      );
      if (!missing || missing.length) {
        const { held, missed } = copyReport(result);
        if (held.length || missed.length) report(result, profile.name, m);
        toastManager.add({
          type: "info",
          title: gt`Couldn’t confirm all Google sign-ins`,
          description: (missing ?? profile.expectedGoogle).join(", "),
        });
        onCopied?.();
        return;
      }
    }
    report(result, profile.name, m);
    if (result.outcome === "copied") onCopied?.();
  };
  // Round 6m: back in Scient with the window open, Done is focused, so Enter finishes it.
  const doneRef = useRef<HTMLButtonElement>(null);
  const waiting = open?.canQuit === true && open.phase === "signing-in";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follows the window's own focus, which no React state holds.
  useEffect(() => {
    if (!waiting) return;
    const back = () => doneRef.current?.focus();
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [waiting]);
  const dialog = open ? (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && open.phase !== "cancelling" && open.phase !== "committed") end(false);
      }}
    >
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <DialogTitle>
            <T>
              Sign in in <Var>{open.browser}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            {open.canQuit
              ? gt`Sign in in the ${{ browser: open.browser }} window, then click Done. ${{ into: open.into }} gets a copy of the sign-in and the window closes.`
              : gt`Sign in in the ${{ browser: open.browser }} window, then close it. ${{ into: open.into }} gets a copy of the sign-in.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="list-disc space-y-1 ps-4 text-muted-foreground text-sm">
            {open.purpose === "google" ? (
              <li>
                <T>
                  If{" "}
                  <Var>{browserPlatform() === "windows" ? "Windows Security" : open.browser}</Var>{" "}
                  asks for a passkey you don't have, cancel it, then choose Try another way on
                  Google's page.
                </T>
              </li>
            ) : null}
            <li>
              <T>
                The window keeps its own sign-ins for <Var>{open.into}</Var>, apart from your{" "}
                <Var>{open.browser}</Var> profiles.
              </T>
            </li>
          </ul>
        </DialogPanel>
        <DialogFooter>
          {!open.canQuit && open.phase === "committed" ? (
            // Without Done (Linux), the copy going ahead needs its own words.
            <p className="me-auto self-center text-muted-foreground text-sm">
              {gt`Bringing it into ${{ into: open.into }}…`}
            </p>
          ) : null}
          <Button
            variant="outline"
            disabled={open.phase === "cancelling" || open.phase === "committed"}
            onClick={() => end(false)}
          >
            <T>Cancel</T>
          </Button>
          {open.canQuit ? (
            <Button
              ref={doneRef}
              data-slot="dialog-action"
              disabled={open.phase !== "signing-in"}
              onClick={() => end(true)}
            >
              {open.phase === "finishing" || open.phase === "committed"
                ? gt`Bringing it into ${{ into: open.into }}…`
                : gt`Done`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  ) : null;
  return {
    available: !!accounts?.chromeSignIn,
    start: (
      profile: {
        readonly id: string;
        readonly name: string;
        readonly expectedGoogle?: readonly string[];
      },
      url?: string,
      purpose?: WindowEvent["purpose"],
      /** Called once the sign-in is in the profile, such as to show the page signed in. */
      onCopied?: () => void,
    ) => void start(profile, url, purpose, onCopied),
    dialog,
  };
}
