import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderManagedRuntimeAction,
  ProviderRuntimeOperation,
  ProviderRuntimePlan,
  ProviderRuntimeSummary,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CheckCircle2Icon,
  DownloadIcon,
  LoaderIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useContext, useEffect, useRef, useState } from "react";
import { needsProviderCardRepair } from "./providerCard";
import { ManagedInstallContext } from "./onboardingSignIn";

import { ProviderAppUpdateButton } from "../desktopUpdate/ProviderAppUpdateButton";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import type { SettingsRow } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import {
  currentOptimisticProviderValue,
  isManagedRuntimeActionDurablySettled,
  type OptimisticProviderValue,
} from "./optimisticProviderValue";
import { isRuntimePlanStale } from "./isRuntimePlanStale";
import { ProviderRuntimeDiagnosticsDetails } from "./ProviderRuntimeDiagnostics";
import { useNowMinute } from "../../hooks/useNowMinute";
import { describeProviderRuntimeCatalog } from "./providerRuntimeCatalogFreshness";
import {
  cancelRuntimeActionLabel,
  isActiveProviderRuntimeOperation,
  isSelectedManagedRuntimeUnhealthy,
  isUserFacingRuntimeFailure,
  runtimeDownloadPercent,
  needsManagedRuntimeRecovery,
  providerLifecycleFailureMessage,
} from "./providerConnectionPresentation";
import type { MessageResolver } from "~/i18n/messages";

type PendingAction = "plan" | "start" | "cancel" | null;

const RUNTIME_ACTION_TITLES = {
  install: (provider: string) => msg`Install ${{ provider }}`,
  update: (provider: string) => msg`Update ${{ provider }}`,
  repair: (provider: string) => msg`Repair ${{ provider }}`,
  remove: (provider: string) => msg`Remove ${{ provider }}`,
} satisfies Record<ProviderManagedRuntimeAction, (provider: string) => unknown>;
const CANCEL_RETRY_LABELS = {
  install: (provider: string) => msg`Cancel ${{ provider }} install retry`,
  update: (provider: string) => msg`Cancel ${{ provider }} update retry`,
  repair: (provider: string) => msg`Cancel ${{ provider }} repair retry`,
  remove: (provider: string) => msg`Cancel ${{ provider }} remove retry`,
} satisfies Record<ProviderManagedRuntimeAction, (provider: string) => unknown>;
const RETRY_ACTION_NOUNS = {
  install: msg({ context: "noun, the requested runtime action" })`install`,
  update: msg({ context: "noun, the requested runtime action" })`update`,
  repair: msg({ context: "noun, the requested runtime action" })`repair`,
  remove: msg({ context: "noun, the requested runtime action" })`remove`,
} satisfies Record<ProviderManagedRuntimeAction, string | Msg>;
type StartedRuntimeOperation = {
  readonly action: ProviderManagedRuntimeAction;
  readonly operationId: ProviderRuntimeOperation["operationId"];
};
type LocalRuntimeFailure =
  | {
      readonly kind: "plan";
      readonly action: ProviderManagedRuntimeAction;
      readonly message: string;
    }
  | {
      readonly kind: "start";
      readonly action: ProviderManagedRuntimeAction;
      readonly operationId: ProviderRuntimeOperation["operationId"] | null;
      readonly message: string;
    }
  | {
      readonly kind: "operation";
      readonly operationId: ProviderRuntimeOperation["operationId"];
      readonly message: string;
    }
  | {
      readonly kind: "recovery";
      readonly requestId: string;
      readonly message: string;
    };

function runtimeFromResult(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ServerProvider["instanceId"],
): ProviderRuntimeSummary | undefined {
  return providers.find((provider) => provider.instanceId === instanceId)?.connection?.runtime;
}

