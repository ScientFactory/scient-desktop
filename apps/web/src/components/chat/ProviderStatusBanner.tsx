import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { mSource, msg, T, useGT, useMessages } from "gt-react";
import { memo, useRef, useState, useSyncExternalStore } from "react";
import { InfoIcon, XIcon } from "lucide-react";
import { providerConnectionPresentation } from "../../scient/providerConnection/providerConnectionPresentation";
import { needsUsableModel } from "../../scient/providerConnection/modelSetupState"; // SCIENT-FORK
import { providerStatusMessageText } from "../../scient/providerConnection/providerStatusMessageCopy";
import { recordCredentialRepair } from "../../scient/analytics/accountBrowserAnalytics"; // SCIENT-FORK
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button, InlineButton } from "../ui/button";
import type { MessageResolver } from "../../i18n/messages";
import { welcomeGuidesInstance } from "../../onboarding/welcomePage.logic";
import { formatProviderDriverKindLabel } from "../../providerModels";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
// SCIENT-FORK:START — Only the provider on this desktop can offer its app update.
import { ProviderAppUpdateButton } from "../../scient/desktopUpdate/ProviderAppUpdateButton";
// A provider's own message keeps its own direction.
import { textDirection } from "~/textDirection";
import { ProviderSignInReportButton } from "../../scient/providerConnection/ProviderSignInReport";
// SCIENT-FORK:END

function isExpectedAssistedLifecycleState(status: ServerProvider): boolean {
  const runtimeOperation = status.connection?.runtime?.operation;
  const connectionOperation = status.connection?.operation;
  if (runtimeOperation?.status === "failed" || connectionOperation?.status === "failed") {
    return false;
  }

  const presentation = providerConnectionPresentation(status, mSource);
  if (presentation.kind === "not-installed") {
    return status.connection?.runtime?.actions.includes("install") ?? false;
  }
  return (
    presentation.kind === "setting-up" ||
    presentation.kind === "connecting" ||
    (presentation.kind === "not-connected" && status.auth.status === "unauthenticated")
  );
}

function getIncompatibleVersion(status: ServerProvider) {
  const compatibility = status.compatibilityAdvisory;
  if (status.status === "error" && status.auth.status === "unauthenticated") return null;
  return compatibility?.status === "broken" ||
    (status.status === "ready" && compatibility?.status === "unsupported")
    ? compatibility
    : null;
}

function providerLifecycleFailureMessage(status: ServerProvider): string | null {
  const runtimeOperation = status.connection?.runtime?.operation;
  if (runtimeOperation?.status === "failed") return runtimeOperation.message;
  const connectionOperation = status.connection?.operation;
  return connectionOperation?.status === "failed" ? connectionOperation.message : null;
}

export function getProviderStatusBannerKey(status: ServerProvider | null): string | null {
  if (!status || status.status === "disabled") return null;
  const incompatible = getIncompatibleVersion(status);
  if (incompatible) {
    return [
      status.instanceId,
      incompatible.status,
      status.version ?? "",
      incompatible.message ?? "",
    ].join("\u0000");
  }
  // A healthy provider has nothing to say. An incompatible one already
  // returned above, so this cannot hide a real compatibility banner.
  if (status.status === "ready") return null;
  // Antigravity validates credentials at session start; unknown restart auth is not failure.
  // Keep real lifecycle failures visible.
  if (
    status.driver === "antigravity" &&
    status.installed &&
    status.status === "warning" &&
    status.auth.status === "unknown" &&
    providerLifecycleFailureMessage(status) === null
  ) {
    return null;
  }
  if (isExpectedAssistedLifecycleState(status)) return null;
  // SCIENT-FORK: setup stays in the model selector until a message needs it.
  if (needsUsableModel(status)) return null;
  return [
    status.instanceId,
    status.status,
    status.auth.status,
    status.message ?? "",
    providerLifecycleFailureMessage(status) ?? "",
  ].join("\u0000");
}

function shouldRenderProviderStatus(status: ServerProvider | null): status is ServerProvider {
  return status !== null && getProviderStatusBannerKey(status) !== null;
}

export function shouldShowProviderStatusBanner(
  status: ServerProvider | null,
  isDismissed: boolean,
): boolean {
  return getProviderStatusBannerKey(status) !== null && !isDismissed;
}

// Built-in instance ids such as `codex` repeat across environments.
export function getProviderStatusDismissalKey(
  environmentId: string | undefined,
  status: ServerProvider | null,
): string | null {
  const bannerKey = getProviderStatusBannerKey(status);
  return bannerKey === null ? null : `${environmentId ?? ""}\u0000${bannerKey}`;
}

// A dismissal lasts the session, not one view, so opening another thread cannot bring it back.
const sessionDismissedProviderStatusBannerKeys = new Set<string>();
const dismissalListeners = new Set<() => void>();

export function dismissProviderStatusBannerForSession(bannerKey: string | null): void {
  if (bannerKey === null || sessionDismissedProviderStatusBannerKeys.has(bannerKey)) return;
  sessionDismissedProviderStatusBannerKeys.add(bannerKey);
  for (const listener of dismissalListeners) listener();
}

