import { getMessages, msg, useGT, useMessages } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionMethod,
  ProviderManagedRuntimeAction,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import { hasUsableModel } from "@t3tools/shared/model";
import {
  ClockIcon,
  DownloadIcon,
  KeyRoundIcon,
  LoaderIcon,
  LogInIcon,
  RefreshCwIcon,
  Settings2Icon,
} from "lucide-react";
import { type ReactNode, useRef, useState, useContext, useEffect } from "react";
import { OnboardingSetupContext } from "../onboarding/useOnboardingSignInQueue";
import { OnboardingSignInContext } from "./onboardingSignIn";

import { Button } from "../../components/ui/button";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useProviderSettingsLifecyclePresentation } from "./providerSettingsLifecyclePresentation";
import {
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  providerConnectionInputNeeded,
} from "./providerConnectionPresentation";
import { useEnvironmentIsOnThisDevice } from "./environmentLocality";
import { needsUsableModel } from "./modelSetupState";
import { oneClickSignInMethod } from "./oneClickSignIn";
import { useProviderLifecycleController } from "./useProviderLifecycleController";
import type { MessageResolver } from "~/i18n/messages";

function actionErrorMessage(error: unknown, resolve: MessageResolver): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : resolve(msg("The provider action could not be completed."));
}

interface ProviderSettingsLifecycleActionProps {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly onManage: (runtimeAction?: ProviderManagedRuntimeAction) => void;
  readonly onRunExternalUpdate?: (() => void) | undefined;
  readonly externalUpdateRunning?: boolean | undefined;
}

function resolveProviderSettingsHeaderAction(
  provider: ServerProvider,
): "install" | "sign-in" | "manage" {
  if (
    !provider.enabled ||
    provider.probePending === true ||
    isActiveProviderRuntimeOperation(provider.connection?.runtime?.operation ?? null) ||
    isActiveProviderConnectionOperation(provider.connection?.operation ?? null)
  )
    return "manage";
  const installed = isProviderRuntimePresentedAsInstalled(provider);
  if (!installed && provider.connection?.runtime?.actions.includes("install")) return "install";
  if (
    installed &&
    provider.auth.required !== false &&
    provider.auth.status !== "authenticated" &&
    (provider.connection?.methods.length ?? 0) > 0
  )
    return "sign-in";
  return "manage";
}

