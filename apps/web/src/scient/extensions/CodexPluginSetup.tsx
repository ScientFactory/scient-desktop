import {
  AuthProvidersManageScope,
  type ProviderConnectionOperation,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { MenuItem } from "../../components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentScope } from "../../state/session";
import { AssistedProviderSetupHost } from "../providerConnection/AssistedProviderSetupHost";
import {
  cancelRuntimeActionLabel,
  failedRuntimeOperationMessage,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isProviderRuntimePresentedAsInstalled,
  needsManagedRuntimeRecovery,
  providerRuntimeComputerLabel,
} from "../providerConnection/providerConnectionPresentation";
import {
  runProviderSetupAction,
  startReviewedProviderRuntimeAction,
} from "../providerConnection/providerLifecycleActions";
import type { ProviderSignInKey } from "../providerConnection/providerSignInRequests";
import { useProviderSignInBrowser } from "../providerConnection/useProviderSignInBrowser";
import { useProviderLifecycleController } from "../providerConnection/useProviderLifecycleController";
import { AgentRow } from "./AgentRow";
import { MoreMenu } from "./ExtensionDetailPages";
import { ActionError } from "./ExtensionsFeedback";
import { MutedLine, useExtensionsEnvironment } from "./ExtensionsPage";
import { providerLabel } from "./extensionsView";

/** A saved listing belongs to one instance. A service can use any ready Codex home. */
export function CodexPluginSetup({
  instance,
  optional = false,
}: {
  readonly instance?: ServerProvider;
  readonly optional?: boolean;
}) {
  const { environmentId, providers, providerInventory } = useExtensionsEnvironment();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (providerInventory.readDenied) return <MutedLine>{providerInventory.errors[0]}</MutedLine>;
  if (!canManage)
    return (
      <MutedLine>
        <T>This connection cannot manage agents.</T>
      </MutedLine>
    );
  const candidates = (instance ? [instance] : providers).filter(
    (item) => item.driver === "codex" && item.enabled,
  );
  if (!candidates.length)
    return (
      <MutedLine>
        <T>Requires Codex</T>
      </MutedLine>
    );
  return (
    <div className="divide-y divide-border rounded-xl border bg-card">
      {candidates.map((provider) => (
        <SetupRow
          key={JSON.stringify([environmentId, provider.instanceId])}
          provider={provider}
          named={optional || candidates.length > 1}
        />
      ))}
    </div>
  );
}

function SetupRow({
  provider,
  named,
}: {
  readonly provider: ServerProvider;
  readonly named: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId } = useExtensionsEnvironment();
  const controller = useProviderLifecycleController({ environmentId, provider });
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = { setPending, setError };
  const name = providerLabel(provider);
  const signInSize = useMediaQuery("max-sm") ? "xs" : "sm";
  const runtime = provider.connection?.runtime;
  const operation = provider.connection?.operation;
  const installed = isProviderRuntimePresentedAsInstalled(provider);
  const activeRuntime = isActiveProviderRuntimeOperation(runtime?.operation)
    ? runtime?.operation
    : null;
  const install = activeRuntime?.action === "install" ? activeRuntime : null;
  // The runtime can withdraw Install and start probing before activation finishes.
  const installing = !!install || pending === "install";
  const signInOperation =
    operation && isActiveProviderConnectionOperation(operation) ? operation : null;
  const signingIn = !!signInOperation || pending === "sign-in";
  if (!installing && !signingIn && (needsManagedRuntimeRecovery(provider) || activeRuntime)) {
    return (
      <AssistedProviderSetupHost
        surface="composer"
        environmentId={environmentId}
        provider={provider}
        displayName={name}
      />
    );
  }
  const browser = provider.connection?.methods.includes("codex_browser");
  const device = provider.connection?.methods.includes("codex_device_code");
  const switching = provider.auth.status === "authenticated";
  const signIn = (method: "codex_browser" | "codex_device_code") =>
    runProviderSetupAction(view, "sign-in", gt`Scient could not start Codex sign in.`, async () => {
      if (
        switching &&
        !(await ensureLocalApi().dialogs.confirm(
          gt`Switch ${{ provider: name }} to ChatGPT? This can replace the current sign-in for other apps using the same Codex home.`,
        ))
      )
        return;
      await controller.startConnection(method, switching ? "reauthenticate" : undefined);
    });
  const canInstall = runtime?.actions.includes("install");
  const action = () => {
    if (installing)
      return (
        <span className="flex items-center gap-2">
          <span role="status" className="text-sm text-muted-foreground">
            {gt`Installing…`}
          </span>
          {install ? (
            <Button
              size="sm"
              variant="ghost-muted"
              aria-label={cancelRuntimeActionLabel(name, install.action, messages)}
              disabled={pending !== null}
              onClick={() =>
                void runProviderSetupAction(
                  view,
                  "cancel",
                  gt`Scient could not cancel Codex setup.`,
                  () => controller.cancelRuntime(install.operationId),
                )
              }
            >
              <T>Cancel</T>
            </Button>
          ) : null}
        </span>
      );
    if (signingIn)
      return (
        <SignInProgress
          signInKey={controller.signInKey}
          signInSize={signInSize}
          name={name}
          operation={signInOperation}
          cancelling={pending === "cancel"}
          onCancel={(id) =>
            void runProviderSetupAction(
              view,
              "cancel",
              gt`Scient could not cancel Codex sign in.`,
              () => controller.cancelConnection(id),
            )
          }
        />
      );
    if (provider.probePending)
      return (
        <MutedLine>
          <T>Checking…</T>
        </MutedLine>
      );
    if (!installed && canInstall)
      return (
        <Button
          size="sm"
          variant="ghost-primary"
          disabled={!!pending}
          onClick={() =>
            void runProviderSetupAction(view, "install", gt`Scient could not install Codex.`, () =>
              startReviewedProviderRuntimeAction(controller, "install"),
            )
          }
        >
          {gt`Install Codex`}
        </Button>
      );
    if (!installed || (!browser && !device) || (switching && provider.auth.type === "chatgpt"))
      return (
        <Button
          size="sm"
          variant="ghost-muted"
          disabled={!!pending}
          onClick={() =>
            void runProviderSetupAction(
              view,
              "check",
              gt`Scient could not check Codex.`,
              controller.refresh,
            )
          }
        >
          <T>Check again</T>
        </Button>
      );
    return (
      <span className="flex max-w-full flex-wrap items-center justify-end">
        <Button
          size={signInSize}
          variant="ghost-primary"
          disabled={!!pending}
          onClick={() => void signIn(browser ? "codex_browser" : "codex_device_code")}
        >
          {browser ? gt`Sign in with ChatGPT` : gt`Sign in with device code`}
        </Button>
        {browser && device && !pending ? (
          <MoreMenu label={gt`More options`}>
            <MenuItem onClick={() => void signIn("codex_device_code")}>
              <T>Use device code</T>
            </MenuItem>
          </MoreMenu>
        ) : null}
      </span>
    );
  };
  const missing = !installed && !installing && !signingIn;
  const failure =
    installing || signingIn
      ? null
      : installed
        ? operation?.status === "failed"
          ? operation.message
          : null
        : failedRuntimeOperationMessage(runtime?.operation, "install");
  return (
    <div>
      <AgentRow
        route={{
          driver: provider.driver,
          label: missing && !named ? gt`Requires Codex` : name,
        }}
        iconUrl={undefined}
        lines={
          missing && !canInstall && !provider.probePending ? (
            <span className="block text-xs text-muted-foreground">
              {gt`Assisted installation is not available for ${{ computer: providerRuntimeComputerLabel(provider, messages) }}. You can use an existing Codex installation.`}
            </span>
          ) : null
        }
        action={action()}
      />
      {error || failure ? (
        <div className="px-4 pb-3">
          <ActionError message={error ?? failure ?? null} />
        </div>
      ) : null}
    </div>
  );
}

/** The shared sign-in flow opens the browser. This row only reopens it on request. */
function SignInProgress({
  signInKey,
  signInSize,
  name,
  operation,
  cancelling,
  onCancel,
}: {
  readonly signInKey: ProviderSignInKey;
  readonly signInSize: "xs" | "sm";
  readonly name: string;
  readonly operation: ProviderConnectionOperation | null;
  readonly cancelling: boolean;
  readonly onCancel: (operationId: string) => void;
}) {
  const gt = useGT();
  const browser = useProviderSignInBrowser(signInKey, operation, name);
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const verifying = operation?.status === "verifying";
  const waiting =
    operation?.status === "waiting_for_browser" || operation?.status === "waiting_for_device_code";
  const code = waiting && operation.method === "codex_device_code" ? operation.userCode : undefined;
  const canOpen = waiting && !!operation.authorizationUrl;
  const opening = browser.opening?.status === "opening";
  const opened = browser.opening?.status === "opened";
  const cancelLabel = gt`Cancel Codex sign-in`;
  const openLabel = opened ? gt`Reopen sign-in page` : gt`Open sign-in page`;
  return (
    <span className="flex max-w-full items-center gap-1">
      {canOpen && browser.opening?.error ? (
        <span role="alert" className="sr-only">
          {browser.opening.error}
        </span>
      ) : null}
      {code ? (
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={gt`Copy ${{ provider: name }} device code`}
          onClick={() => copyToClipboard(code)}
        >
          <code dir="ltr" className="select-text font-medium">
            {code}
          </code>
          {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
        </Button>
      ) : null}
      {canOpen && code ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-primary"
                aria-label={openLabel}
                disabled={opening}
                onClick={() => void browser.reopen()}
              />
            }
          >
            <ExternalLinkIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{openLabel}</TooltipPopup>
        </Tooltip>
      ) : canOpen && !opening ? (
        <Button size={signInSize} variant="ghost-primary" onClick={() => void browser.reopen()}>
          {opened ? gt`Finish signing in` : openLabel}
        </Button>
      ) : !code ? (
        <span role="status" className="text-sm text-muted-foreground">
          {verifying ? gt`Checking…` : gt`Opening…`}
        </span>
      ) : null}
      {operation ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={cancelLabel}
                disabled={cancelling}
                onClick={() => onCancel(operation.operationId)}
              />
            }
          >
            <XIcon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{cancelLabel}</TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );
}
