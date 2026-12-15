import { T, useGT, useMessages, Var } from "gt-react";
import {
  type EnvironmentId,
  type ProviderConnectionMethod,
  type ProviderConnectionOperation,
  type ProviderManagedRuntimeAction,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CheckCircle2Icon,
  CopyIcon,
  ExternalLinkIcon,
  LoaderIcon,
  LogOutIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { ManagedInstallContext } from "./onboardingSignIn";
import { useInstallSignIn } from "./ProviderSettingsLifecycleAction";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../../localApi";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../../components/chat/ProviderInstanceIcon";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  hasActiveProviderRuntimeOperation,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderAccountPresentedAsConnected,
  isSafeProviderAuthorizationUrl,
  preferredProviderConnectionMethod,
  providerAccountIdentity,
  providerConnectionPresentation,
  providerLifecycleFailureMessage,
} from "./providerConnectionPresentation";
import { ProviderRuntimeSection } from "./ProviderRuntimeSection";
import { ProviderAuthorizationCodeForm } from "./ProviderAuthorizationCodeForm";
import {
  AssistedProviderSetupHost,
  DisabledProviderSetup,
  ProviderProbePendingSetup,
  supportsAssistedProviderSetupSurface,
} from "./AssistedProviderSetupHost";
import { useTransientRepairSuccess } from "./useTransientRepairSuccess";
import { ProviderSignInReportButton } from "./ProviderSignInReport";
import { providerSignInFailure } from "./providerSignInFailure";
import { useProviderSignInSurface } from "./providerSignInOpenings";

type PendingAction = "browser" | "device" | "submit-code" | "cancel" | "disconnect" | null;

function providerFromResult(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ServerProvider["instanceId"],
): ServerProvider | undefined {
  return providers.find((provider) => provider.instanceId === instanceId);
}

