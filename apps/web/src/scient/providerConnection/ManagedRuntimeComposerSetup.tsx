import { msg, T, useGT, useMessages } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionAccount,
  ProviderManagedRuntimeAction,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  CheckCircle2Icon,
  DownloadIcon,
  LoaderIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useContext, useState, type ReactNode } from "react";

import { ProviderAppUpdateButton } from "../desktopUpdate/ProviderAppUpdateButton";
import type { Icon } from "../../components/Icons";
import { Button } from "../../components/ui/button";
import {
  AssistedSetupActions,
  AssistedSetupDiagnostics,
  AssistedSetupFrame,
  AssistedSetupStatus,
  AssistedSetupUpdateButton,
  AssistedSetupUpdateStatus,
  ProviderSetupIcon,
} from "./AssistedProviderSetup";
import { ModelPickerOverlayContext } from "./ModelPickerOverlayContext";
import { ConnectModelsButton } from "./ConnectModelsButton";
import { ProviderSignInFailureText } from "./ProviderSignInReport";
import {
  cancelRuntimeActionLabel,
  failedRuntimeOperationMessage,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  managedRuntimeRepairMessage,
  needsManagedRuntimeRecovery,
  providerRuntimeComputerLabel,
  runtimeDownloadPercent,
} from "./providerConnectionPresentation";
import {
  externalProviderUpdate,
  externalProviderUpdateProgress,
  providerUpdateIssue,
  providerUpdateOffer,
  runProviderSetupAction,
  startReviewedProviderRuntimeAction,
} from "./providerLifecycleActions";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

type Pending = "install" | "repair" | "update" | "external-update" | "cancel";

const WORKING_TITLES = {
  install: (provider: string) => msg`Installing ${{ provider }}`,
  repair: (provider: string) => msg`Repairing ${{ provider }}`,
  update: (provider: string) => msg`Updating ${{ provider }}`,
  remove: (provider: string) => msg`Removing ${{ provider }}`,
} satisfies Record<ProviderManagedRuntimeAction, (provider: string) => unknown>;

const ACTION_FAILURES = {
  install: (provider: string) => msg`Scient could not install ${{ provider }}.`,
  repair: (provider: string) => msg`Scient could not repair ${{ provider }}.`,
  update: (provider: string) => msg`Scient could not update ${{ provider }}.`,
  "external-update": (provider: string) => msg`Scient could not update ${{ provider }}.`,
  cancel: (provider: string) => msg`Scient could not cancel ${{ provider }} setup.`,
} satisfies Record<Pending, (provider: string) => unknown>;

/**
 * Composer setup for providers whose only Scient-owned lifecycle is a managed
 * runtime and whose models come from the tool itself or from custom model
 * connections. One frame, one next step; runtime management stays in
 * Settings. Mount with `key={provider.instanceId}` so local state resets.
 */
