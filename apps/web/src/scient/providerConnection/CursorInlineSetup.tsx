import { msg, T, useGT, useMessages } from "gt-react";
import {
  DEFAULT_PROVIDER_STARTING_MESSAGE,
  type ProviderRuntimeOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DownloadIcon,
  ExternalLinkIcon,
  LoaderIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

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
import {
  startCursorBrowserSignIn,
  startReviewedCursorRuntimeAction,
  updateCursorRuntime,
} from "./cursorLifecycleActions";
import {
  externalProviderUpdate,
  externalProviderUpdateProgress,
  providerUpdateIssue,
  providerUpdateOffer,
} from "./providerLifecycleActions";
import {
  currentOptimisticProviderValue,
  isManagedRuntimeActionDurablySettled,
  type OptimisticProviderValue,
} from "./optimisticProviderValue";
import {
  cancelRuntimeActionLabel,
  failedRuntimeOperationMessage,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  providerLifecycleFailureMessage,
  providerRuntimeComputerLabel,
} from "./providerConnectionPresentation";
import { ProviderSignInStatusBody } from "./ProviderSignInReport";
import { browserSignInWaitingView, useProviderSignInBrowser } from "./useProviderSignInBrowser";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";
import type { MessageResolver } from "~/i18n/messages";

type PendingAction =
  | "install"
  | "repair"
  | "update"
  | "external-update"
  | "sign-in"
  | "cancel-runtime"
  | "cancel-sign-in"
  | null;

function runtimeStage(
  operation: ProviderRuntimeOperation | null,
  resolve: MessageResolver,
): string {
  const message = operation?.message.trim();
  return message && message.length > 0 ? message : resolve(msg("Preparing Cursor CLI…"));
}

function accountDescription(provider: ServerProvider, resolve: MessageResolver): string {
  const email = provider.auth.email?.trim();
  const label = provider.auth.label?.trim();
  if (email && label) return `${email} · ${label}`;
  return email ?? label ?? resolve(msg("Your Grok Build account is connected."));
}

export function CursorInlineSetup(props: {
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
  const [optimisticRuntimeOperation, setOptimisticRuntimeOperation] =
    useState<OptimisticProviderValue<ProviderRuntimeOperation> | null>(null);

  const [previousInstanceId, setPreviousInstanceId] = useState(props.provider.instanceId);
  if (previousInstanceId !== props.provider.instanceId) {
    setPreviousInstanceId(props.provider.instanceId);
    setPendingAction(null);
    setLocalError(null);
    setOptimisticRuntimeOperation(null);
  }

  const runtime = props.provider.connection?.runtime;
  const serverRuntimeOperation = runtime?.operation ?? null;

  const [previousLifecycle, setPreviousLifecycle] = useState(
    () =>
      [
        props.provider.auth.status,
        props.provider.installed,
        runtime?.operation?.operationId,
        runtime?.operation?.status,
        runtime?.source,
      ] as const,
  );
  if (
    !Object.is(previousLifecycle[0], props.provider.auth.status) ||
    !Object.is(previousLifecycle[1], props.provider.installed) ||
    !Object.is(previousLifecycle[2], runtime?.operation?.operationId) ||
    !Object.is(previousLifecycle[3], runtime?.operation?.status) ||
    !Object.is(previousLifecycle[4], runtime?.source)
  ) {
    setPreviousLifecycle([
      props.provider.auth.status,
      props.provider.installed,
      runtime?.operation?.operationId,
      runtime?.operation?.status,
      runtime?.source,
    ]);
    setLocalError(null);
  }

  // The start command returns before the provider-status stream publishes the
  // operation, so bridge that brief gap locally. The first new provider
  // snapshot is authoritative even when a fast operation has already settled
  // and its operation id is no longer present.
  const currentOptimisticRuntimeOperation = currentOptimisticProviderValue(
    optimisticRuntimeOperation,
    props.provider,
  );
  const optimisticRuntimeOperationIsSettled =
    runtime &&
    currentOptimisticRuntimeOperation &&
    isManagedRuntimeActionDurablySettled(currentOptimisticRuntimeOperation.action, runtime);
  const runtimeOperation =
    serverRuntimeOperation ??
    (optimisticRuntimeOperationIsSettled ? null : currentOptimisticRuntimeOperation);
  const activeRuntimeOperation = isActiveProviderRuntimeOperation(runtimeOperation)
    ? runtimeOperation
    : null;
  const connectionOperation = props.provider.connection?.operation ?? null;
  const activeConnectionOperation = isActiveProviderConnectionOperation(connectionOperation)
    ? connectionOperation
    : null;
  const browser = useProviderSignInBrowser(
    props.controller.signInKey,
    activeConnectionOperation,
    props.displayName,
  );
  // Only this window opens the Cursor page; others offer it.
  const page = browserSignInWaitingView(browser, activeConnectionOperation, messages);
  const isAuthenticated = props.provider.auth.status === "authenticated";
  const hasModels = props.provider.models.length > 0;
  const isReady = props.provider.status === "ready" && hasModels;
  const supportsBrowserSignIn =
    props.provider.connection?.methods.includes("cursor_browser") ?? false;
  const updateOffer = providerUpdateOffer(props.provider, {
    managed: !props.managedRuntimePresentedExternally,
  });
  const externalUpdateProgress = externalProviderUpdateProgress(
    props.provider,
    pendingAction === "external-update",
  );
  const needsRuntimeRepair =
    !props.managedRuntimePresentedExternally &&
    runtime?.actions.includes("repair") === true &&
    runtimeOperation?.status === "failed" &&
    runtimeOperation.action === "repair";

  const run = async (
    action: Exclude<PendingAction, null>,
    operation: () => Promise<ServerProvider>,
    fallback: string,
    syncRuntimeOperation = false,
  ) => {
    setLocalError(null);
    setPendingAction(action);
    let actionFailure: { readonly cause: unknown } | undefined;
    let actionResult: ServerProvider | undefined;
    finishAction: {
      try {
        try {
          const provider = await operation();
          if (syncRuntimeOperation) {
            const nextOperation = provider.connection?.runtime?.operation ?? null;
            setOptimisticRuntimeOperation(
              nextOperation && isActiveProviderRuntimeOperation(nextOperation)
                ? { baseProvider: props.provider, value: nextOperation }
                : null,
            );
          }
          {
            actionResult = provider;
            break finishAction;
          }
        } catch (error) {
          setLocalError(providerLifecycleFailureMessage(error, fallback));
          {
            actionResult = undefined;
            break finishAction;
          }
        }
      } catch (cause) {
        actionFailure = { cause };
      }
    }
    setPendingAction(null);
    if (actionFailure) throw actionFailure.cause;
    return actionResult;
  };

  const install = () =>
    run(
      "install",
      () => startReviewedCursorRuntimeAction(props.controller, "install"),
      gt`Scient could not install Cursor CLI.`,
      true,
    );
  const update = () =>
    run(
      updateOffer?.path === "external" ? "external-update" : "update",
      () => updateCursorRuntime(props.controller, props.provider),
      gt`Scient could not update Cursor CLI.`,
      true,
    );
  const repair = async () => {
    const provider = await run(
      "repair",
      () => startReviewedCursorRuntimeAction(props.controller, "repair"),
      gt`Scient could not repair Cursor CLI.`,
      true,
    );
    if (
      provider?.connection?.runtime?.operation?.action === "repair" &&
      provider.connection.runtime.operation.status === "succeeded"
    ) {
      props.onRepairSucceeded?.();
    }
  };

  const cancelRuntime = async () => {
    if (!activeRuntimeOperation) return;
    await run(
      "cancel-runtime",
      () => props.controller.cancelRuntime(activeRuntimeOperation.operationId),
      gt`Scient could not cancel Grok Build setup.`,
    );
  };

  const signIn = () =>
    run(
      "sign-in",
      () => startCursorBrowserSignIn(props.controller),
      gt`Scient could not start Grok Build sign in.`,
    );

  const cancelSignIn = async () => {
    if (!activeConnectionOperation) return;
    await run(
      "cancel-sign-in",
      () => props.controller.cancelConnection(activeConnectionOperation.operationId),
      gt`Scient could not cancel Grok Build sign in.`,
    );
  };

  const runtimeDiagnostics = (
    <AssistedSetupDiagnostics
      displayName={`${props.displayName} CLI`}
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
    const action =
      activeRuntimeOperation?.action ??
      (pendingAction === "repair" || pendingAction === "update" ? pendingAction : "install");
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={runtimeStage(activeRuntimeOperation, messages)}
          icon={<LoaderIcon className="size-5 animate-spin text-primary" />}
          title={
            action === "update"
              ? gt`Updating Cursor CLI`
              : action === "repair"
                ? gt`Repairing Cursor CLI`
                : gt`Installing Cursor CLI`
          }
        />
        <AssistedSetupActions>
          <Button
            aria-label={cancelRuntimeActionLabel("Cursor CLI", action, messages)}
            disabled={!activeRuntimeOperation || pendingAction === "cancel-runtime"}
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
      </AssistedSetupFrame>
    );
  }

  if (externalUpdateProgress) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupUpdateStatus
          name="Cursor CLI"
          provider={props.provider}
          trailing={props.accountAction}
          update={externalProviderUpdate(props.provider)}
          working={externalUpdateProgress}
        />
      </AssistedSetupFrame>
    );
  }

  if (needsRuntimeRepair) {
    const error = localError ?? runtimeOperation?.message ?? gt`The Cursor CLI operation failed.`;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={error}
          icon={<TriangleAlertIcon className="size-5 text-warning" />}
          role="alert"
          title={gt`Cursor CLI needs repair`}
        />
        <AssistedSetupActions>
          <Button onClick={() => void repair()} size="sm" type="button" variant="ghost-primary">
            <RefreshCwIcon aria-hidden /> <T>Repair Cursor CLI</T>
          </Button>
        </AssistedSetupActions>
        {runtimeDiagnostics}
      </AssistedSetupFrame>
    );
  }

  if (!isProviderRuntimePresentedAsInstalled(props.provider)) {
    const error = localError ?? failedRuntimeOperationMessage(runtimeOperation, "install");
    const canInstall = runtime?.actions.includes("install") ?? false;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            error ??
            (canInstall
              ? gt`Cursor CLI is not installed on ${{ computer: providerRuntimeComputerLabel(props.provider, messages) }}.`
              : gt`Assisted installation is not available for ${{ computer: providerRuntimeComputerLabel(props.provider, messages) }}. You can use an existing Cursor CLI installation.`)
          }
          icon={
            error ? (
              <TriangleAlertIcon className="size-5 text-destructive" />
            ) : (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            )
          }
          role={error ? "alert" : undefined}
          title={error ? gt`Cursor CLI installation couldn’t finish` : gt`Install Cursor CLI`}
        />
        {canInstall ? (
          <AssistedSetupActions>
            <Button
              aria-label={error ? gt`Retry installation of Cursor CLI` : gt`Install Cursor CLI`}
              onClick={() => void install()}
              size="sm"
              type="button"
              variant="ghost-primary"
            >
              {error ? <RefreshCwIcon aria-hidden /> : <DownloadIcon aria-hidden />}
              {error ? gt`Retry installation` : gt`Install`}
            </Button>
          </AssistedSetupActions>
        ) : null}
        {error ? runtimeDiagnostics : null}
      </AssistedSetupFrame>
    );
  }

  if (activeConnectionOperation || pendingAction === "sign-in") {
    const starting = !activeConnectionOperation || activeConnectionOperation.status === "starting";
    const verifying = activeConnectionOperation?.status === "verifying";
    const openFailure = !starting && !verifying ? page.failure : null;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            starting
              ? (props.provider.connection?.startingMessage ?? DEFAULT_PROVIDER_STARTING_MESSAGE)
              : verifying
                ? gt`Finding models for your account…`
                : page.body
          }
          icon={
            openFailure ? (
              <TriangleAlertIcon className="size-5 text-warning" />
            ) : page.userMustOpen ? (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            ) : (
              <LoaderIcon className="size-5 animate-spin text-primary" />
            )
          }
          role={openFailure ? "alert" : undefined}
          title={
            verifying
              ? gt`Checking your account`
              : page.blocked && !starting
                ? gt`Sign-in page blocked`
                : gt`Finish signing in`
          }
        />
        <AssistedSetupActions>
          {!verifying && activeConnectionOperation?.authorizationUrl ? (
            <Button
              disabled={browser.opening?.status === "opening"}
              onClick={() => void browser.reopen()}
              size="sm"
              type="button"
              variant={page.userMustOpen ? "ghost-primary" : "ghost-muted"}
            >
              <ExternalLinkIcon aria-hidden />{" "}
              {page.notOpenedHere || page.blocked
                ? gt`Open Grok Build sign-in`
                : gt`Reopen Grok Build sign-in`}
            </Button>
          ) : null}
          {activeConnectionOperation ? (
            <Button
              aria-label={gt`Cancel Grok Build sign-in`}
              disabled={pendingAction === "cancel-sign-in"}
              onClick={() => void cancelSignIn()}
              size="sm"
              type="button"
              variant="ghost-destructive-action"
            >
              <T>Cancel</T>
            </Button>
          ) : null}
        </AssistedSetupActions>
      </AssistedSetupFrame>
    );
  }

  if (isAuthenticated) {
    if (!isReady) {
      return (
        <AssistedSetupStatusFrame
          accountAction={props.accountAction}
          body={
            props.provider.message ??
            (hasModels
              ? gt`Grok Build is connected, but its readiness check did not finish.`
              : gt`Grok Build is connected but did not report an available model.`)
          }
          title={gt`Grok Build needs attention`}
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
            name="Cursor CLI"
            provider={props.provider}
            update={updateOffer}
          />
          <AssistedSetupActions>
            {props.accountAction}
            <AssistedSetupUpdateButton
              name="Cursor CLI"
              onClick={() => void update()}
              retry={issue !== null}
            />
          </AssistedSetupActions>
          {issue ? runtimeDiagnostics : null}
        </AssistedSetupFrame>
      );
    }
    return (
      <AssistedSetupStatusFrame
        accountAction={props.accountAction}
        body={accountDescription(props.provider, messages)}
        title={gt`Grok Build is ready`}
      />
    );
  }

  if (props.provider.status === "error" && props.provider.auth.status === "unknown") {
    return (
      <AssistedSetupStatusFrame
        accountAction={props.accountAction}
        body={props.provider.message ?? gt`Grok Build's account or model check did not finish.`}
        title={gt`Grok Build needs attention`}
        warning
      />
    );
  }

  if (props.provider.auth.required === false) {
    return (
      <AssistedSetupStatusFrame
        body={
          isReady
            ? gt`This Grok Build setup does not require account sign-in.`
            : (props.provider.message ?? gt`Grok Build did not report an available model.`)
        }
        title={isReady ? gt`Grok Build is ready` : gt`Grok Build needs attention`}
        warning={!isReady}
        diagnostics={isReady ? undefined : runtimeDiagnostics}
      />
    );
  }

  if (!supportsBrowserSignIn) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={gt`This Grok Build instance uses external credentials or custom settings. Manage them in provider Settings.`}
          icon={<ShieldCheckIcon className="size-5 text-primary" />}
          title={gt`Custom Grok Build setup`}
        />
      </AssistedSetupFrame>
    );
  }

  const signInError =
    localError ?? (connectionOperation?.status === "failed" ? connectionOperation.message : null);
  return (
    <AssistedSetupFrame>
      <AssistedSetupStatus
        body={
          <ProviderSignInStatusBody
            localError={localError}
            provider={props.provider}
            reportsSignInFailure={props.reportsSignInFailure}
          >
            {gt`Sign in with your Grok Build (formerly Cursor) account. Scient never sees your password.`}
          </ProviderSignInStatusBody>
        }
        icon={
          signInError ? (
            <TriangleAlertIcon className="size-5 text-destructive" />
          ) : (
            <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
          )
        }
        role={signInError ? "alert" : undefined}
        title={signInError ? gt`Grok Build sign-in didn’t finish` : gt`Sign in required`}
      />
      <AssistedSetupActions>
        <Button
          aria-label={signInError ? gt`Try again to sign in to Grok Build` : undefined}
          onClick={() => void signIn()}
          size="sm"
          type="button"
          variant="ghost-primary"
        >
          {signInError ? <RefreshCwIcon aria-hidden /> : <ExternalLinkIcon aria-hidden />}
          {signInError ? gt`Try again` : gt`Sign in to Grok Build`}
        </Button>
      </AssistedSetupActions>
      {signInError && !props.managedRuntimePresentedExternally ? (
        <AssistedSetupDiagnostics
          displayName={`${props.displayName} CLI`}
          provider={props.provider}
        />
      ) : null}
    </AssistedSetupFrame>
  );
}
