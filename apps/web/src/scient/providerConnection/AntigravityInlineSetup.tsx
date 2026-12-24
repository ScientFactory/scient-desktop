import { msg, T, useGT, useMessages } from "gt-react";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  DEFAULT_PROVIDER_STARTING_MESSAGE,
  type ProviderRuntimeOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  LogInIcon,
  LoaderIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import {
  AssistedSetupActions,
  AssistedSetupDiagnostics,
  AssistedSetupFrame,
  AssistedSetupStatusFrame,
  AssistedSetupStatus,
  AssistedSetupUpdateButton,
  AssistedSetupUpdateStatus,
  ProviderSetupIcon,
} from "./AssistedProviderSetup";
import { startAntigravitySignIn, updateAntigravityRuntime } from "./antigravityLifecycleActions";
import {
  externalProviderUpdate,
  externalProviderUpdateProgress,
  providerUpdateIssue,
  providerUpdateOffer,
  runProviderSetupAction,
  startReviewedProviderRuntimeAction,
} from "./providerLifecycleActions";
import {
  cancelRuntimeActionLabel,
  failedRuntimeOperationMessage,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  managedRuntimeRepairMessage,
  needsManagedRuntimeRecovery,
  providerLifecycleFailureMessage,
  providerRuntimeComputerLabel,
} from "./providerConnectionPresentation";
import { ProviderSignInStatusBody } from "./ProviderSignInReport";
import { ProviderAccountManagementLink } from "./ProviderAccountManagementLink";
import {
  ProviderAuthorizationCodeDisclosure,
  ProviderAuthorizationCodeForm,
} from "./ProviderAuthorizationCodeForm";
import { DiagnosticsSettingsLink } from "./DiagnosticsSettingsLink";
import { providerSignInPageState, useProviderSignInBrowser } from "./useProviderSignInBrowser";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";
import type { MessageResolver } from "~/i18n/messages";
import { useRelativeTimeState } from "../../hooks/useRelativeTimeState";

type PendingAction =
  | "install"
  | "repair"
  | "update"
  | "cancel-runtime"
  | "sign-in"
  | "submit-code"
  | "cancel-sign-in"
  | null;

type SignInInvocation = {
  readonly instanceId: ServerProvider["instanceId"];
  readonly previousOperationId: string | null;
  operationId: string | null;
  operationObserved: boolean;
};

const ANTIGRAVITY_ACTION_FAILURES = {
  install: msg("Scient could not install Antigravity."),
  repair: msg("Scient could not repair Antigravity."),
  update: msg("Scient could not update Antigravity."),
  "cancel-runtime": msg("Scient could not cancel-runtime Antigravity."),
  "sign-in": msg("Scient could not sign-in Antigravity."),
  "submit-code": msg("Scient could not submit-code Antigravity."),
  "cancel-sign-in": msg("Scient could not cancel-sign-in Antigravity."),
} satisfies Record<Exclude<PendingAction, null>, string>;

function runtimeStage(
  operation: ProviderRuntimeOperation | null,
  resolve: MessageResolver,
): string {
  switch (operation?.status) {
    case "preparing":
      return resolve(msg("Preparing the reviewed download…"));
    case "downloading":
      return resolve(msg("Downloading Antigravity from Google…"));
    case "verifying":
      return resolve(msg("Verifying the Google release…"));
    case "installing":
      return resolve(msg("Installing Antigravity privately…"));
    case "testing":
      return resolve(msg("Checking the installation…"));
    case "activating":
      return resolve(msg("Finishing setup…"));
    case "removing":
      return resolve(msg("Removing Scient’s private Antigravity copy…"));
    default:
      return resolve(msg("Preparing Antigravity…"));
  }
}

function manualInstallCommand(provider: ServerProvider): string {
  return provider.connection?.runtime?.target.startsWith("win32-")
    ? "irm https://antigravity.google/cli/install.ps1 | iex"
    : "curl -fsSL https://antigravity.google/cli/install.sh | bash";
}