export function ProviderSettingsLifecycleAction(props: ProviderSettingsLifecycleActionProps) {
  const action = resolveProviderSettingsHeaderAction(props.provider);
  const signInMethod = action === "sign-in" ? oneClickSignInMethod(props.provider) : null;
  const presentation = useProviderSettingsLifecyclePresentation(
    props.environmentId,
    props.provider,
    props.displayName,
  );
  const gt = useGT();
  const operationActive = presentation.kind === "installing" || presentation.kind === "signing-in";
  const externalUpdateActive =
    props.externalUpdateRunning === true ||
    props.provider.updateState?.status === "queued" ||
    props.provider.updateState?.status === "running";
  const progressLabel = operationActive
    ? presentation.statusLabel
    : externalUpdateActive
      ? gt({ context: "provider status" })`Updating`
      : null;
  const onThisDevice = useEnvironmentIsOnThisDevice(props.environmentId);
  const onboarding = useContext(OnboardingSignInContext);
  const combined =
    onboarding && onThisDevice && props.provider.auth.required !== false
      ? oneClickSignInMethod(props.provider)
      : null;
  const trackInstallation = useInstallSignIn(props);
  const queue = useContext(OnboardingSetupContext);
  const pending = queue?.current.find((job) => job.instanceId === props.provider.instanceId);
  const launching = queue?.live.some((item) => item.instanceId === props.provider.instanceId);
  const inputNeeded = providerConnectionInputNeeded(
    props.provider.connection?.operation,
    onThisDevice,
  );
  return (
    <ProviderSettingsActions
      displayName={props.displayName}
      onManage={props.onManage}
      labeled={
        !pending &&
        !launching &&
        progressLabel === null &&
        inputNeeded === null &&
        action === "manage"
      }
    >
      {pending && queue ? (
        <WaitingSetupAction
          {...props}
          queue={queue}
          pending={pending}
          onThisDevice={onThisDevice}
        />
      ) : inputNeeded !== null ? (
        // The sign-in waits for the user: the button says what to do, not that it is busy.
        <Button
          onClick={() => props.onManage()}
          size="compact"
          type="button"
          variant="ghost-primary"
        >
          <KeyRoundIcon aria-hidden />
          {inputNeeded === "device-code"
            ? gt({ context: "verb, shows a sign-in code" })`Show code`
            : gt({ context: "verb, opens where to paste a sign-in code" })`Enter code`}
        </Button>
      ) : progressLabel !== null ? (
        <ActionDetail detail={operationActive ? presentation.detail : null}>
          <Button
            aria-label={gt`${{ status: progressLabel }} ${{ provider: props.displayName }}`}
            onClick={() => props.onManage()}
            size="compact"
            type="button"
            variant="ghost-primary"
          >
            <LoaderIcon aria-hidden className="animate-spin" />
            <span role="status" className="inline-flex items-baseline gap-1.5">
              {progressLabel}
              {operationActive && presentation.downloadPercent !== undefined ? (
                <span
                  aria-label={gt`Download progress ${{ percent: presentation.downloadPercent }}%`}
                  className="text-[11px] font-normal tabular-nums text-muted-foreground"
                >
                  {presentation.downloadPercent}%
                </span>
              ) : null}
            </span>
          </Button>
        </ActionDetail>
      ) : launching ? (
        <Button
          onClick={() => props.onManage()}
          size="compact"
          type="button"
          variant="ghost-primary"
        >
          <LoaderIcon aria-hidden className="animate-spin" />
          {gt`Signing in`}
        </Button>
      ) : action === "install" ? (
        <InstallRuntimeButton
          thenSignIn={combined !== null}
          onInstallStarted={onboarding && onThisDevice ? trackInstallation : undefined}
          displayName={props.displayName}
          environmentId={props.environmentId}
          onManage={props.onManage}
          provider={props.provider}
        />
      ) : action === "sign-in" ? (
        // After a failed attempt the row retries, with the reason on hover.
        <ActionDetail detail={presentation.kind === "failed" ? presentation.detail : null}>
          {signInMethod ? (
            <BrowserSignInButton
              displayName={props.displayName}
              environmentId={props.environmentId}
              method={signInMethod}
              onManage={props.onManage}
              provider={props.provider}
              retry={presentation.kind === "failed"}
            />
          ) : (
            <Button
              onClick={() => props.onManage()}
              size="compact"
              type="button"
              variant="ghost-primary"
            >
              {presentation.kind === "failed" ? <RefreshCwIcon /> : <LogInIcon />}
              {presentation.kind === "failed" ? gt`Retry` : gt`Sign in`}
            </Button>
          )}
        </ActionDetail>
      ) : null}
    </ProviderSettingsActions>
  );
}

function ProviderSettingsActions(props: {
  readonly children: ReactNode;
  readonly labeled: boolean;
  readonly displayName: string;
  readonly onManage: () => void;
}) {
  const gt = useGT();
  const manageLabel = gt`Manage ${{ provider: props.displayName }}`;
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {props.children}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              aria-label={manageLabel}
              onClick={() => props.onManage()}
              size={props.labeled ? "compact" : "icon-xs"}
              type="button"
              variant="ghost-muted"
            >
              <Settings2Icon />
              {props.labeled ? gt({ context: "verb, provider settings button" })`Manage` : null}
            </Button>
          }
        />
        <TooltipPopup side="top">{manageLabel}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

/** The text behind a row's short label, such as a slow start or why sign-in failed. */
function ActionDetail(props: { readonly detail: string | null; readonly children: ReactNode }) {
  if (!props.detail) return props.children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex">{props.children}</span>} />
      <TooltipPopup side="top">{props.detail}</TooltipPopup>
    </Tooltip>
  );
}

