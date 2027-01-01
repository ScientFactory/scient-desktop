import { T, useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useOnboardingSignInQueue } from "./useOnboardingSignInQueue";
import type { ProviderSignInKey } from "../providerConnection/providerSignInRequests";
import type { GettingStartedProviderChoice } from "./ScientGettingStartedView";
import {
  bindOnboardingSignIn,
  type OnboardingSignIn,
} from "../providerConnection/onboardingSignIn";

type Browsers = {
  readonly defaultChrome: boolean;
  readonly profiles: ReadonlyArray<{ readonly directory: string; readonly name: string }>;
};
type Attempt = ProviderSignInKey & {
  readonly requestId: string | null;
  readonly hasDesktopReturn?: boolean;
};

export function useOnboardingBrowser(
  environmentId: EnvironmentId,
  choices: ReadonlyArray<GettingStartedProviderChoice>,
  dialog: ProviderSignInKey["instanceId"] | undefined,
  onConnected: (instanceId: ProviderSignInKey["instanceId"]) => void,
) {
  const gt = useGT();
  const [browsers, setBrowsers] = useState<Browsers | null>(null);
  const [picked, setPicked] = useState<string>();
  const [attempts, setAttempts] = useState<readonly Attempt[]>([]);
  const continued = useRef<Attempt | null>(null);
  const track = (attempt: Attempt) =>
    setAttempts((previous) => [
      ...previous.filter((item) => item.instanceId !== attempt.instanceId),
      attempt,
    ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discover available local Chrome profiles through the desktop bridge
  useEffect(() => {
    let active = true;
    void window.desktopBridge
      ?.providerSignInBrowsers?.()
      .then((value) => {
        if (active) setBrowsers(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const selected = picked ?? (browsers?.defaultChrome ? "chrome" : "system");
  const verified = attempts.find((attempt) => {
    if (attempt.environmentId !== environmentId) return false;
    const match = choices.find((choice) => choice.entry?.instanceId === attempt.instanceId);
    if (!match?.ready) return false;
    const connection = match.entry?.snapshot.connection;
    return (
      attempt.requestId === null ||
      [connection?.operation, connection?.accountOperation].some(
        (op) => op?.signInRequestId === attempt.requestId && op.status === "connected",
      )
    );
  });
  const queue = useOnboardingSignInQueue(environmentId, choices, dialog, verified !== undefined);
  const context: OnboardingSignIn = {
    beginLaunch: queue.beginLaunch,
    hasOtherLogin: queue.hasOtherLogin,
    usesSystemBrowser:
      selected === "system" || (selected === "chrome" && browsers?.defaultChrome === true),
    chromeProfile: selected === "system" ? undefined : selected === "chrome" ? null : selected,
    requested: (key, requestId, hasDesktopReturn = false) =>
      track({ ...key, requestId, hasDesktopReturn }),
    installed: (key) => track({ ...key, requestId: null }),
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep external sign-in toast actions in sync with this step until it unmounts
  useLayoutEffect(() => {
    const unbind = attempts.flatMap(({ requestId }) =>
      requestId ? [bindOnboardingSignIn(requestId, context)] : [],
    );
    return () => {
      for (const remove of unbind) remove();
    };
  }, [attempts, context]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- return focus only for a verified sign-in started in this window.
  useEffect(() => {
    if (!verified || continued.current === verified) return;
    continued.current = verified;
    setAttempts((previous) => previous.filter((attempt) => attempt !== verified));
    // The return listener can also finish after this step has unmounted.
    // A user may have explicitly started a second login. Leave that browser in front.
    if (!verified.hasDesktopReturn && !queue.hasOtherLogin(verified.instanceId))
      void window.desktopBridge?.revealWindow?.().catch(() => {});
    onConnected(verified.instanceId);
  }, [verified, onConnected, queue]);
  const control =
    browsers && (browsers.profiles.length > 1 || !browsers.defaultChrome) ? (
      <div className="mt-2 mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-52">
          <div className="text-sm font-medium">
            <T>Sign-in browser</T>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <T>Optional. Switch profiles to use another account.</T>
          </p>
        </div>
        <div className="w-full min-w-0 sm:w-48">
          <Select
            value={selected}
            onValueChange={(value) => {
              if (value !== null) setPicked(value);
            }}
          >
            <SelectTrigger aria-label={gt`Sign-in browser`} size="sm">
              <SelectValue>
                {selected === "system"
                  ? gt`Default browser`
                  : selected === "chrome"
                    ? "Chrome"
                    : "Chrome · " + browsers.profiles.find((p) => p.directory === selected)?.name}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value="system">
                <T>Default browser</T>
              </SelectItem>
              <SelectItem value="chrome">Chrome</SelectItem>
              {browsers.profiles.length > 1
                ? browsers.profiles.map((p) => (
                    <SelectItem key={p.directory} value={p.directory}>
                      Chrome · {p.name}
                      {browsers.profiles.some((q) => q !== p && q.name === p.name)
                        ? " (" + p.directory + ")"
                        : ""}
                    </SelectItem>
                  ))
                : null}
            </SelectPopup>
          </Select>
        </div>
      </div>
    ) : null;
  return { context, control, queue };
}