function localRuntimeFailureMessage(
  failure: LocalRuntimeFailure | null,
  runtime: ProviderRuntimeSummary,
): string | null {
  if (!failure) return null;
  if (failure.kind === "plan") {
    return !isActiveProviderRuntimeOperation(runtime.operation) &&
      runtime.actions.includes(failure.action)
      ? failure.message
      : null;
  }
  if (failure.kind === "start") {
    return runtime.actions.includes(failure.action) &&
      (runtime.operation?.operationId ?? null) === failure.operationId
      ? failure.message
      : null;
  }
  if (failure.kind === "recovery") {
    return runtime.pendingRecovery?.requestId === failure.requestId ? failure.message : null;
  }
  const operation = runtime.operation;
  return operation?.operationId === failure.operationId &&
    isActiveProviderRuntimeOperation(operation)
    ? failure.message
    : null;
}

export function resolveProviderRuntimeForPresentation(
  serverRuntime: ProviderRuntimeSummary | undefined,
  localRuntime: ProviderRuntimeSummary | null,
): ProviderRuntimeSummary | null | undefined {
  if (!serverRuntime) return localRuntime;
  if (!localRuntime) return serverRuntime;
  if (
    serverRuntime.pendingRecovery &&
    localRuntime.pendingRecovery === null &&
    !isActiveProviderRuntimeOperation(localRuntime.operation)
  )
    return localRuntime;
  if (serverRuntime.operation?.operationId === localRuntime.operation?.operationId) {
    return serverRuntime;
  }
  const localOperation = localRuntime.operation;
  if (!localOperation || !isActiveProviderRuntimeOperation(localOperation)) {
    return serverRuntime;
  }
  if (isManagedRuntimeActionDurablySettled(localOperation.action, serverRuntime)) {
    return serverRuntime;
  }
  return localRuntime;
}

/** The qualified-release line, re-rendered each minute so "checked … ago" stays true. */
function ProviderRuntimeCatalogLine({ runtime }: { readonly runtime: ProviderRuntimeSummary }) {
  useNowMinute();
  const messages = useMessages();
  const line = describeProviderRuntimeCatalog(runtime, messages);
  if (!line) return null;
  return (
    <p
      className={cn(
        "mt-0.5 text-xs leading-relaxed",
        line.failed ? "text-warning-foreground" : "text-muted-foreground",
      )}
    >
      {line.text}
    </p>
  );
}

function runtimeSourceLabel(
  runtime: ProviderRuntimeSummary,
  driver: ServerProvider["driver"],
  resolve: MessageResolver,
): string {
  if (driver === "cursor") {
    if (runtime.source === "scient_managed") return resolve(msg("Cursor CLI managed by Scient"));
    if (runtime.source === "system") return resolve(msg("System Cursor CLI"));
    if (runtime.source === "custom") return resolve(msg("Custom Cursor CLI"));
    if (runtime.source === "missing") return resolve(msg("Cursor CLI not installed"));
    return resolve(msg("Cursor CLI status unavailable"));
  }
  if (runtime.source === "registry")
    return resolve(msg("ACP Registry installation managed by Scient"));
  if (runtime.source === "scient_managed") return resolve(msg("Managed by Scient"));
  if (runtime.source === "system") return resolve(msg("System installation"));
  if (runtime.source === "custom") return resolve(msg("Custom installation"));
  if (runtime.source === "missing") return resolve(msg("Provider tool required"));
  return resolve(msg("Provider tool status unavailable"));
}