type SetupQueue = NonNullable<React.ContextType<typeof OnboardingSetupContext>>;

function WaitingSetupAction(
  props: ProviderSettingsLifecycleActionProps & {
    readonly queue: SetupQueue;
    readonly pending: SetupQueue["current"][number];
    readonly onThisDevice: boolean;
  },
) {
  const gt = useGT();
  const { queue, pending, onThisDevice } = props;
  const controller = useProviderLifecycleController(props);
  const startNow = () => {
    if (!queue.claim(pending)) return;
    if (!pending.method || !onThisDevice) props.onManage();
    else void startBrowserSignIn(controller, pending.method, props, onThisDevice);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dispatch one local sign-in when the previous browser operation settles
  useEffect(() => {
    if (pending === queue.next && !props.provider.probePending && onThisDevice) startNow();
  }, [pending, queue, onThisDevice, props.provider.probePending, startNow]);
  return (
    <Button onClick={startNow} size="compact" type="button" variant="ghost-primary">
      <ClockIcon aria-hidden />
      {pending.method ? gt`Sign in now` : gt`Set up now`}
    </Button>
  );
}

async function startBrowserSignIn(
  controller: ReturnType<typeof useProviderLifecycleController>,
  method: ProviderConnectionMethod,
  props: Pick<ProviderSettingsLifecycleActionProps, "onManage" | "displayName">,
  onThisDevice: boolean,
) {
  if (!onThisDevice) props.onManage();
  try {
    const provider = await controller.startConnection(method);
    const op = provider.connection?.operation;
    if (
      onThisDevice &&
      isActiveProviderConnectionOperation(op) &&
      (!(op?.status === "waiting_for_browser" && op.authorizationUrlKind === "primary") ||
        providerConnectionInputNeeded(op, onThisDevice) !== null)
    )
      props.onManage();
    return provider;
  } catch (error) {
    const m = await getMessages();
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg`Could not sign in to ${{ provider: props.displayName }}`),
        description: actionErrorMessage(error, m),
      }),
    );
    return undefined;
  }
}

function BrowserSignInButton(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly method: ProviderConnectionMethod;
  readonly onManage: () => void;
  readonly retry: boolean;
}) {
  const controller = useProviderLifecycleController({
    environmentId: props.environmentId,
    provider: props.provider,
  });
  const onThisDevice = useEnvironmentIsOnThisDevice(props.environmentId);
  const gt = useGT();

  const signIn = () => startBrowserSignIn(controller, props.method, props, onThisDevice);

  return (
    <Button onClick={() => void signIn()} size="compact" type="button" variant="ghost-primary">
      {props.retry ? <RefreshCwIcon /> : <LogInIcon />}
      {props.retry ? gt`Retry` : gt`Sign in`}
    </Button>
  );
}

function InstallRuntimeButton(props: {
  readonly thenSignIn: boolean;
  readonly onInstallStarted: ((id: string) => void) | undefined;
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly displayName: string;
  readonly onManage: (runtimeAction?: ProviderManagedRuntimeAction) => void;
}) {
  const controller = useProviderLifecycleController({
    environmentId: props.environmentId,
    provider: props.provider,
  });
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const gt = useGT();
  const m = useMessages();

  const run = async () => {
    // A second click opens details, including before React renders the pending state.
    if (pendingRef.current) {
      props.onManage();
      return;
    }
    pendingRef.current = true;
    setPending(true);
    let actionFailure: { readonly cause: unknown } | undefined;
    try {
      try {
        const plan = await controller.planRuntime("install");
        const started = await controller.startRuntime(plan);
        const install = started?.connection?.runtime?.operation;
        if (install?.action === "install") props.onInstallStarted?.(install.operationId);
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg`Could not install ${{ provider: props.displayName }}`),
            description: actionErrorMessage(error, m),
          }),
        );
      }
    } catch (cause) {
      actionFailure = { cause };
    }
    pendingRef.current = false;
    setPending(false);
    if (actionFailure) throw actionFailure.cause;
  };

  const label = pending
    ? gt({ context: "provider status" })`Installing`
    : props.thenSignIn
      ? gt`Install & sign in`
      : gt({ context: "verb, provider settings button" })`Install`;
  return (
    <Button
      aria-label={
        pending
          ? gt`Installing ${{ provider: props.displayName }}`
          : props.thenSignIn
            ? label
            : gt`Install ${{ provider: props.displayName }}`
      }
      onClick={run}
      size="compact"
      type="button"
      variant={pending ? "ghost-muted" : "ghost-primary"}
    >
      {pending ? <LoaderIcon className="animate-spin" /> : <DownloadIcon />}
      {label}
    </Button>
  );
}