export function AntigravityInlineSetup(props: {
  readonly accountAction?: ReactNode;
  readonly controller: ProviderLifecycleController;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly managedRuntimePresentedExternally?: boolean;
  readonly onRepairSucceeded?: () => void;
  /** In the setup dialog no banner reports a failed sign-in, so this does. */
  readonly reportsSignInFailure?: boolean;
}) {
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const gt = useGT();
  const messages = useMessages();
  // Health checks only initialize, so this is when a started session last verified the sign-in.
  const lastVerifiedAt = useRelativeTimeState(props.provider.auth.lastVerifiedAt ?? null);
  const [copiedInstallCommand, setCopiedInstallCommand] = useState(false);
  const [authorizationCode, setAuthorizationCode] = useState("");
  const [authorizationResponseExpanded, setAuthorizationResponseExpanded] = useState(false);
  const actionInvocation = useRef<object | null>(null);
  const signInInvocation = useRef<SignInInvocation | null>(null);
  const currentProvider = useRef(props.provider);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps currentProvider holding the latest provider snapshot for imperative callbacks
  useLayoutEffect(() => {
    currentProvider.current = props.provider;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears invocation refs on unmount
  useLayoutEffect(
    () => () => {
      actionInvocation.current = null;
      signInInvocation.current = null;
    },
    [],
  );

  const [previousInstanceId, setPreviousInstanceId] = useState(props.provider.instanceId);
  if (previousInstanceId !== props.provider.instanceId) {
    setPreviousInstanceId(props.provider.instanceId);
    setPendingAction(null);
    setLocalError(null);
    setCopiedInstallCommand(false);
    setAuthorizationCode("");
    setAuthorizationResponseExpanded(false);
  }

  const invocationInstanceId = useRef(props.provider.instanceId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears invocation refs when the provider instance changes
  useLayoutEffect(() => {
    if (invocationInstanceId.current === props.provider.instanceId) return;
    invocationInstanceId.current = props.provider.instanceId;
    actionInvocation.current = null;
    signInInvocation.current = null;
  }, [props.provider.instanceId]);

  const runtime = props.provider.connection?.runtime;
  const usesCredentials =
    props.provider.connection?.methods.includes("antigravity_credentials") ?? false;
  const canStartUncheckedAuth = props.provider.setup?.canAuthenticate === true;
  const runtimeOperation = runtime?.operation ?? null;
  const activeRuntimeOperation = isActiveProviderRuntimeOperation(runtimeOperation)
    ? runtimeOperation
    : null;
  const connectionOperation = props.provider.connection?.operation ?? null;
  const connectionOperationId = connectionOperation?.operationId ?? null;
  const activeConnectionOperation = isActiveProviderConnectionOperation(connectionOperation)
    ? connectionOperation
    : null;
  const browser = useProviderSignInBrowser(
    props.controller.signInKey,
    activeConnectionOperation,
    props.displayName,
  );

  const isCurrentSignIn = useStableCallback((invocation: SignInInvocation) => {
    if (
      signInInvocation.current !== invocation ||
      currentProvider.current.instanceId !== invocation.instanceId
    ) {
      return false;
    }
    const operation = currentProvider.current.connection?.operation;
    if (invocation.operationId !== null && operation?.operationId === invocation.operationId) {
      return isActiveProviderConnectionOperation(operation);
    }
    // The command response can arrive before the streamed operation snapshot.
    return (
      !invocation.operationObserved &&
      (operation?.operationId ?? null) === invocation.previousOperationId
    );
  });

  const observedConnection = {
    operationId: connectionOperationId,
    status: connectionOperation?.status,
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the sign-in invocation ref with the observed provider connection operation
  useLayoutEffect(() => {
    const invocation = signInInvocation.current;
    if (!invocation) return;
    if (
      invocation.operationId === null &&
      observedConnection.operationId !== null &&
      observedConnection.operationId !== invocation.previousOperationId
    ) {
      invocation.operationId = observedConnection.operationId;
    }
    if (
      invocation.operationId !== null &&
      invocation.operationId === observedConnection.operationId
    ) {
      invocation.operationObserved = true;
    }
    if (!isCurrentSignIn(invocation)) {
      signInInvocation.current = null;
      setPendingAction((action) => (action === "sign-in" ? null : action));
    }
  }, [observedConnection, isCurrentSignIn]);

  const browserOpening =
    activeConnectionOperation?.status === "waiting_for_browser" ? browser.opening : null;

  const [previousAuthorizationOperationId, setPreviousAuthorizationOperationId] = useState(
    activeConnectionOperation?.operationId,
  );
  if (previousAuthorizationOperationId !== activeConnectionOperation?.operationId) {
    setPreviousAuthorizationOperationId(activeConnectionOperation?.operationId);
    setAuthorizationCode("");
    setAuthorizationResponseExpanded(false);
  }

  const isAuthenticated = props.provider.auth.status === "authenticated";
  const hasModels = props.provider.models.length > 0;
  const isReady = props.provider.status === "ready" && hasModels && isAuthenticated;
  // The composer offers Antigravity's reviewed managed updates only.
  const updateOffer = providerUpdateOffer(props.provider, {
    managed: !props.managedRuntimePresentedExternally,
    external: false,
  });
  const needsRuntimeRepair =
    !props.managedRuntimePresentedExternally && needsManagedRuntimeRecovery(props.provider);
  const externalUpdateProgress = externalProviderUpdateProgress(props.provider, false);
  const removedSuccessfully =
    runtimeOperation?.status === "succeeded" && runtimeOperation.action === "remove";

  const run = async (
    action: Exclude<PendingAction, null>,
    operation: () => Promise<unknown>,
    signIn?: SignInInvocation,
  ) => {
    const invocation = {};
    actionInvocation.current = invocation;
    setLocalError(null);
    setPendingAction(action);
    let actionFailure: { readonly cause: unknown } | undefined;
    try {
      try {
        await operation();
      } catch (error) {
        if (actionInvocation.current === invocation && (!signIn || isCurrentSignIn(signIn))) {
          setLocalError(
            providerLifecycleFailureMessage(error, messages(ANTIGRAVITY_ACTION_FAILURES[action])),
          );
        }
      }
    } catch (cause) {
      actionFailure = { cause };
    }
    if (actionInvocation.current === invocation && (!signIn || isCurrentSignIn(signIn))) {
      setPendingAction(null);
    }
    if (actionFailure) throw actionFailure.cause;
  };

  const startSignIn = () => {
    const invocation: SignInInvocation = {
      instanceId: props.provider.instanceId,
      previousOperationId: connectionOperation?.operationId ?? null,
      operationId: null,
      operationObserved: false,
    };
    signInInvocation.current = invocation;
    return run(
      "sign-in",
      async () => {
        // The controller opens the Google page itself, so it opens even if this view is gone.
        const provider = await startAntigravitySignIn(props.controller, props.provider);
        if (!isCurrentSignIn(invocation) || provider.instanceId !== invocation.instanceId) return;
        const operation = provider.connection?.operation;
        if (!operation || !isActiveProviderConnectionOperation(operation)) return;
        if (invocation.operationId === null) invocation.operationId = operation.operationId;
      },
      invocation,
    );
  };

  const runtimeAction = async (action: "install" | "repair") => {
    const provider = await startReviewedProviderRuntimeAction(props.controller, action);
    if (
      action === "repair" &&
      provider.connection?.runtime?.operation?.action === "repair" &&
      provider.connection.runtime.operation.status === "succeeded"
    ) {
      props.onRepairSucceeded?.();
    }
  };

  const cancelRuntime = () =>
    activeRuntimeOperation
      ? run("cancel-runtime", () =>
          props.controller.cancelRuntime(activeRuntimeOperation.operationId),
        )
      : Promise.resolve();
  const cancelSignIn = () => {
    signInInvocation.current = null;
    return activeConnectionOperation
      ? run("cancel-sign-in", () =>
          props.controller.cancelConnection(activeConnectionOperation.operationId),
        )
      : Promise.resolve();
  };

  const submitCode = async () => {
    if (!activeConnectionOperation || authorizationCode.trim().length === 0) return;
    await runProviderSetupAction(
      { setPending: setPendingAction, setError: setLocalError },
      "submit-code",
      gt`Scient could not return the sign-in response to Antigravity.`,
      async () => {
        await props.controller.submitAuthorizationCode(
          activeConnectionOperation.operationId,
          authorizationCode,
        );
        setAuthorizationCode("");
      },
    );
  };

  const runtimeDiagnostics = (
    <AssistedSetupDiagnostics
      displayName={props.displayName}
      presentedExternally={props.managedRuntimePresentedExternally}
      provider={props.provider}
    />
  );
  if (
    activeRuntimeOperation ||
    pendingAction === "install" ||
    pendingAction === "repair" ||
    pendingAction === "update"
  ) {
    const action = activeRuntimeOperation?.action ?? pendingAction;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={runtimeStage(activeRuntimeOperation, messages)}
          icon={<LoaderIcon className="size-5 animate-spin text-primary" />}
          title={
            action === "update"
              ? gt`Updating Antigravity`
              : action === "repair"
                ? gt`Repairing Antigravity`
                : action === "remove"
                  ? gt`Removing Antigravity`
                  : gt`Installing Antigravity`
          }
        />
        {activeRuntimeOperation ? (
          <AssistedSetupActions>
            <Button
              aria-label={cancelRuntimeActionLabel(
                "Antigravity",
                activeRuntimeOperation.action,
                messages,
              )}
              disabled={pendingAction === "cancel-runtime"}
              onClick={() => void cancelRuntime()}
              size="sm"
              type="button"
              variant="ghost-destructive-action"
            >
              {pendingAction === "cancel-runtime" ? (
                <LoaderIcon aria-hidden className="animate-spin" />
              ) : (
                <XIcon aria-hidden />
              )}
              <T>Cancel</T>
            </Button>
          </AssistedSetupActions>
        ) : null}
      </AssistedSetupFrame>
    );
  }

  if (externalUpdateProgress) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupUpdateStatus
          name="Antigravity"
          provider={props.provider}
          trailing={props.accountAction}
          update={externalProviderUpdate(props.provider)}
          working={externalUpdateProgress}
        />
      </AssistedSetupFrame>
    );
  }

  if (needsRuntimeRepair) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            localError ??
            managedRuntimeRepairMessage(props.provider, "Antigravity", undefined, messages)
          }
          icon={<TriangleAlertIcon className="size-5 text-warning" />}
          role="alert"
          title={gt`Antigravity needs repair`}
        />
        <AssistedSetupActions>
          <Button
            onClick={() => void run("repair", () => runtimeAction("repair"))}
            size="sm"
            type="button"
            variant="ghost-primary"
          >
            <RefreshCwIcon aria-hidden /> <T>Repair Antigravity</T>
          </Button>
        </AssistedSetupActions>
        {runtimeDiagnostics}
      </AssistedSetupFrame>
    );
  }

  if (
    removedSuccessfully &&
    !props.managedRuntimePresentedExternally &&
    !isProviderRuntimePresentedAsInstalled(props.provider)
  ) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={runtimeOperation.message}
          icon={<CheckCircle2Icon className="size-5 text-success" />}
          title={gt`Antigravity removed`}
        />
        {runtime?.actions.includes("install") ? (
          <AssistedSetupActions>
            <Button
              aria-label={gt`Install Antigravity`}
              onClick={() => void run("install", () => runtimeAction("install"))}
              size="sm"
              type="button"
              variant="ghost-primary"
            >
              <DownloadIcon aria-hidden /> <T>Install</T>
            </Button>
          </AssistedSetupActions>
        ) : null}
      </AssistedSetupFrame>
    );
  }

  if (
    props.managedRuntimePresentedExternally &&
    !isProviderRuntimePresentedAsInstalled(props.provider)
  ) {
    return isAuthenticated ? (
      <AssistedSetupStatusFrame
        accountAction={props.accountAction}
        body={
          usesCredentials ? (
            gt`Your configured credentials are unchanged.`
          ) : (
            <T>
              Your{" "}
              <ProviderAccountManagementLink provider="antigravity">
                Google account
              </ProviderAccountManagementLink>{" "}
              remains connected.
            </T>
          )
        }
        title={
          usesCredentials ? gt`Antigravity credentials configured` : gt`Google account connected`
        }
      />
    ) : null;
  }

  if (!isProviderRuntimePresentedAsInstalled(props.provider)) {
    const canInstall = runtime?.actions.includes("install") ?? false;
    const command = manualInstallCommand(props.provider);
    const installationError =
      localError ?? failedRuntimeOperationMessage(runtimeOperation, "install");
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            installationError ??
            (canInstall
              ? gt`Scient can install a reviewed official Antigravity runtime privately.`
              : gt`Assisted installation is not available on ${{ computer: providerRuntimeComputerLabel(props.provider, messages) }}. Use Google’s official installer.`)
          }
          icon={
            installationError ? (
              <TriangleAlertIcon className="size-5 text-destructive" />
            ) : (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            )
          }
          role={installationError ? "alert" : undefined}
          title={
            installationError
              ? gt`Antigravity installation couldn’t finish`
              : gt`Install Antigravity`
          }
        />
        {canInstall ? (
          <AssistedSetupActions>
            <Button
              aria-label={
                installationError ? gt`Retry installation of Antigravity` : gt`Install Antigravity`
              }
              onClick={() => void run("install", () => runtimeAction("install"))}
              size="sm"
              type="button"
              variant="ghost-primary"
            >
              {installationError ? <RefreshCwIcon aria-hidden /> : <DownloadIcon aria-hidden />}
              {installationError ? gt`Retry installation` : gt`Install`}
            </Button>
          </AssistedSetupActions>
        ) : (
          <button
            className="flex max-w-full items-center gap-1.5 rounded bg-muted px-2 py-1.5 font-mono text-[10px]"
            onClick={() => {
              void navigator.clipboard.writeText(command);
              setCopiedInstallCommand(true);
            }}
            type="button"
          >
            {copiedInstallCommand ? (
              <CheckIcon className="size-3" />
            ) : (
              <CopyIcon className="size-3" />
            )}
            <span className="truncate">{command}</span>
          </button>
        )}
        {installationError ? runtimeDiagnostics : null}
      </AssistedSetupFrame>
    );
  }

  if (!isAuthenticated && (activeConnectionOperation || pendingAction === "sign-in")) {
    const starting = !activeConnectionOperation || activeConnectionOperation.status === "starting";
    const verifying =
      !starting && (activeConnectionOperation?.status === "verifying" || usesCredentials);
    const page = providerSignInPageState(browserOpening, browser.startedHere);
    const openingFailure = !verifying ? page.failure : null;
    const blocked = !verifying && page.blocked;
    // Nothing is open here, or opening failed: the next step is the user's.
    const userMustOpen =
      !starting &&
      !verifying &&
      activeConnectionOperation?.authorizationUrlKind === "primary" &&
      (page.notOpenedHere || openingFailure !== null);
    const waitingBody = blocked
      ? gt`Open Google sign-in to continue.`
      : (openingFailure ??
        (page.opened
          ? gt`Complete the official Antigravity sign-in in your browser.`
          : page.notOpenedHere
            ? gt`Open the Google sign-in page to continue.`
            : gt`Opening Google sign-in in your browser…`));
    const waitingForAuthorizationCode =
      (activeConnectionOperation?.acceptsAuthorizationCode === true ||
        (activeConnectionOperation?.acceptsAuthorizationCode === undefined &&
          activeConnectionOperation?.method === "antigravity_google" &&
          activeConnectionOperation.authorizationUrlKind === "primary")) &&
      !verifying;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            starting
              ? (props.provider.connection?.startingMessage ?? DEFAULT_PROVIDER_STARTING_MESSAGE)
              : verifying
                ? gt`Finding the models available to your account…`
                : waitingBody
          }
          icon={
            openingFailure ? (
              <TriangleAlertIcon className="size-5 text-warning" />
            ) : userMustOpen ? (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            ) : (
              <LoaderIcon className="size-5 animate-spin text-primary" />
            )
          }
          role={openingFailure ? "alert" : undefined}
          title={
            usesCredentials
              ? gt`Checking credentials`
              : starting
                ? gt`Starting Google sign-in`
                : verifying
                  ? gt`Checking your Google account`
                  : blocked
                    ? gt`Sign-in page blocked`
                    : gt`Finish signing in`
          }
        />
        {waitingForAuthorizationCode &&
        activeConnectionOperation?.authorizationResponseKind === "callback_url" ? (
          <ProviderAuthorizationCodeDisclosure
            authorizationCode={authorizationCode}
            disabled={pendingAction === "submit-code"}
            expanded={authorizationResponseExpanded}
            onAuthorizationCodeChange={setAuthorizationCode}
            onExpandedChange={setAuthorizationResponseExpanded}
            onSubmit={() => void submitCode()}
            providerName={props.displayName}
            responseKind="callback_url"
            submitting={pendingAction === "submit-code"}
          />
        ) : waitingForAuthorizationCode ? (
          <div className="w-full space-y-2">
            <p className="text-muted-foreground text-xs">
              <T>Paste the code Google shows after sign in.</T>
            </p>
            <ProviderAuthorizationCodeForm
              authorizationCode={authorizationCode}
              disabled={pendingAction === "submit-code"}
              onAuthorizationCodeChange={setAuthorizationCode}
              onSubmit={() => void submitCode()}
              providerName={props.displayName}
              submitting={pendingAction === "submit-code"}
            />
          </div>
        ) : null}
        {activeConnectionOperation ? (
          <AssistedSetupActions>
            {activeConnectionOperation?.authorizationUrl ? (
              <Button
                disabled={
                  browserOpening?.status === "opening" || pendingAction === "cancel-sign-in"
                }
                onClick={() => void browser.reopen()}
                size="sm"
                type="button"
                variant={userMustOpen ? "ghost-primary" : "ghost-muted"}
              >
                <ExternalLinkIcon aria-hidden />
                {activeConnectionOperation.authorizationUrlKind === "manual_fallback"
                  ? gt`Open sign-in help`
                  : page.notOpenedHere || blocked
                    ? gt`Open Google sign-in`
                    : gt`Reopen Google sign-in`}
              </Button>
            ) : null}
            {activeConnectionOperation ? (
              <Button
                aria-label={gt`Cancel Antigravity sign-in`}
                disabled={pendingAction === "submit-code" || pendingAction === "cancel-sign-in"}
                onClick={() => void cancelSignIn()}
                size="sm"
                type="button"
                variant="ghost-destructive-action"
              >
                <T>Cancel</T>
              </Button>
            ) : null}
          </AssistedSetupActions>
        ) : null}
      </AssistedSetupFrame>
    );
  }

  if (props.provider.auth.status === "unknown" && !canStartUncheckedAuth) {
    return (
      <AssistedSetupStatusFrame
        body={
          props.provider.message ??
          gt`Scient could not confirm the Google account state. Check the provider again before signing in.`
        }
        title={gt`Couldn’t verify your Google account`}
        warning
        diagnostics={runtimeDiagnostics}
      />
    );
  }

  if (!isAuthenticated) {
    const failedOperation = connectionOperation?.status === "failed" ? connectionOperation : null;
    const signInError = localError ?? failedOperation?.message ?? null;
    // The account sign-in finished; what failed was starting a session with it.
    const failedAfterSignIn =
      failedOperation?.failedAfterSignIn === true &&
      (localError === null || localError === failedOperation.message);
    const configurationWarning =
      usesCredentials || props.provider.message?.includes("Gemini API-key mode")
        ? props.provider.message
        : null;
    const signInGuidance = (
      <ProviderSignInStatusBody
        failureText={
          failedAfterSignIn ? (
            usesCredentials ? (
              <T>
                Your credentials were accepted. Try again, or check <DiagnosticsSettingsLink /> if
                it keeps failing.
              </T>
            ) : (
              <T>
                Your Google account is connected. Try again, or check <DiagnosticsSettingsLink /> if
                it keeps failing.
              </T>
            )
          ) : undefined
        }
        localError={failedAfterSignIn ? null : localError}
        provider={props.provider}
        reportsSignInFailure={props.reportsSignInFailure}
      >
        {configurationWarning ??
          (usesCredentials
            ? gt`Connect with the credentials in the provider settings.`
            : gt`Sign in with your existing Gemini subscription. Scient never sees your password.`)}
      </ProviderSignInStatusBody>
    );
    const canInstallManaged =
      !props.managedRuntimePresentedExternally && (runtime?.actions.includes("install") ?? false);
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={signInGuidance}
          icon={
            signInError ? (
              <TriangleAlertIcon className="size-5 text-destructive" />
            ) : (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            )
          }
          role={signInError ? "alert" : undefined}
          title={
            signInError
              ? failedAfterSignIn
                ? usesCredentials
                  ? gt`Connected, but Antigravity couldn’t start`
                  : gt`Signed in, but Antigravity couldn’t start`
                : usesCredentials
                  ? gt`Connection didn’t finish`
                  : gt`Google sign-in didn’t finish`
              : usesCredentials
                ? gt`Connection required`
                : gt`Sign in required`
          }
        />
        <AssistedSetupActions>
          <Button
            aria-label={
              failedAfterSignIn
                ? gt`Try starting Antigravity again`
                : signInError
                  ? gt`Try again to sign in to Antigravity`
                  : undefined
            }
            onClick={() => void startSignIn()}
            size="sm"
            type="button"
            variant="ghost-primary"
          >
            {failedAfterSignIn ? (
              <RefreshCwIcon aria-hidden />
            ) : usesCredentials ? (
              <LogInIcon aria-hidden />
            ) : (
              <ExternalLinkIcon aria-hidden />
            )}{" "}
            {signInError ? gt`Try again` : usesCredentials ? gt`Connect` : gt`Sign in with Google`}
          </Button>
        </AssistedSetupActions>
        {signInError && !props.managedRuntimePresentedExternally ? (
          <AssistedSetupDiagnostics
            displayName={props.displayName}
            managedActionBusy={pendingAction !== null}
            onUseManaged={
              canInstallManaged
                ? () => void run("install", () => runtimeAction("install"))
                : undefined
            }
            provider={props.provider}
          />
        ) : null}
      </AssistedSetupFrame>
    );
  }

  if (!isReady) {
    return (
      <AssistedSetupStatusFrame
        accountAction={props.accountAction}
        body={
          props.provider.message ??
          gt`Antigravity is connected, but did not report an available model.`
        }
        title={gt`Antigravity needs attention`}
        warning
        diagnostics={runtimeDiagnostics}
      />
    );
  }

  if (updateOffer) {
    const issue = providerUpdateIssue(props.provider, updateOffer, localError, messages);
    return (
      <AssistedSetupFrame>
        <AssistedSetupUpdateStatus
          issue={issue}
          name="Antigravity"
          provider={props.provider}
          update={updateOffer}
        />
        <AssistedSetupActions>
          {props.accountAction}
          <AssistedSetupUpdateButton
            name="Antigravity"
            onClick={() =>
              void run("update", () => updateAntigravityRuntime(props.controller, props.provider))
            }
            retry={issue !== null}
          />
        </AssistedSetupActions>
        {issue ? runtimeDiagnostics : null}
      </AssistedSetupFrame>
    );
  }

  const lastVerified =
    lastVerifiedAt.status === "relative"
      ? gt`Last verified ${{ time: lastVerifiedAt.label }}.`
      : null;
  return (
    <AssistedSetupStatusFrame
      accountAction={props.accountAction}
      body={
        <>
          {usesCredentials ? (
            props.provider.auth.label ? (
              gt`Connected with ${{ credentials: props.provider.auth.label }}.`
            ) : (
              gt`Connected with your configured credentials.`
            )
          ) : (
            <T>
              Your{" "}
              <ProviderAccountManagementLink provider="antigravity">
                Google account
              </ProviderAccountManagementLink>{" "}
              is connected.
            </T>
          )}
          {lastVerified ? ` ${lastVerified}` : null}
        </>
      }
      title={gt`Antigravity is ready`}
    />
  );
}