export function isProviderStatusBannerDismissedForSession(bannerKey: string | null): boolean {
  return bannerKey !== null && sessionDismissedProviderStatusBannerKeys.has(bannerKey);
}

function subscribeToDismissals(listener: () => void) {
  dismissalListeners.add(listener);
  return () => dismissalListeners.delete(listener);
}

export function useProviderStatusBannerDismissed(bannerKey: string | null): boolean {
  return useSyncExternalStore(subscribeToDismissals, () =>
    isProviderStatusBannerDismissedForSession(bannerKey),
  );
}

export function hasProviderSetup(status: ServerProvider): boolean {
  return (
    status.driver === "antigravity" ||
    status.setup?.canAuthenticate === true ||
    status.setup?.canInstall === true
  );
}

/**
 * What the Welcome page can do for a provider the server can set up: install a CLI that was never
 * installed, or sign in a signed-out one. Null for every other state, which keeps its usual banner.
 */
export function welcomeSetupFor(status: ServerProvider): "install" | "signIn" | null {
  if (isProviderCheckPending(status)) return null;
  if (!status.installed) return status.setup?.canInstall === true ? "install" : null;
  return status.auth.status === "unauthenticated" && status.setup?.canAuthenticate === true
    ? "signIn"
    : null;
}

/** Components pass `useMessages()` so the message follows a language switch. */
export function getProviderStatusMessage(
  status: ServerProvider,
  resolve: MessageResolver = mSource,
): string {
  if (
    status.auth.status !== "unauthenticated" &&
    status.compatibilityAdvisory?.status === "broken" &&
    status.compatibilityAdvisory.message
  ) {
    return status.compatibilityAdvisory.message;
  }
  if (status.message) return providerStatusMessageText(status.message, resolve);
  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  if (!status.installed && hasProviderSetup(status)) {
    return resolve(
      msg`Open provider setup to install ${{ provider: formatProviderDriverKindLabel(status.driver) }} on this environment.`,
    );
  }
  if (status.auth.status === "unauthenticated") {
    if (hasProviderSetup(status)) {
      return status.driver === "antigravity"
        ? resolve(msg("Open provider setup to sign in with Google."))
        : resolve(msg("Open provider setup to sign in."));
    }
    return resolve(msg("Sign in via the CLI to authenticate again."));
  }
  return status.status === "ready"
    ? resolve(msg("No models are available for this provider."))
    : status.status === "error"
      ? resolve(msg`${{ provider: providerName }} provider is unavailable.`)
      : resolve(msg`${{ provider: providerName }} provider has limited availability.`);
}