// A renderer that only observes a runtime change must never start a new browser login.
export function useInstallSignIn(props: ProviderSettingsLifecycleActionProps) {
  const queue = useContext(OnboardingSetupContext);
  const onboarding = useContext(OnboardingSignInContext);
  const onThisDevice = useEnvironmentIsOnThisDevice(props.environmentId);
  const action = resolveProviderSettingsHeaderAction(props.provider);
  const combined = oneClickSignInMethod(props.provider);
  const [pendingInstall, setPendingInstall] = useState<{
    id: string;
    method: ProviderConnectionMethod | null;
    instanceId: ServerProvider["instanceId"];
    environmentId: EnvironmentId;
  } | null>(null);
  const consumed = useRef<string | null>(null);
  const controller = useProviderLifecycleController(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- continue only this click's acknowledged installation, once its final provider snapshot arrives
  useEffect(() => {
    if (!pendingInstall || pendingInstall.id === consumed.current) return;
    const runtime = props.provider.connection?.runtime?.operation;
    if (
      pendingInstall.instanceId !== props.provider.instanceId ||
      pendingInstall.environmentId !== props.environmentId ||
      !props.provider.enabled
    ) {
      consumed.current = pendingInstall.id;
      return;
    }
    if (
      runtime?.operationId !== pendingInstall.id ||
      isActiveProviderRuntimeOperation(runtime) ||
      props.provider.probePending
    )
      return;
    consumed.current = pendingInstall.id;
    if (
      runtime.status !== "succeeded" ||
      runtime.action !== "install" ||
      !isProviderRuntimePresentedAsInstalled(props.provider)
    )
      return;
    const schedule = (method: ProviderConnectionMethod | null) => {
      if (queue && onThisDevice) {
        queue.enqueue({
          instanceId: props.provider.instanceId,
          installId: pendingInstall.id,
          method,
        });
      } else if (method === null) props.onManage();
      else void startBrowserSignIn(controller, method, props, onThisDevice);
    };
    // Scient Agent advertises its model accounts separately, with an empty methods array.
    const accounts = props.provider.connection?.accounts;
    if (
      needsUsableModel(props.provider) ||
      (accounts?.length &&
        !accounts.some((account) => account.connected) &&
        !hasUsableModel(props.provider.models))
    ) {
      schedule(null);
      return;
    }
    if (props.provider.auth.status === "authenticated" || props.provider.auth.required === false) {
      onboarding?.installed({
        environmentId: props.environmentId,
        instanceId: props.provider.instanceId,
      });
      return;
    }
    if (!onThisDevice || isActiveProviderConnectionOperation(props.provider.connection?.operation))
      return;
    if (
      combined === null ||
      (pendingInstall.method !== null && combined !== pendingInstall.method)
    ) {
      if ((props.provider.connection?.methods.length ?? 0) > 0) schedule(null);
      return;
    }
    if (action !== "sign-in") return;
    schedule(combined);
  }, [queue, pendingInstall, props, controller, onboarding, action, combined, onThisDevice]);
  return (id: string) =>
    setPendingInstall({
      id,
      method: combined,
      environmentId: props.environmentId,
      instanceId: props.provider.instanceId,
    });
}