export function ManagedRuntimeComposerSetup(props: {
  readonly controller: ProviderLifecycleController;
  readonly displayName: string;
  readonly environmentId: EnvironmentId;
  readonly icon: Icon;
  /** Next step when the runtime starts but reports no usable model. */
  readonly modelSetupHint: string;
  readonly renderModelSetupAction?: (appearance: "setup-action" | "setup-secondary") => ReactNode;
  readonly provider: ServerProvider;
  /** The selected model's account, whose sign-in ended: Reconnect signs in to it again. */
  readonly signedOutAccount?: ProviderConnectionAccount | undefined;
}) {
  const overlay = useContext(ModelPickerOverlayContext);
  const ownsOverlay = overlay?.instanceId === props.provider.instanceId;
  const [pending, setPending] = useState<Pending | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const gt = useGT();
  const messages = useMessages();
  const name = props.displayName;
  const runtime = props.provider.connection?.runtime;
  const operation = runtime?.operation ?? null;
  const active = isActiveProviderRuntimeOperation(operation) ? operation : null;
  const updateOffer = providerUpdateOffer(props.provider);
  const externalUpdateProgress = externalProviderUpdateProgress(
    props.provider,
    pending === "external-update",
  );

  const run = (next: Pending) =>
    runProviderSetupAction(
      { setPending, setError: setLocalError },
      next,
      messages(ACTION_FAILURES[next](name)),
      async () => {
        if (next === "cancel") {
          if (active) await props.controller.cancelRuntime(active.operationId);
        } else if (next === "external-update") {
          await props.controller.updateExternalRuntime();
        } else {
          await startReviewedProviderRuntimeAction(props.controller, next);
        }
      },
    );

  /** Models need the tool's own probe, so the entry point waits for it. */
  const connectModels = (appearance: "setup-action" | "setup-secondary") =>
    props.provider.probePending && !ownsOverlay ? null : (
      <AssistedSetupActions key="connect-models">
        {props.renderModelSetupAction ? (
          props.renderModelSetupAction(appearance)
        ) : (
          <ConnectModelsButton
            appearance={appearance}
            environmentId={props.environmentId}
            instanceId={props.provider.instanceId}
          />
        )}
      </AssistedSetupActions>
    );
  const primaryAction = (
    action: "install" | "repair",
    label: string,
    accessibleName: string,
    icon: ReactNode,
  ) => (
    <AssistedSetupActions>
      <Button
        aria-label={accessibleName}
        onClick={() => void run(action)}
        size="sm"
        type="button"
        variant="ghost-primary"
      >
        {icon}
        {label}
      </Button>
    </AssistedSetupActions>
  );

  if (ownsOverlay) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus icon={null} title={gt`Connect models`} body={props.modelSetupHint} />
        {connectModels("setup-action")}
      </AssistedSetupFrame>
    );
  }

  if (active || pending === "install" || pending === "repair" || pending === "update") {
    const action: ProviderManagedRuntimeAction =
      active?.action ?? (pending === "repair" || pending === "update" ? pending : "install");
    const percent = runtimeDownloadPercent(active);
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            localError ??
            (active?.background
              ? gt`Downloading in the background. You can use another agent meanwhile.`
              : (active?.message ?? gt`Preparing ${{ provider: name }}…`))
          }
          icon={<LoaderIcon className="size-5 animate-spin text-primary" />}
          role={localError ? "alert" : "status"}
          title={`${
            active?.background
              ? gt`Getting ${{ provider: name }} ready`
              : messages(WORKING_TITLES[action](name))
          }${percent === null ? "" : ` · ${percent}%`}`}
        />
        {active ? (
          <AssistedSetupActions>
            <Button
              aria-label={cancelRuntimeActionLabel(name, action, messages)}
              disabled={pending === "cancel"}
              onClick={() => void run("cancel")}
              size="sm"
              type="button"
              variant="ghost-destructive-action"
            >
              {pending === "cancel" ? (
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
          name={name}
          provider={props.provider}
          update={externalProviderUpdate(props.provider)}
          working={externalUpdateProgress}
        />
      </AssistedSetupFrame>
    );
  }

  const appUpdateButton = (
    <ProviderAppUpdateButton
      environmentId={props.environmentId}
      requiresAppUpdate={props.provider.requiresAppUpdate}
    />
  );

  if (needsManagedRuntimeRecovery(props.provider)) {
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            <div className="flex items-center gap-2">
              <span>
                {localError ??
                  managedRuntimeRepairMessage(props.provider, name, undefined, messages)}
              </span>
              {!localError ? appUpdateButton : null}
            </div>
          }
          icon={<TriangleAlertIcon className="size-5 text-warning" />}
          role="alert"
          title={gt`${{ provider: name }} needs repair`}
        />
        {runtime?.actions.includes("repair")
          ? primaryAction(
              "repair",
              gt`Repair ${{ provider: name }}`,
              gt`Repair ${{ provider: name }}`,
              <RefreshCwIcon aria-hidden />,
            )
          : null}
        <AssistedSetupDiagnostics displayName={name} provider={props.provider} />
      </AssistedSetupFrame>
    );
  }

  if (!isProviderRuntimePresentedAsInstalled(props.provider)) {
    const error = localError ?? failedRuntimeOperationMessage(operation, "install");
    const canInstall = runtime?.actions.includes("install") ?? false;
    const computer = providerRuntimeComputerLabel(props.provider, messages);
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            error ??
            (canInstall
              ? gt`${{ provider: name }} is not installed on ${{ computer }}.`
              : gt`Assisted installation is not available for ${{ computer }}. You can use an existing ${{ provider: name }} installation.`)
          }
          icon={
            error ? (
              <TriangleAlertIcon className="size-5 text-destructive" />
            ) : (
              <ProviderSetupIcon displayName={props.displayName} driver={props.provider.driver} />
            )
          }
          role={error ? "alert" : undefined}
          title={
            error
              ? gt`${{ provider: name }} installation couldn’t finish`
              : gt`Install ${{ provider: name }}`
          }
        />
        {canInstall
          ? primaryAction(
              "install",
              error
                ? gt`Retry installation`
                : gt({ context: "verb, install the provider" })`Install`,
              error
                ? gt`Retry installation of ${{ provider: name }}`
                : gt`Install ${{ provider: name }}`,
              error ? <RefreshCwIcon aria-hidden /> : <DownloadIcon aria-hidden />,
            )
          : null}
        {error ? <AssistedSetupDiagnostics displayName={name} provider={props.provider} /> : null}
      </AssistedSetupFrame>
    );
  }

  if (props.signedOutAccount) {
    const account = props.signedOutAccount.name;
    const title = gt`${{ account }} is signed out`;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            <ProviderSignInFailureText
              provider={props.provider}
              signedOutAccount={{ message: title }}
            >
              {gt`Sign in to ${{ account }} again to keep using its models.`}
            </ProviderSignInFailureText>
          }
          icon={<TriangleAlertIcon className="size-5 text-warning" />}
          role="alert"
          title={title}
        />
        {connectModels("setup-action")}
      </AssistedSetupFrame>
    );
  }

  if (props.provider.status !== "ready" || props.provider.models.length === 0) {
    const failed = props.provider.status === "error";
    const ModelIcon = props.icon;
    return (
      <AssistedSetupFrame>
        <AssistedSetupStatus
          body={
            failed ? (
              <div className="flex items-center gap-2">
                <span>{props.provider.message ?? gt`Refresh to try again.`}</span>
                {appUpdateButton}
              </div>
            ) : (
              props.modelSetupHint
            )
          }
          icon={
            failed ? (
              <TriangleAlertIcon className="size-5 text-warning" />
            ) : (
              <ModelIcon className="size-5" />
            )
          }
          role={failed ? "alert" : undefined}
          title={
            failed ? gt`Could not load ${{ provider: name }} models` : gt`Connect a model provider`
          }
        />
        {connectModels("setup-action")}
        {failed ? <AssistedSetupDiagnostics displayName={name} provider={props.provider} /> : null}
      </AssistedSetupFrame>
    );
  }

  if (updateOffer) {
    const issue = providerUpdateIssue(props.provider, updateOffer, localError, messages);
    return (
      <AssistedSetupFrame>
        <AssistedSetupUpdateStatus
          issue={issue}
          name={name}
          provider={props.provider}
          update={updateOffer}
        />
        <AssistedSetupActions>
          <AssistedSetupUpdateButton
            name={name}
            onClick={() => void run(updateOffer.path === "external" ? "external-update" : "update")}
            retry={issue !== null}
          />
        </AssistedSetupActions>
        {connectModels("setup-secondary")}
        {issue ? <AssistedSetupDiagnostics displayName={name} provider={props.provider} /> : null}
      </AssistedSetupFrame>
    );
  }

  const managed = runtime?.source === "scient_managed";
  const version = (managed ? runtime?.managedVersion : null) ?? props.provider.version;
  const versionSuffix = version ? ` ${version}` : "";
  return (
    <AssistedSetupFrame>
      <AssistedSetupStatus
        body={
          managed
            ? gt`Using Scient-managed ${{ provider: name }}${{ version: versionSuffix }}.`
            : gt`Using ${{ provider: name }}${{ version: versionSuffix }} installed on ${{ computer: providerRuntimeComputerLabel(props.provider, messages) }}.`
        }
        icon={<CheckCircle2Icon className="size-5 text-success" />}
        title={gt`${{ provider: name }} is ready`}
      />
      {connectModels("setup-action")}
    </AssistedSetupFrame>
  );
}