export const ProviderStatusBanner = memo(function ProviderStatusBanner({
  environmentId,
  onDismiss,
  onOpenProviderSetup,
  status,
}: {
  environmentId: EnvironmentId;
  onDismiss: () => void;
  onOpenProviderSetup?: (instanceId: ProviderInstanceId) => void;
  status: ServerProvider | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const canRefresh = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  // Welcome refuses Set up without this, so the banner offers it only with it.
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    label: "Refresh provider status",
  });
  const refreshingRef = useRef(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const refresh = async () => {
    if (!status || !canRefresh || refreshingRef.current) return;
    refreshingRef.current = true;
    setIsRefreshing(true);
    await refreshProviders({
      environmentId,
      input: { instanceId: status.instanceId, refreshModels: true },
    });
    refreshingRef.current = false;
    setIsRefreshing(false);
  };

  if (!shouldRenderProviderStatus(status)) {
    return null;
  }

  const providerName = status.displayName?.trim() || formatProviderDriverKindLabel(status.driver);
  const lifecycleFailureMessage = providerLifecycleFailureMessage(status);
  // SCIENT-FORK: a failed Scient setup or sign-in shows its own reason, not the Set up prompt.
  const setup =
    canManageProviders && lifecycleFailureMessage === null ? welcomeSetupFor(status) : null;
  // SCIENT-FORK:START — a signed-out agent's banner prompts a sign-in; each answer is recorded.
  const signedOut =
    setup === "signIn" ||
    (lifecycleFailureMessage === null &&
      status.status === "error" &&
      status.auth.status === "unauthenticated");
  const answerSignIn = (action: "opened" | "dismissed") => {
    if (signedOut)
      recordCredentialRepair(
        environmentId,
        { surface: "composer", credentialKind: "provider", credentialOwner: status.driver },
        action,
        action === "dismissed" ? "ok" : undefined,
      );
  };
  const dismiss = () => {
    answerSignIn("dismissed");
    onDismiss();
  };
  // SCIENT-FORK:END
  // Welcome sets up only its first-class rows; another instance opens its own provider settings.
  const openSetup = () => {
    const policy = appAtomRegistry.get(
      serverEnvironment.configValueAtom(environmentId),
    )?.managedPolicy;
    const allowed = (
      appAtomRegistry.get(serverEnvironment.providersValueAtom(environmentId)) ?? []
    ).filter((provider) => isManagedDriverAllowed(policy, provider.driver));
    const instanceId = status.instanceId;
    if (welcomeGuidesInstance(allowed, instanceId)) {
      void navigate({
        to: "/welcome",
        search: { setup: instanceId },
        hash: `agents:${environmentId}`,
      });
    } else {
      void navigate({ to: "/settings/providers", search: { environmentId, instanceId } });
    }
  };
  if (setup !== null) {
    const computer =
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      gt`this computer`;
    return (
      <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100%-2rem)] pt-3">
        <Alert role="status" surface="glass" controlAlignment="first-line">
          <InfoIcon />
          <AlertTitle>
            {setup === "install"
              ? gt`${{ provider: providerName }} is not set up on ${{ computer }}`
              : gt`${{ provider: providerName }} is not signed in on ${{ computer }}`}
          </AlertTitle>
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>
                {setup === "install"
                  ? gt`Install it and sign in. It takes about a minute.`
                  : gt`Sign in to use it here.`}
              </span>
              <Button
                size="xs"
                onClick={() => {
                  answerSignIn("opened");
                  openSetup();
                }}
              >
                {gt`Set up ${{ provider: providerName }}`}
              </Button>
            </div>
          </AlertDescription>
          <AlertAction>
            <Button
              aria-label={gt`Dismiss ${{ provider: providerName }} setup`}
              onClick={dismiss}
              size="icon-xs"
              variant="ghost-muted"
            >
              <XIcon />
            </Button>
          </AlertAction>
        </Alert>
      </div>
    );
  }
  const runtimeFailed = status.connection?.runtime?.operation?.status === "failed";
  const connectionFailed = status.connection?.operation?.status === "failed";
  const isUnauthenticated =
    !lifecycleFailureMessage &&
    status.status === "error" &&
    status.auth.status === "unauthenticated";
  const incompatible = status.status === "ready" ? getIncompatibleVersion(status) : null;
  const title = runtimeFailed
    ? gt`${{ provider: providerName }} setup failed`
    : connectionFailed
      ? gt`${{ provider: providerName }} sign-in failed`
      : isUnauthenticated
        ? gt`${{ provider: providerName }} is unauthenticated`
        : incompatible
          ? incompatible.status === "broken"
            ? gt`${{ provider: providerName }} ${{ version: status.version ?? "" }} is known to be broken`
            : gt`${{ provider: providerName }} ${{ version: status.version ?? "" }} is unsupported`
          : gt`${{ provider: providerName }} provider status`;
  const message =
    lifecycleFailureMessage ?? incompatible?.message ?? getProviderStatusMessage(status, messages);
  // A driver marked broken reads as an error, not a warning.
  const isWarning =
    incompatible?.status !== "broken" && (status.status === "warning" || incompatible !== null);

  return (
    <div className="pointer-events-auto mx-auto w-fit max-w-[calc(100%-2rem)] pt-3">
      <Alert
        variant={isWarning ? "warning" : "error"}
        role={incompatible && incompatible.status !== "broken" ? "status" : "alert"}
        surface="glass"
        controlAlignment="first-line"
      >
        <InfoIcon />
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>
          <div className="flex flex-col gap-2">
            <SharedTooltipTrigger
              // SCIENT-FORK:START — a provider's own message reads and aligns in its language.
              render={<div className="line-clamp-3" dir={textDirection(message)} />}
              // SCIENT-FORK:END
              label={message}
              className="whitespace-pre-wrap"
            >
              {message}
            </SharedTooltipTrigger>
            {/* SCIENT-FORK:START — Only the provider on this desktop can offer its app update. */}
            <ProviderAppUpdateButton
              environmentId={environmentId}
              requiresAppUpdate={status.requiresAppUpdate}
            />
            {/* SCIENT-FORK:END */}
            <div className="flex flex-wrap items-center justify-end gap-3">
              {/* SCIENT-FORK:START — report a failed sign-in to the Scient team. */}
              {connectionFailed || isUnauthenticated ? (
                <ProviderSignInReportButton provider={status} />
              ) : null}
              {/* SCIENT-FORK:END */}
              {onOpenProviderSetup && hasProviderSetup(status) ? (
                <InlineButton
                  onClick={() => {
                    answerSignIn("opened");
                    onOpenProviderSetup(status.instanceId);
                  }}
                >
                  <T>Open provider setup</T>
                </InlineButton>
              ) : null}
              <Button
                aria-label={gt`Refresh ${{ provider: providerName }} provider status`}
                disabled={!canRefresh || isRefreshing}
                onClick={() => void refresh()}
                size="xs"
                variant="outline"
              >
                <RefreshIcon />
                {isRefreshing ? gt`Refreshing...` : gt`Refresh`}
              </Button>
            </div>
          </div>
        </AlertDescription>
        <AlertAction>
          <Button
            aria-label={
              status.status === "error"
                ? gt`Dismiss ${{ provider: providerName }} provider error`
                : status.status === "warning"
                  ? gt`Dismiss ${{ provider: providerName }} provider warning`
                  : status.status === "ready"
                    ? gt`Dismiss ${{ provider: providerName }} provider ready`
                    : gt`Dismiss ${{ provider: providerName }} provider disabled`
            }
            onClick={dismiss}
            size="icon-xs"
            variant="ghost-muted"
          >
            <XIcon />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
});