interface ProviderConnectionDialogProps {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly initialRuntimeAction?: ProviderManagedRuntimeAction | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function ProviderConnectionDialog(props: ProviderConnectionDialogProps) {
  if (!props.open) return null;
  return (
    <OpenProviderConnectionDialog
      key={props.environmentId + "-" + props.provider.instanceId}
      {...props}
    />
  );
}

function OpenProviderConnectionDialog(props: ProviderConnectionDialogProps) {
  const trackInstall = useInstallSignIn({ ...props, onManage: () => {} });
  return (
    <ManagedInstallContext.Provider value={trackInstall}>
      <ProviderConnectionDialogBody {...props} />
    </ManagedInstallContext.Provider>
  );
}

function ProviderConnectionDialogBody(props: ProviderConnectionDialogProps) {
  const { repairSucceededRecently, reportRuntimeActionSucceeded } = useTransientRepairSuccess(
    props.open,
  );

  if (!props.provider.enabled) {
    return <DisabledProviderConnectionDialog {...props} />;
  }
  if (props.provider.probePending === true) {
    return <ProbePendingProviderConnectionDialog {...props} />;
  }
  const contentProps = {
    ...props,
    onRuntimeActionSucceeded: reportRuntimeActionSucceeded,
    repairSucceededRecently,
  };
  return supportsAssistedProviderSetupSurface(props.provider.driver, "management") ? (
    <AssistedProviderConnectionDialog key={props.provider.instanceId} {...contentProps} />
  ) : (
    <GenericProviderConnectionDialog key={props.provider.instanceId} {...contentProps} />
  );
}

function ProbePendingProviderConnectionDialog(props: ProviderConnectionDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[26rem]" showCloseButton>
        <DialogHeader>
          <DialogTitle>
            <span className="flex flex-wrap items-center gap-2.5">
              <ProviderConnectionDialogTitle
                displayName={props.displayName}
                driver={props.provider.driver}
                repairSucceededRecently={false}
              />
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <T>
              Checking <Var>{props.displayName}</Var> installation and connection status.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ProviderProbePendingSetup displayName={props.displayName} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

interface ProviderConnectionDialogContentProps extends ProviderConnectionDialogProps {
  readonly onRuntimeActionSucceeded: (action: ProviderManagedRuntimeAction) => void;
  readonly repairSucceededRecently: boolean;
}

function ProviderConnectionDialogTitle(props: {
  readonly displayName: string;
  readonly driver: ServerProvider["driver"];
  readonly repairSucceededRecently: boolean;
}) {
  return (
    <>
      <span aria-hidden>
        <ProviderInstanceIcon
          className="size-6"
          displayName={props.displayName}
          driverKind={props.driver}
          iconClassName="size-6"
        />
      </span>
      <span>{props.displayName}</span>
      {props.repairSucceededRecently ? (
        <span
          className="ms-1 rounded-full bg-success/10 px-2 py-0.5 font-medium text-success text-xs"
          role="status"
        >
          <T>Repair successful</T>
        </span>
      ) : null}
    </>
  );
}

function DisabledProviderConnectionDialog(props: ProviderConnectionDialogProps) {
  const runtime = props.provider.connection?.runtime;
  const showManagedRuntime =
    runtime?.source === "scient_managed" &&
    (runtime.actions.some((action) => action !== "install") ||
      runtime.operation !== null ||
      runtime.diagnostics !== undefined);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[26rem]" showCloseButton>
        <DialogHeader>
          <DialogTitle>
            <span className="flex flex-wrap items-center gap-2.5">
              <ProviderConnectionDialogTitle
                displayName={props.displayName}
                driver={props.provider.driver}
                repairSucceededRecently={false}
              />
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <T>
              Enable <Var>{props.displayName}</Var> before installing or connecting it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel spacing="compact">
          {showManagedRuntime ? (
            <ProviderRuntimeSection
              compact
              displayName={props.displayName}
              environmentId={props.environmentId}
              provider={props.provider}
            />
          ) : null}
          <DisabledProviderSetup
            displayName={props.displayName}
            environmentId={props.environmentId}
            provider={props.provider}
          />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function AssistedProviderConnectionDialog(props: ProviderConnectionDialogContentProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [accountActionPending, setAccountActionPending] = useState(false);
  // The setup below this dialog's runtime section draws any active operation
  // itself, a waiting one included, so the section stays the only one shown.
  const isRuntimeWorking = isActiveProviderRuntimeOperation(
    props.provider.connection?.runtime?.operation,
  );
  const isConnected = isProviderAccountPresentedAsConnected(props.provider);
  const isAntigravity = props.provider.driver === "antigravity";
  const isClaude = props.provider.driver === "claudeAgent";
  const isGrok = props.provider.driver === "grok";
  const isDroid = props.provider.driver === "droid";
  const isCursor = props.provider.driver === "cursor";
  const isPi = props.provider.driver === "pi";
  const assistedDisplayName = props.displayName;
  const gt = useGT();
  const runtime = props.provider.connection?.runtime;
  const hasActionableManagedRuntime =
    runtime?.source === "scient_managed" &&
    (runtime.actions.length > 0 || runtime.operation !== null);
  const hasQualifiedSystemManagedAction =
    runtime?.source === "system" && runtime.actions.includes("install");
  const hasRuntimeMaintenanceActions =
    runtime?.actions.some((action) => action !== "install") ?? false;
  const showManagedRuntime =
    runtime !== undefined &&
    (isCursor
      ? isConnected || props.initialRuntimeAction !== undefined || hasRuntimeMaintenanceActions
      : isConnected ||
        props.initialRuntimeAction !== undefined ||
        hasActionableManagedRuntime ||
        hasQualifiedSystemManagedAction) &&
    (runtime.actions.length > 0 || runtime.diagnostics !== undefined || runtime.operation !== null);
  const availableInitialRuntimeAction =
    props.initialRuntimeAction !== undefined &&
    showManagedRuntime &&
    runtime.actions.includes(props.initialRuntimeAction)
      ? props.initialRuntimeAction
      : undefined;
  const [isRuntimePlanOpen, setIsRuntimePlanOpen] = useState(
    availableInitialRuntimeAction !== undefined,
  );
  const isManagedRuntimeFocused = showManagedRuntime && (isRuntimePlanOpen || isRuntimeWorking);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[26rem]" initialFocus={titleRef} showCloseButton>
        <DialogHeader>
          <DialogTitle ref={titleRef}>
            <span className="flex flex-wrap items-center gap-2.5">
              <ProviderConnectionDialogTitle
                displayName={assistedDisplayName}
                driver={props.provider.driver}
                repairSucceededRecently={props.repairSucceededRecently}
              />
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            {isPi
              ? gt`Manage Pi's runtime and model connections.`
              : isAntigravity
                ? gt`Install Antigravity and connect your Google subscription.`
                : isClaude
                  ? gt`Connect and manage your Claude account.`
                  : isGrok
                    ? gt`Install Grok and connect your existing subscription.`
                    : isDroid
                      ? gt`Install Droid and connect your Factory account.`
                      : isCursor
                        ? gt`Connect and manage your Cursor account.`
                        : props.provider.driver === "codex"
                          ? gt`Connect and manage your existing ChatGPT subscription.`
                          : gt`Manage ${{ provider: assistedDisplayName }}'s runtime and model connections.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel spacing="compact">
          {showManagedRuntime ? (
            <ProviderRuntimeSection
              compact
              disabled={accountActionPending}
              displayName={assistedDisplayName}
              environmentId={props.environmentId}
              initialAction={availableInitialRuntimeAction}
              onActionSucceeded={props.onRuntimeActionSucceeded}
              onPlanOpenChange={setIsRuntimePlanOpen}
              provider={props.provider}
            />
          ) : null}
          {isManagedRuntimeFocused ? null : (
            <AssistedProviderSetupHost
              accountActionDisabled={isRuntimeWorking || isRuntimePlanOpen}
              displayName={props.displayName}
              environmentId={props.environmentId}
              managedRuntimePresentedExternally={showManagedRuntime}
              onAccountActionPendingChange={setAccountActionPending}
              onRepairSucceeded={() => props.onRuntimeActionSucceeded("repair")}
              provider={props.provider}
              surface="management"
            />
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function GenericProviderConnectionDialog(props: ProviderConnectionDialogContentProps) {
  // This dialog shows the sign-in's code or link, so the app-level reminder stays away.
  useProviderSignInSurface({
    environmentId: props.environmentId,
    instanceId: props.provider.instanceId,
  });
  const startConnection = useAtomCommand(serverEnvironment.startProviderConnection, {
    reportFailure: false,
  });
  const cancelConnection = useAtomCommand(serverEnvironment.cancelProviderConnection, {
    reportFailure: false,
  });
  const submitAuthorizationCode = useAtomCommand(
    serverEnvironment.submitProviderAuthorizationCode,
    { reportFailure: false },
  );
  const disconnectProvider = useAtomCommand(serverEnvironment.disconnectProvider, {
    reportFailure: false,
  });
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [localOperation, setLocalOperation] = useState<ProviderConnectionOperation | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [authorizationCode, setAuthorizationCode] = useState("");
  const gt = useGT();
  const messages = useMessages();
  const [isRuntimePlanOpen, setIsRuntimePlanOpen] = useState(
    props.initialRuntimeAction !== undefined,
  );
  const presentation = providerConnectionPresentation(props.provider, messages);
  const isRuntimeWorking = hasActiveProviderRuntimeOperation(props.provider);
  const isConnected = isProviderAccountPresentedAsConnected(props.provider);
  const operation = isConnected
    ? (props.provider.connection?.operation ?? null)
    : (props.provider.connection?.operation ?? localOperation);
  const availableMethods = props.provider.connection?.methods ?? [];
  const preferredMethod = preferredProviderConnectionMethod(props.provider);
  const isWorking = pendingAction !== null || isRuntimeWorking;
  const canCancel = isActiveProviderConnectionOperation(operation);
  const { copyToClipboard } = useCopyToClipboard();

  const [previousInstanceId, setPreviousInstanceId] = useState(props.provider.instanceId);
  if (previousInstanceId !== props.provider.instanceId) {
    setPreviousInstanceId(props.provider.instanceId);
    setLocalOperation(null);
    setLocalError(null);
    setAuthorizationCode("");
    setPendingAction(null);
  }

  const [previousLifecycle, setPreviousLifecycle] = useState(
    () =>
      [
        props.provider.auth.status,
        props.provider.connection?.runtime?.operation?.operationId,
        props.provider.connection?.runtime?.operation?.status,
        props.provider.connection?.runtime?.source,
        props.provider.installed,
      ] as const,
  );
  if (
    !Object.is(previousLifecycle[0], props.provider.auth.status) ||
    !Object.is(previousLifecycle[1], props.provider.connection?.runtime?.operation?.operationId) ||
    !Object.is(previousLifecycle[2], props.provider.connection?.runtime?.operation?.status) ||
    !Object.is(previousLifecycle[3], props.provider.connection?.runtime?.source) ||
    !Object.is(previousLifecycle[4], props.provider.installed)
  ) {
    setPreviousLifecycle([
      props.provider.auth.status,
      props.provider.connection?.runtime?.operation?.operationId,
      props.provider.connection?.runtime?.operation?.status,
      props.provider.connection?.runtime?.source,
      props.provider.installed,
    ]);
    setLocalError(null);
  }

  const accountLabel = providerAccountIdentity(props.provider) ?? props.provider.auth.type ?? null;
  // A failed sign-in, or the reason Reconnect is needed, with a Report beside it. A provider that
  // was never signed in has nothing to report.
  const failure = providerSignInFailure(props.provider, operation);
  const signInFailure = failure?.reason === "signed-out" ? null : failure;
  const acceptsAuthorizationCode = operation?.acceptsAuthorizationCode === true;

  const openAuthorizationPage = async (url: string) => {
    if (!isSafeProviderAuthorizationUrl(url)) {
      setLocalError(gt`Scient refused an invalid or insecure provider sign-in link.`);
      return;
    }
    try {
      await ensureLocalApi().shell.openExternal(url);
    } catch (error) {
      setLocalError(
        providerLifecycleFailureMessage(error, gt`Scient could not open the secure sign-in page.`),
      );
    }
  };

  const start = async (method: ProviderConnectionMethod) => {
    setLocalError(null);
    setPendingAction(method === "codex_device_code" ? "device" : "browser");
    const result = await startConnection({
      environmentId: props.environmentId,
      input: {
        instanceId: props.provider.instanceId,
        method,
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setLocalError(
          providerLifecycleFailureMessage(
            squashAtomCommandFailure(result),
            gt`Scient could not start ${{ provider: props.displayName }} sign in.`,
          ),
        );
      }
      return;
    }
    const returnedProvider = providerFromResult(result.value.providers, props.provider.instanceId);
    const nextOperation = returnedProvider?.connection?.operation ?? null;
    setLocalOperation(nextOperation);
    if (
      nextOperation?.authorizationUrl &&
      nextOperation.authorizationUrlKind !== "manual_fallback"
    ) {
      await openAuthorizationPage(nextOperation.authorizationUrl);
    }
  };

  const cancel = async () => {
    if (!operation) return;
    setLocalError(null);
    setPendingAction("cancel");
    const result = await cancelConnection({
      environmentId: props.environmentId,
      input: {
        instanceId: props.provider.instanceId,
        operationId: operation.operationId,
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setLocalError(
          providerLifecycleFailureMessage(
            squashAtomCommandFailure(result),
            gt`Scient could not cancel sign in.`,
          ),
        );
      }
      return;
    }
    const returnedProvider = providerFromResult(result.value.providers, props.provider.instanceId);
    setLocalOperation(returnedProvider?.connection?.operation ?? null);
  };

  const submitCode = async () => {
    if (!operation || authorizationCode.trim().length === 0) return;
    setLocalError(null);
    setPendingAction("submit-code");
    const result = await submitAuthorizationCode({
      environmentId: props.environmentId,
      input: {
        instanceId: props.provider.instanceId,
        operationId: operation.operationId,
        authorizationCode,
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setLocalError(
          providerLifecycleFailureMessage(
            squashAtomCommandFailure(result),
            gt`Scient could not return the authorization code to ${{ provider: props.displayName }}.`,
          ),
        );
      }
      return;
    }
    setAuthorizationCode("");
    const returnedProvider = providerFromResult(result.value.providers, props.provider.instanceId);
    setLocalOperation(returnedProvider?.connection?.operation ?? null);
  };

  const disconnect = async () => {
    setLocalError(null);
    setPendingAction("disconnect");
    const result = await disconnectProvider({
      environmentId: props.environmentId,
      input: { instanceId: props.provider.instanceId },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setLocalError(
          providerLifecycleFailureMessage(
            squashAtomCommandFailure(result),
            gt`Scient could not sign out of ${{ provider: props.displayName }}.`,
          ),
        );
      }
      return;
    }
    setLocalOperation(null);
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-md" showCloseButton>
        <DialogHeader>
          <DialogTitle>
            <span className="flex flex-wrap items-center gap-2.5">
              <ProviderConnectionDialogTitle
                displayName={props.displayName}
                driver={props.provider.driver}
                repairSucceededRecently={props.repairSucceededRecently}
              />
            </span>
          </DialogTitle>
          <DialogDescription className="sr-only">
            <T>
              Manage the <Var>{props.displayName}</Var> installation and account connection.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel spacing="compact">
          <ProviderRuntimeSection
            disabled={pendingAction !== null}
            environmentId={props.environmentId}
            provider={props.provider}
            displayName={props.displayName}
            initialAction={props.initialRuntimeAction}
            onActionSucceeded={props.onRuntimeActionSucceeded}
            onPlanOpenChange={setIsRuntimePlanOpen}
          />
          {!isRuntimePlanOpen && !isRuntimeWorking ? (
            <div className="contents">
              {isConnected ? (
                <div className="flex items-center justify-between gap-4 rounded-lg border p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <CheckCircle2Icon className="size-5 shrink-0 text-success" aria-hidden />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        <T>Connected</T>
                      </p>
                      <p className="mt-0.5 break-all text-xs text-muted-foreground">
                        {accountLabel ??
                          gt`${{ provider: props.displayName }} reports an authenticated account.`}
                      </p>
                    </div>
                  </div>
                  {props.provider.connection?.canDisconnect ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost-destructive-action"
                      className="me-2 shrink-0 self-end"
                      disabled={isWorking}
                      onClick={() => void disconnect()}
                    >
                      {pendingAction === "disconnect" ? (
                        <LoaderIcon className="animate-spin" />
                      ) : (
                        <LogOutIcon />
                      )}
                      <T>Sign out</T>
                    </Button>
                  ) : null}
                </div>
              ) : isRuntimeWorking || !props.provider.installed ? null : operation &&
                operation.status !== "failed" &&
                operation.status !== "cancelled" ? (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
                    <LoaderIcon
                      className="mt-0.5 size-5 shrink-0 animate-spin text-primary"
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        {operation.status === "verifying"
                          ? gt`Verifying connection`
                          : gt`Finish sign in`}
                      </p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {operation.message}
                      </p>
                    </div>
                  </div>
                  {operation.userCode ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border bg-background p-3">
                      <div>
                        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          <T>Device code</T>
                        </p>
                        <code className="mt-1 block text-base font-semibold tracking-wider text-foreground">
                          {operation.userCode}
                        </code>
                      </div>
                      <Button
                        type="button"
                        size="icon-sm"
                        variant="outline"
                        aria-label={gt`Copy device code`}
                        onClick={() => copyToClipboard(operation.userCode!, undefined)}
                      >
                        <CopyIcon />
                      </Button>
                    </div>
                  ) : null}
                  {operation.authorizationUrl ? (
                    <Button
                      type="button"

                      onClick={() => void openAuthorizationPage(operation.authorizationUrl!)}
                      size="sm"
                      variant="ghost-primary"
                    >
                      <ExternalLinkIcon />
                      {operation.authorizationUrlKind === "manual_fallback"
                        ? gt`Browser didn’t open?`
                        : gt`Open secure sign-in page`}
                    </Button>
                  ) : null}
                  {acceptsAuthorizationCode && operation.status !== "verifying" ? (
                    <div className="space-y-2 pt-1">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        <T>Paste the one-time authorization code shown by the provider.</T>
                      </p>
                      <ProviderAuthorizationCodeForm
                        authorizationCode={authorizationCode}
                        disabled={isWorking}
                        onAuthorizationCodeChange={setAuthorizationCode}
                        onSubmit={() => void submitCode()}
                        providerName={props.displayName}
                        submitting={pendingAction === "submit-code"}
                      />
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex items-start gap-3 rounded-lg border bg-muted/20 p-3">
                    <ShieldCheckIcon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                    <div>
                      <p className="text-sm font-medium text-foreground">{presentation.label}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        {presentation.kind === "not-required"
                          ? gt`This provider is ready without account sign in.`
                          : preferredMethod
                            ? gt`Your browser is the fastest option. Device-code sign in is available when browser callbacks are inconvenient.`
                            : gt`This provider currently uses its own manual setup flow.`}
                      </p>
                    </div>
                  </div>
                  {signInFailure ? (
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {signInFailure.error.message}
                      </p>
                      <ProviderSignInReportButton provider={props.provider} operation={operation} />
                    </div>
                  ) : null}
                </div>
              )}

              {localError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-xs leading-relaxed text-destructive"
                >
                  <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>{localError}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </DialogPanel>
        {!isRuntimePlanOpen &&
        !isRuntimeWorking &&
        !isConnected &&
        (canCancel || (props.provider.installed && preferredMethod)) ? (
          <DialogFooter className="sm:justify-between" variant="bare">
            {canCancel ? (
              <Button
                type="button"
                variant="ghost-destructive-action"

                disabled={isWorking}
                onClick={() => void cancel()}
              >
                {pendingAction === "cancel" ? <LoaderIcon className="animate-spin" /> : <XIcon />}
                <T>Cancel sign in</T>
              </Button>
            ) : (
              <span />
            )}
            {props.provider.installed &&
            !isConnected &&
            !isRuntimeWorking &&
            !canCancel &&
            preferredMethod ? (
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                {availableMethods.includes("codex_device_code") ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isWorking}
                    onClick={() => void start("codex_device_code")}
                  >
                    {pendingAction === "device" ? <LoaderIcon className="animate-spin" /> : null}
                    <T>Use device code</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  disabled={isWorking}
                  onClick={() => void start(preferredMethod)}
                  size="sm"
                  variant="ghost-primary"
                >
                  {pendingAction === "browser" ? (
                    <LoaderIcon className="animate-spin" />
                  ) : (
                    <ExternalLinkIcon />
                  )}
                  <T>Continue in browser</T>
                </Button>
              </div>
            ) : null}
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
