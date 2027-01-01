import { msg, useMessages } from "gt-react";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useEnvironmentProviders, useEnvironments } from "../../state/environments";
import { isConnectionTargetOnThisDevice } from "./environmentLocality";
import { OnboardingSignInContext, onboardingForRequest } from "./onboardingSignIn";
import { providerConnectionInputNeeded } from "./providerConnectionPresentation";
import {
  hasOpenedProviderSignInPage,
  hasProviderSignInSurface,
  useProviderSignInSurface,
} from "./providerSignInOpenings";
import { holdsSignInRequest, useProviderSignInChanges } from "./providerSignInRequests";

const ProviderConnectionDialog = lazy(() =>
  import("./ProviderConnectionDialog").then((module) => ({
    default: module.ProviderConnectionDialog,
  })),
);

interface DialogTarget {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}

const providerName = (provider: ServerProvider) =>
  provider.displayName?.trim() ||
  PROVIDER_DISPLAY_NAMES[provider.driver] ||
  String(provider.driver);

/** Stands in for the setup dialog while it loads, so the reminder it replaced doesn't return. */
function LoadingSetupDialog({ environmentId, instanceId }: DialogTarget) {
  useProviderSignInSurface({ environmentId, instanceId });
  return null;
}

/**
 * A sign-in this window started can wait for a code after its setup view closed, or start from
 * a row that never showed one. While no view of the instance is on screen, a toast says so and
 * opens the instance's setup dialog, where the code is shown or pasted.
 */
export function ProviderSignInInputReminder() {
  const providersByEnvironment = useEnvironmentProviders();
  const { environments } = useEnvironments();
  // Setup views and page openings live outside React; this re-renders when they change.
  useProviderSignInChanges();
  const [dialog, setDialog] = useState<DialogTarget | null>(null);
  const shown = useRef<{ readonly toastId: string; readonly key: string } | null>(null);
  const dismissed = useRef(new Set<string>());
  const m = useMessages();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors waiting sign-ins into the imperative toast after each render
  useEffect(() => {
    const close = () => {
      if (shown.current) toastManager.close(shown.current.toastId);
      shown.current = null;
    };
    let waiting:
      | {
          readonly target: DialogTarget;
          readonly provider: ServerProvider;
          readonly kind: "device-code" | "code";
          readonly key: string;
        }
      | undefined;
    for (const environment of environments) {
      const onThisDevice = isConnectionTargetOnThisDevice(environment.entry.target);
      for (const provider of providersByEnvironment.get(environment.environmentId) ?? []) {
        const operation = provider.connection?.operation;
        const kind = providerConnectionInputNeeded(operation, onThisDevice);
        if (kind === null || !operation) continue;
        const target = {
          environmentId: environment.environmentId,
          instanceId: provider.instanceId,
        };
        // Only this window's own sign-in, and only while no view of it is on screen.
        if (
          hasProviderSignInSurface(target) ||
          (!holdsSignInRequest(target, operation.signInRequestId) &&
            !hasOpenedProviderSignInPage(target, operation.operationId))
        ) {
          continue;
        }
        // A new question is a new reminder, even after the last one was dismissed.
        const key = [
          environment.environmentId,
          provider.instanceId,
          operation.operationId,
          operation.questionId ?? "",
          kind,
        ].join("\u0000");
        if (dismissed.current.has(key)) continue;
        waiting = { target, provider, kind, key };
        break;
      }
      if (waiting) break;
    }
    if (!waiting) return close();
    if (shown.current?.key === waiting.key) return;
    const { target, key } = waiting;
    const name = providerName(waiting.provider);
    const options = stackedThreadToast({
      type: "info",
      title:
        waiting.kind === "device-code"
          ? m(msg`${{ provider: name }} sign-in needs the code Scient shows`)
          : m(msg`${{ provider: name }} sign-in is waiting for a code`),
      description:
        waiting.kind === "device-code"
          ? m(msg("Enter it on the sign-in page to finish."))
          : m(msg("Paste the code the sign-in page shows to finish.")),
      timeout: 0,
      actionProps: {
        children:
          waiting.kind === "device-code"
            ? m(msg({ context: "verb, shows a sign-in code" })`Show code`)
            : m(msg({ context: "verb, opens where to paste a sign-in code" })`Enter code`),
        onClick: () => {
          close();
          setDialog(target);
        },
      },
      data: {
        hideCopyButton: true,
        onClose: () => {
          dismissed.current.add(key);
          if (shown.current?.key === key) shown.current = null;
        },
      },
    });
    if (shown.current) {
      toastManager.update(shown.current.toastId, options);
      shown.current = { toastId: shown.current.toastId, key };
    } else {
      shown.current = { toastId: toastManager.add(options), key };
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the imperative toast when the reminder goes away
  useEffect(
    () => () => {
      if (shown.current) toastManager.close(shown.current.toastId);
    },
    [],
  );

  const dialogProvider = dialog
    ? providersByEnvironment
        .get(dialog.environmentId)
        ?.find((provider) => provider.instanceId === dialog.instanceId)
    : undefined;
  if (!dialog || !dialogProvider) return null;
  return (
    <OnboardingSignInContext.Provider
      value={onboardingForRequest(dialogProvider.connection?.operation?.signInRequestId)}
    >
      <Suspense fallback={<LoadingSetupDialog {...dialog} />}>
        <ProviderConnectionDialog
          environmentId={dialog.environmentId}
          provider={dialogProvider}
          displayName={providerName(dialogProvider)}
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
        />
      </Suspense>
    </OnboardingSignInContext.Provider>
  );
}