export function ProviderRuntimeSection(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly compact?: boolean;
  /**
   * `row` renders as a row of the surrounding settings section: no frame of
   * its own, status on the left and actions on the right. `card` (default)
   * frames itself for dialogs. `compact` wins over both.
   */
  readonly presentation?: "card" | "row";
  /** The detail card owns maintenance and diagnostics in its menu and advanced settings. */
  readonly settingsRow?: typeof SettingsRow | undefined;
  readonly disabled?: boolean;
  /** An explicit action clicked before opening this surface, never inferred from provider state. */
  readonly initialAction?: ProviderManagedRuntimeAction | undefined;
  readonly onActionSucceeded?: (action: ProviderManagedRuntimeAction) => void;
  readonly onPlanOpenChange?: (open: boolean) => void;
}) {
  const trackInstall = useContext(ManagedInstallContext);
  const { environmentId, provider, onActionSucceeded, onPlanOpenChange } = props;
  const gt = useGT();
  const messages = useMessages();
  const runtimeDisplayName =
    provider.driver === "cursor" ? `${props.displayName} CLI` : props.displayName;
  const planRuntime = useAtomCommand(serverEnvironment.planProviderRuntime, {
    reportFailure: false,
  });
  const startRuntime = useAtomCommand(serverEnvironment.startProviderRuntime, {
    reportFailure: false,
  });
  const cancelRuntime = useAtomCommand(serverEnvironment.cancelProviderRuntime, {
    reportFailure: false,
  });
  const [pendingAction, setPendingAction] = useState<PendingAction>(() =>
    props.initialAction ? "plan" : null,
  );
  const [preparedPlan, setPreparedPlan] = useState<ProviderRuntimePlan | null>(null);
  const [localRuntimeSnapshot, setLocalRuntimeSnapshot] =
    useState<OptimisticProviderValue<ProviderRuntimeSummary> | null>(null);
  const [localFailure, setLocalFailure] = useState<LocalRuntimeFailure | null>(null);
  const [startedOperation, setStartedOperation] = useState<StartedRuntimeOperation | null>(null);
  const requestingRuntimeRef = useRef(false);
  const startingRuntimeRef = useRef(false);
  const providerInstanceIdRef = useRef(provider.instanceId);
  const initialPlanRequestRef = useRef<string | null>(null);
  const reportedOperationIdRef = useRef<ProviderRuntimeOperation["operationId"] | null>(null);

  const [previousInstanceId, setPreviousInstanceId] = useState(provider.instanceId);
  if (previousInstanceId !== provider.instanceId) {
    setPreviousInstanceId(provider.instanceId);
    setPendingAction(null);
    setPreparedPlan(null);
    setLocalRuntimeSnapshot(null);
    setLocalFailure(null);
    setStartedOperation(null);
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resets plan and operation tracking refs when the provider instance changes
  useEffect(() => {
    if (providerInstanceIdRef.current === provider.instanceId) return;
    providerInstanceIdRef.current = provider.instanceId;
    initialPlanRequestRef.current = null;
    reportedOperationIdRef.current = null;
  }, [provider.instanceId]);

  const serverRuntime = provider.connection?.runtime;
  // A command result bridges the transport delay only while the provider prop
  // is still the exact snapshot from which that command started. Once the
  // provider-status stream replaces it, the canonical server snapshot wins.
  const localRuntime = currentOptimisticProviderValue(localRuntimeSnapshot, provider);
  const serverOperation = serverRuntime?.operation;
  const startedOperationId = startedOperation?.operationId;
  const startedOperationAction = startedOperation?.action;

  const settleStartedOperation = useStableCallback(
    (
      settledOperation: ProviderRuntimeOperation,
      action: ProviderManagedRuntimeAction | undefined,
    ) => {
      setStartedOperation(null);
      if (
        settledOperation.status === "succeeded" &&
        reportedOperationIdRef.current !== settledOperation.operationId
      ) {
        reportedOperationIdRef.current = settledOperation.operationId;
        if (action) onActionSucceeded?.(action);
      }
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles the started runtime operation once the server operation leaves the active state
  useEffect(() => {
    if (!startedOperationId || serverOperation?.operationId !== startedOperationId) return;
    if (isActiveProviderRuntimeOperation(serverOperation)) return;
    settleStartedOperation(serverOperation, startedOperationAction);
  }, [settleStartedOperation, serverOperation, startedOperationAction, startedOperationId]);
  const runtime = resolveProviderRuntimeForPresentation(serverRuntime, localRuntime);

  const operation = runtime?.operation ?? null;
  const runtimeActions = runtime?.actions;
  const activeOperation = isActiveProviderRuntimeOperation(operation) ? operation : null;
  const pendingRecovery = runtime?.pendingRecovery;
  const plan =
    !activeOperation && preparedPlan?.action === "remove" && runtimeActions?.includes("remove")
      ? preparedPlan
      : null;
  const localError = runtime ? localRuntimeFailureMessage(localFailure, runtime) : null;
  const progress = runtimeDownloadPercent(activeOperation);
  const isWorking = pendingAction !== null || props.disabled === true;
  const row = !props.compact && props.presentation === "row";
  /** Padding of a settings row; a card frames itself instead. */
  const frame = (card: string) => (row ? "px-3 py-3 sm:px-4" : card);

  const startPlan = async (nextPlan: ProviderRuntimePlan) => {
    if (startingRuntimeRef.current || !runtimeActions?.includes(nextPlan.action)) return;
    startingRuntimeRef.current = true;
    let actionFailure: { readonly cause: unknown } | undefined;
    finishAction: {
      try {
        const operationId = operation?.operationId ?? null;
        setLocalFailure(null);
        setPendingAction("start");
        let result = await startRuntime({
          environmentId,
          input: {
            instanceId: provider.instanceId,
            action: nextPlan.action,
            catalogRevision: nextPlan.catalogRevision,
          },
        });
        if (
          nextPlan.action !== "remove" &&
          result._tag === "Failure" &&
          !isAtomCommandInterrupted(result) &&
          isRuntimePlanStale(squashAtomCommandFailure(result))
        ) {
          // Refresh once; the explicit action already chose Scient's managed release.
          const replanned = await planRuntime({
            environmentId,
            input: { instanceId: provider.instanceId, action: nextPlan.action },
          });
          result =
            replanned._tag === "Failure"
              ? AsyncResult.failure(replanned.cause)
              : await startRuntime({
                  environmentId,
                  input: {
                    instanceId: provider.instanceId,
                    action: replanned.value.action,
                    catalogRevision: replanned.value.catalogRevision,
                  },
                });
        }
        if (result._tag === "Failure") {
          const failure = isAtomCommandInterrupted(result)
            ? null
            : squashAtomCommandFailure(result);
          setPendingAction(null);
          if (failure) {
            setLocalFailure({
              kind: "start",
              action: nextPlan.action,
              operationId,
              message: providerLifecycleFailureMessage(
                failure,
                gt`Scient could not start the ${{ provider: runtimeDisplayName }} runtime operation.`,
              ),
            });
          }
          {
            break finishAction;
          }
        }
        const nextRuntime = runtimeFromResult(result.value.providers, provider.instanceId);
        const nextOperation = nextRuntime?.operation;
        if (nextOperation?.action === nextPlan.action) {
          if (nextOperation.action === "install") trackInstall?.(nextOperation.operationId);
          if (isActiveProviderRuntimeOperation(nextOperation)) {
            setStartedOperation({
              action: nextPlan.action,
              operationId: nextOperation.operationId,
            });
          } else if (
            nextOperation.status === "succeeded" &&
            reportedOperationIdRef.current !== nextOperation.operationId
          ) {
            reportedOperationIdRef.current = nextOperation.operationId;
            onActionSucceeded?.(nextPlan.action);
          }
        }
        setLocalRuntimeSnapshot(
          nextRuntime ? { baseProvider: provider, value: nextRuntime } : null,
        );
        setPreparedPlan(null);
        onPlanOpenChange?.(false);
        setPendingAction(null);
      } catch (cause) {
        actionFailure = { cause };
      }
    }
    startingRuntimeRef.current = false;
    if (actionFailure) throw actionFailure.cause;
  };

  const requestPlan = useStableCallback(async (action: ProviderManagedRuntimeAction) => {
    if (requestingRuntimeRef.current) return;
    requestingRuntimeRef.current = true;
    let actionFailure: { readonly cause: unknown } | undefined;
    finishAction: {
      try {
        if (isActiveProviderRuntimeOperation(operation) || !runtimeActions?.includes(action)) {
          setPendingAction(null);
          setPreparedPlan(null);
          setLocalFailure(null);
          onPlanOpenChange?.(false);
          {
            break finishAction;
          }
        }
        const needsDecision = action === "remove";
        setLocalFailure(null);
        setPendingAction("plan");
        if (needsDecision) onPlanOpenChange?.(true);
        const planned = await planRuntime({
          environmentId,
          input: { instanceId: provider.instanceId, action },
        });
        // A plan for another action is never started in this one's place.
        const result =
          planned._tag === "Success" && planned.value.action !== action
            ? AsyncResult.failure(
                Cause.fail(new Error("Scient prepared a different runtime action. Try again.")),
              )
            : planned;
        if (result._tag === "Failure") {
          setPendingAction(null);
          onPlanOpenChange?.(false);
          if (!isAtomCommandInterrupted(result)) {
            setLocalFailure({
              kind: "plan",
              action,
              message: providerLifecycleFailureMessage(
                squashAtomCommandFailure(result),
                gt`Scient could not prepare the ${{ provider: runtimeDisplayName }} setup plan.`,
              ),
            });
          }
          {
            break finishAction;
          }
        }
        if (!needsDecision) {
          await startPlan(result.value);
          {
            break finishAction;
          }
        }
        setPendingAction(null);
        setPreparedPlan(result.value);
      } catch (cause) {
        actionFailure = { cause };
      }
    }
    requestingRuntimeRef.current = false;
    if (actionFailure) throw actionFailure.cause;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests the initial runtime plan once per provider instance and action
  useEffect(() => {
    if (!props.initialAction || !runtimeActions) return;
    const requestKey = `${provider.instanceId}:${props.initialAction}`;
    if (initialPlanRequestRef.current === requestKey) return;
    initialPlanRequestRef.current = requestKey;
    void requestPlan(props.initialAction);
  }, [props.initialAction, provider.instanceId, requestPlan, runtimeActions]);

  const discardPlan = useStableCallback(() => {
    setPreparedPlan(null);
    onPlanOpenChange?.(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards a prepared runtime plan when another plan supersedes it
  useEffect(() => {
    if (!preparedPlan || plan) return;
    discardPlan();
  }, [plan, preparedPlan, discardPlan]);

  if (localFailure && !localError) setLocalFailure(null);

  if (!runtime) return null;

  const start = async () => {
    if (!plan) return;
    await startPlan(plan);
  };

  const cancel = async () => {
    if (!activeOperation && !pendingRecovery) return;
    setLocalFailure(null);
    setPendingAction("cancel");
    const result = await cancelRuntime({
      environmentId,
      input: {
        instanceId: provider.instanceId,
        ...(activeOperation
          ? { operationId: activeOperation.operationId }
          : { requestId: pendingRecovery!.requestId }),
      },
    });
    setPendingAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const message = providerLifecycleFailureMessage(
          squashAtomCommandFailure(result),
          gt`Scient could not cancel the ${{ provider: runtimeDisplayName }} runtime operation.`,
        );
        setLocalFailure(
          activeOperation
            ? { kind: "operation", operationId: activeOperation.operationId, message }
            : { kind: "recovery", requestId: pendingRecovery!.requestId, message },
        );
      }
      return;
    }
    const nextRuntime = runtimeFromResult(result.value.providers, provider.instanceId);
    setLocalRuntimeSnapshot(nextRuntime ? { baseProvider: provider, value: nextRuntime } : null);
  };

  if (activeOperation) {
    return (
      <div
        className={
          props.compact
            ? "space-y-4 py-1"
            : cn("space-y-3", frame("rounded-lg border bg-muted/20 p-3"))
        }
      >
        <div className="flex items-start gap-3">
          <LoaderIcon className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">
              {activeOperation.background
                ? `${gt`Downloading in the background`}${progress === null ? "" : ` · ${progress}%`}`
                : activeOperation.message}
            </p>
            {!props.compact ? (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>
                  You can keep using Scient. The previous working runtime remains available until
                  the new copy is verified.
                </T>
              </p>
            ) : null}
          </div>
        </div>
        {!props.compact && progress !== null ? (
          <div
            className="space-y-1"
            role="progressbar"
            aria-label={gt`Provider download progress`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="text-end text-[11px] tabular-nums text-muted-foreground">{progress}%</p>
          </div>
        ) : null}
        {localError ? (
          <p role="alert" className="text-xs leading-relaxed text-destructive">
            {localError}
          </p>
        ) : null}
        <div className={props.compact ? "flex items-center justify-end gap-3 pt-1" : "flex"}>
          {props.compact && progress !== null ? (
            <span
              className="text-xs tabular-nums text-muted-foreground"
              aria-label={gt`Download progress ${{ percent: progress }}%`}
            >
              {progress}%
            </span>
          ) : null}
          <Button
            aria-label={cancelRuntimeActionLabel(
              runtimeDisplayName,
              activeOperation.action,
              messages,
            )}
            type="button"
            size="sm"
            variant={props.compact ? "ghost-destructive-action" : "destructive-outline"}
            disabled={isWorking}
            onClick={() => void cancel()}
          >
            {pendingAction === "cancel" ? <LoaderIcon className="animate-spin" /> : <XIcon />}
            <T>Cancel</T>
          </Button>
        </div>
      </div>
    );
  }

  if ((pendingAction === "plan" || pendingAction === "start") && props.initialAction && !plan) {
    return (
      <div
        className={
          props.compact
            ? "flex items-start gap-3 py-1"
            : cn("flex items-start gap-3", frame("rounded-lg border bg-muted/20 p-3"))
        }
      >
        <LoaderIcon className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
        <div className="min-w-0">
          <p role="status" className="text-sm font-medium text-foreground">
            <T>
              Preparing <Var>{runtimeDisplayName}</Var>…
            </T>
          </p>
        </div>
      </div>
    );
  }

  if (plan) {
    return (
      <div
        className={
          props.compact
            ? "space-y-3 py-1"
            : cn("space-y-3", frame("rounded-lg border border-primary/20 bg-primary/[0.03] p-3"))
        }
      >
        <div className="flex items-start gap-3">
          <TriangleAlertIcon className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">
              <T>
                Remove <Var>{runtimeDisplayName}</Var>?
              </T>
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              <T>
                Only Scient’s managed copy will be removed. Your account and other{" "}
                <Var>{runtimeDisplayName}</Var> installations stay unchanged.
              </T>
            </p>
          </div>
        </div>
        {localError ? (
          <p role="alert" className="text-xs leading-relaxed text-destructive">
            {localError}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost-muted"
            disabled={isWorking}
            onClick={() => {
              setPreparedPlan(null);
              onPlanOpenChange?.(false);
            }}
          >
            <T>Back</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost-destructive-action"
            disabled={isWorking}
            onClick={() => void start()}
          >
            {pendingAction === "start" ? <LoaderIcon className="animate-spin" /> : <Trash2Icon />}
            <T>Remove</T>
          </Button>
        </div>
      </div>
    );
  }

  const terminalOperation =
    operation && !isActiveProviderRuntimeOperation(operation) ? operation : null;
  const providerRuntimeError = needsManagedRuntimeRecovery(provider) ? provider.message : null;
  const statusMessage =
    (terminalOperation?.status === "failed" ? terminalOperation.message : null) ??
    (isSelectedManagedRuntimeUnhealthy(runtime) ? runtime.message : null) ??
    providerRuntimeError ??
    (runtime.source === "missing" &&
    !(provider.driver === "pi" && runtime.actions.includes("install"))
      ? runtime.message
      : null);
  if (props.settingsRow && !pendingRecovery) {
    const Row = props.settingsRow;
    const source = runtimeSourceLabel(runtime, provider.driver, messages);
    const version = runtime.managedVersion ?? provider.version;
    const repair = needsProviderCardRepair(provider);
    const update = runtime.actions.includes("update");
    return (
      <Row
        title={gt`Installation`}
        compactControl
        description={
          version ? (
            <>
              {source} · <bdi dir="ltr">v{version}</bdi>
            </>
          ) : (
            source
          )
        }
        status={
          <>
            {statusMessage ? (
              <div>
                {statusMessage}
                <ProviderAppUpdateButton
                  environmentId={environmentId}
                  requiresAppUpdate={
                    providerRuntimeError === statusMessage ? provider.requiresAppUpdate : undefined
                  }
                />
              </div>
            ) : null}
            {runtime.catalog?.failure || runtime.catalog?.checksDisabled ? (
              <ProviderRuntimeCatalogLine runtime={runtime} />
            ) : null}
            {localError ? (
              <p role="alert" className="text-destructive">
                {localError}
              </p>
            ) : null}
          </>
        }
        control={
          repair ? (
            <Button
              size="compact"
              type="button"
              variant="ghost-primary"
              disabled={isWorking}
              onClick={() => void requestPlan("repair")}
            >
              {pendingAction ? <LoaderIcon className="animate-spin" /> : <WrenchIcon />}
              {gt({ context: "verb, provider runtime action" })`Repair`}
            </Button>
          ) : update ? (
            <Button
              size="compact"
              type="button"
              variant="ghost-primary"
              disabled={isWorking}
              onClick={() => void requestPlan("update")}
            >
              {pendingAction ? <LoaderIcon className="animate-spin" /> : <RefreshCwIcon />}
              {runtime.availableManagedVersion
                ? gt`Update to ${{ version: runtime.availableManagedVersion }}`
                : gt({ context: "verb, provider runtime action" })`Update`}
            </Button>
          ) : undefined
        }
      />
    );
  }
  const statusIcon =
    runtime.source === "missing" ||
    isSelectedManagedRuntimeUnhealthy(runtime) ||
    isUserFacingRuntimeFailure(terminalOperation) ||
    providerRuntimeError ? (
      <TriangleAlertIcon className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
    ) : (
      <CheckCircle2Icon className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
    );
  const presentsCompactUpdateSeparately = props.compact && runtime.actions.includes("update");
  const trailingActions: ReadonlyArray<ProviderManagedRuntimeAction> =
    presentsCompactUpdateSeparately
      ? runtime.actions.filter((action) => action !== "update")
      : runtime.actions;

  return (
    <div
      className={
        props.compact
          ? "space-y-2 border-b pb-3"
          : row
            ? "@container/runtime-row space-y-2 px-3 py-3 sm:px-4"
            : "space-y-3 rounded-lg border p-3"
      }
    >
      {pendingRecovery ? (
        <div className="flex items-start justify-between gap-3" role="status">
          <p className="text-xs leading-relaxed text-muted-foreground">
            <T>
              Scient will retry this requested{" "}
              <Var>{messages(RETRY_ACTION_NOUNS[pendingRecovery.action])}</Var> after{" "}
              <Var>
                <time dateTime={pendingRecovery.nextRetryAt}>
                  {new Date(pendingRecovery.nextRetryAt).toLocaleString()}
                </time>
              </Var>
              .
            </T>
          </p>
          <Button
            aria-label={messages(CANCEL_RETRY_LABELS[pendingRecovery.action](runtimeDisplayName))}
            type="button"
            size="sm"
            variant="ghost-destructive-action"
            disabled={isWorking}
            onClick={() => void cancel()}
          >
            <XIcon />
            <T>Cancel retry</T>
          </Button>
        </div>
      ) : null}
      <div
        className={
          props.compact
            ? "grid grid-cols-[minmax(9rem,1fr)_auto] items-center gap-x-3 gap-y-2"
            : row
              ? "flex flex-col gap-3 @min-[32rem]/runtime-row:grid @min-[32rem]/runtime-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/runtime-row:items-center @min-[32rem]/runtime-row:gap-8"
              : "space-y-3"
        }
      >
        <div className="flex min-w-0 items-start gap-3">
          {statusIcon}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-foreground">
              {runtimeSourceLabel(runtime, provider.driver, messages)}
            </p>
            {provider.driver === "cursor" ? (
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>Optional. Grok Build works without it; some MCP servers use it to sign in.</T>
              </p>
            ) : null}
            {statusMessage ? (
              <div className="mt-0.5 flex items-center gap-2">
                <p className="text-xs leading-relaxed text-muted-foreground">{statusMessage}</p>
                <ProviderAppUpdateButton
                  environmentId={environmentId}
                  requiresAppUpdate={
                    providerRuntimeError === statusMessage ? provider.requiresAppUpdate : undefined
                  }
                />
              </div>
            ) : null}
            <ProviderRuntimeCatalogLine runtime={runtime} />
          </div>
        </div>
        {trailingActions.length > 0 ? (
          <div className={cn("flex flex-wrap justify-end", row ? "gap-2" : "gap-1")}>
            {trailingActions.map((action) => {
              const isSystemManagedSwitch = action === "install" && runtime.source === "system";
              const actionButton = (
                <Button
                  aria-label={
                    isSystemManagedSwitch
                      ? gt`Use Scient-managed ${{ provider: runtimeDisplayName }}`
                      : messages(RUNTIME_ACTION_TITLES[action](runtimeDisplayName))
                  }
                  key={action}
                  type="button"
                  size={props.compact ? "compact" : "sm"}
                  variant={
                    action === "update" || action === "install"
                      ? "ghost-primary"
                      : props.compact
                        ? action === "remove"
                          ? "ghost-destructive-action"
                          : "ghost-muted"
                        : action === "remove"
                          ? "destructive-outline"
                          : "outline"
                  }
                  disabled={isWorking}
                  onClick={() => void requestPlan(action)}
                >
                  {pendingAction === "plan" || pendingAction === "start" ? (
                    <LoaderIcon className="animate-spin" />
                  ) : action === "install" ? (
                    <DownloadIcon />
                  ) : action === "update" ? (
                    <RefreshCwIcon />
                  ) : action === "remove" ? (
                    <Trash2Icon />
                  ) : (
                    <WrenchIcon />
                  )}
                  {action === "install"
                    ? isSystemManagedSwitch
                      ? gt`Use Scient-managed`
                      : gt({ context: "verb, provider runtime action" })`Install`
                    : action === "update"
                      ? gt({ context: "verb, provider runtime action" })`Update`
                      : action === "repair"
                        ? gt({ context: "verb, provider runtime action" })`Repair`
                        : gt({ context: "verb, provider runtime action" })`Remove`}
                </Button>
              );
              return isSystemManagedSwitch ? (
                <Tooltip key={action}>
                  <TooltipTrigger render={actionButton} />
                  <TooltipPopup className="max-w-64" side="top">
                    <div className="space-y-0.5 py-0.5">
                      <p className="font-medium text-foreground">
                        <T>
                          Scient-managed <Var>{runtimeDisplayName}</Var>
                        </T>
                      </p>
                      <p className="leading-relaxed text-muted-foreground">
                        <T>
                          Scient installs and maintains a private copy, including updates and
                          repairs. Your system installation stays unchanged and remains available.
                        </T>
                      </p>
                    </div>
                  </TooltipPopup>
                </Tooltip>
              ) : (
                actionButton
              );
            })}
          </div>
        ) : null}
      </div>
      {localError ? (
        <p role="alert" className="text-xs leading-relaxed text-destructive">
          {localError}
        </p>
      ) : null}
      {presentsCompactUpdateSeparately ? (
        <div className="flex items-center justify-between gap-3 pt-1">
          <div className="min-w-0 flex-1">
            <ProviderRuntimeDiagnosticsDetails
              displayName={runtimeDisplayName}
              provider={provider}
            />
          </div>
          <Button
            className="shrink-0"
            disabled={isWorking}
            onClick={() => void requestPlan("update")}
            size="compact"
            type="button"
            variant="ghost-primary"
          >
            {pendingAction === "plan" || pendingAction === "start" ? (
              <LoaderIcon className="animate-spin" />
            ) : (
              <RefreshCwIcon />
            )}
            <T>Update</T>
          </Button>
        </div>
      ) : (
        <ProviderRuntimeDiagnosticsDetails displayName={runtimeDisplayName} provider={provider} />
      )}
    </div>
  );
}
