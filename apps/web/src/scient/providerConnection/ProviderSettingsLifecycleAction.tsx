import { msg, useGT } from "gt-react";
import type {
  EnvironmentId,
  ProviderConnectionMethod,
  ProviderManagedRuntimeAction,
  ServerProvider,
} from "@t3tools/contracts";
import {
  DownloadIcon,
  KeyRoundIcon,
  LoaderIcon,
  LogInIcon,
  RefreshCwIcon,
  Settings2Icon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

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
import { oneClickSignInMethod } from "./oneClickSignIn";
import { useProviderLifecycleController } from "./useProviderLifecycleController";
import { m } from "~/i18n/messages";

function actionErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : m(msg("The provider action could not be completed."));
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
  const inputNeeded = providerConnectionInputNeeded(
    props.provider.connection?.operation,
    onThisDevice,
  );
  return (
    <ProviderSettingsActions
      displayName={props.displayName}
      onManage={props.onManage}
      labeled={progressLabel === null && inputNeeded === null && action === "manage"}
    >
      {inputNeeded !== null ? (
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
      ) : action === "install" ? (
        <InstallRuntimeButton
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

  const continueSignIn = (provider: ServerProvider) => {
    const operation = provider.connection?.operation;
    // A flow waiting on a code or pairing continues in the setup view; a plain browser
    // sign-in finishes on its own, unless the provider shows a code to paste back.
    if (
      onThisDevice &&
      isActiveProviderConnectionOperation(operation) &&
      (!(
        operation?.status === "waiting_for_browser" && operation.authorizationUrlKind === "primary"
      ) ||
        providerConnectionInputNeeded(operation, onThisDevice) !== null)
    ) {
      props.onManage();
    }
  };

  // From the click the row shows the starting state, like the server's, so this
  // button is replaced at once; the start continues without it.
  const signIn = async () => {
    // On another device the browser cannot reach the provider's 127.0.0.1 return
    // address, so the setup card is shown for pasting the return URL.
    if (!onThisDevice) props.onManage();
    try {
      // The controller opens the sign-in page for this client once it is ready.
      const provider = await controller.startConnection(props.method);
      continueSignIn(provider);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg`Could not sign in to ${{ provider: props.displayName }}`),
          description: actionErrorMessage(error),
        }),
      );
    }
  };

  return (
    <Button onClick={() => void signIn()} size="compact" type="button" variant="ghost-primary">
      {props.retry ? <RefreshCwIcon /> : <LogInIcon />}
      {props.retry ? gt`Retry` : gt`Sign in`}
    </Button>
  );
}

function InstallRuntimeButton(props: {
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
        await controller.startRuntime(plan);
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg`Could not install ${{ provider: props.displayName }}`),
            description: actionErrorMessage(error),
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
    : gt({ context: "verb, provider settings button" })`Install`;
  return (
    <Button
      aria-label={
        pending
          ? gt`Installing ${{ provider: props.displayName }}`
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
