import {
  DEFAULT_PROVIDER_STARTING_MESSAGE,
  type ProviderManagedRuntimeAction,
} from "@t3tools/contracts/providerLifecycle";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import { msg, useMessages, type Msg } from "gt-react";

import {
  hasInstallableCompatibilityRemedy,
  isActiveProviderConnectionOperation,
  isActiveProviderRuntimeOperation,
  isManagedRuntimeBypassed,
  isUserFacingRuntimeFailure,
  isProviderRuntimeOptional,
  isProviderRuntimePresentedAsInstalled,
  needsManagedRuntimeRecovery,
} from "./providerConnectionPresentation";
import type { MessageResolver } from "~/i18n/messages";

import { hasExternalProviderUpdate } from "./providerLifecycleActions";
import { useProviderSignInStartingHere } from "./providerSignInStarting";

export interface ProviderSettingsVersionAdvisory {
  readonly title: string;
  readonly detail: string;
  readonly updateCommand: string | null;
  readonly emphasis: "normal" | "strong";
  readonly targetVersion: string | null;
}

/** Managed copies keep compatibility guidance, with their lifecycle owner supplying updates. */
export function managedVersionAdvisory(
  advisory: ProviderSettingsVersionAdvisory | null,
  usesScientManagedRuntime: boolean,
): ProviderSettingsVersionAdvisory | null {
  return usesScientManagedRuntime
    ? advisory
      ? { ...advisory, updateCommand: null, targetVersion: null }
      : null
    : advisory;
}

export type ProviderSettingsLifecycleActionKind =
  | "runtime"
  | "external-update"
  | "sign-in"
  | "continue"
  | "manage";

export type ProviderSettingsLifecycleKind =
  | "checking"
  | "disabled"
  | "not-installed"
  | "installing"
  | "sign-in-required"
  | "signing-in"
  | "ready"
  | "attention"
  | "failed"
  | "manual";

export interface ProviderSettingsLifecyclePresentation {
  readonly kind: ProviderSettingsLifecycleKind;
  readonly statusLabel: string | null;
  readonly detail: string | null;
  readonly actionLabel: string | null;
  readonly actionKind: ProviderSettingsLifecycleActionKind | null;
  readonly runtimeAction: ProviderManagedRuntimeAction | null;
  readonly busy: boolean;
  /** Download-only progress; not an estimate of the whole operation. */
  readonly downloadPercent?: number;
}

function action(input: {
  readonly kind: ProviderSettingsLifecycleActionKind;
  readonly label: string;
  readonly runtimeAction?: ProviderManagedRuntimeAction;
}) {
  return {
    actionKind: input.kind,
    actionLabel: input.label,
    runtimeAction: input.runtimeAction ?? null,
  } as const;
}

const NO_ACTION = {
  actionKind: null,
  actionLabel: null,
  runtimeAction: null,
} as const;

const RUNTIME_ACTION_LABELS = {
  install: msg({ context: "provider status" })`Installing`,
  update: msg({ context: "provider status" })`Updating`,
  repair: msg({ context: "provider status" })`Repairing`,
  remove: msg({ context: "provider status" })`Removing`,
} satisfies Record<ProviderManagedRuntimeAction, string | Msg>;

/**
 * {@link providerSettingsLifecyclePresentation}, showing a sign-in this client
 * just started as starting from the click.
 */
export function useProviderSettingsLifecyclePresentation(
  environmentId: EnvironmentId,
  provider: ServerProvider | undefined,
  displayName: string,
): ProviderSettingsLifecyclePresentation {
  const startingHere = useProviderSignInStartingHere({
    environmentId,
    instanceId: provider?.instanceId ?? ("" as ServerProvider["instanceId"]),
  });
  const resolve = useMessages();
  return providerSettingsLifecyclePresentation(provider, displayName, {
    startingHere: provider !== undefined && startingHere,
    resolve,
  });
}

export function providerSettingsLifecyclePresentation(
  provider: ServerProvider | undefined,
  displayName: string,
  options: { readonly startingHere?: boolean; readonly resolve: MessageResolver },
): ProviderSettingsLifecyclePresentation {
  const r = options.resolve;
  if (!provider) {
    return {
      kind: "checking",
      statusLabel: null,
      detail: r(msg("Checking installation and sign-in status…")),
      ...NO_ACTION,
      busy: true,
    };
  }
  const runtimeOperation = provider.connection?.runtime?.operation ?? null;
  if (runtimeOperation && isActiveProviderRuntimeOperation(runtimeOperation)) {
    const label = r(
      runtimeOperation.waitingForIdle
        ? msg({ context: "provider status" })`Waiting`
        : runtimeOperation.retrying
          ? msg({ context: "provider status" })`Retrying`
          : runtimeOperation.status === "verifying" || runtimeOperation.status === "testing"
            ? msg({ context: "provider status" })`Verifying`
            : RUNTIME_ACTION_LABELS[runtimeOperation.action],
    );
    const { downloadedBytes, totalBytes } = runtimeOperation;
    const downloadPercent =
      runtimeOperation.status === "downloading" &&
      !runtimeOperation.retrying &&
      downloadedBytes !== undefined &&
      totalBytes !== undefined &&
      Number.isFinite(downloadedBytes) &&
      Number.isFinite(totalBytes) &&
      totalBytes > 0
        ? Math.max(0, Math.min(100, Math.floor((downloadedBytes / totalBytes) * 100)))
        : undefined;
    return {
      kind: "installing",
      statusLabel: label,
      detail: runtimeOperation.message,
      ...action({ kind: "continue", label }),
      busy: true,
      ...(downloadPercent !== undefined ? { downloadPercent } : {}),
    };
  }
  if (!provider.enabled) {
    return {
      kind: "disabled",
      statusLabel: r(msg({ context: "provider status" })`Disabled`),
      detail: r(msg("Hidden from new conversations.")),
      ...action({
        kind: "manage",
        label: r(msg({ context: "verb, provider settings button" })`Manage`),
      }),
      busy: false,
    };
  }
  if (provider.probePending === true) {
    return {
      kind: "checking",
      statusLabel: null,
      detail: null,
      ...NO_ACTION,
      busy: true,
    };
  }
  if (runtimeOperation && isUserFacingRuntimeFailure(runtimeOperation)) {
    return {
      kind: "failed",
      statusLabel: r(msg({ context: "provider status" })`Setup failed`),
      detail: runtimeOperation.message,
      ...action({
        kind: "manage",
        label: r(msg({ context: "provider settings button after a failed setup" })`Failed`),
      }),
      busy: false,
    };
  }
  if (
    !isProviderRuntimePresentedAsInstalled(provider) ||
    (provider.connection?.runtime?.source === "missing" && !isProviderRuntimeOptional(provider))
  ) {
    const canInstall = provider.connection?.runtime?.actions.includes("install") ?? false;
    return {
      kind: "not-installed",
      statusLabel: r(msg({ context: "provider status" })`Not installed`),
      detail:
        provider.driver === "codex"
          ? r(msg("Install Codex to connect your ChatGPT account."))
          : provider.driver === "pi"
            ? r(msg("Install Pi, then configure its model providers."))
            : r(msg`Install ${{ provider: displayName }} to connect your account.`),
      ...(canInstall
        ? action({
            kind: "runtime",
            label: r(msg({ context: "verb, provider settings button" })`Install`),
            runtimeAction: "install",
          })
        : action({
            kind: "manage",
            label: r(msg({ context: "verb, provider settings button" })`Manage`),
          })),
      busy: false,
    };
  }

  if (provider.connection?.runtime?.actions.includes("update")) {
    return {
      kind: "attention",
      statusLabel: r(msg({ context: "provider status" })`Update available`),
      detail: r(msg`A reviewed ${{ provider: displayName }} update is ready to install.`),
      ...action({
        kind: "runtime",
        label: r(msg({ context: "verb, provider settings button" })`Update`),
        runtimeAction: "update",
      }),
      busy: false,
    };
  }
  if (isManagedRuntimeBypassed(provider)) {
    return {
      kind: "attention",
      statusLabel: r(msg`Using system ${{ provider: displayName }}`),
      detail: provider.connection?.runtime?.message ?? null,
      ...action({
        kind: "runtime",
        label: r(msg({ context: "verb, provider settings button" })`Repair`),
        runtimeAction: "repair",
      }),
      busy: false,
    };
  }
  if (hasExternalProviderUpdate(provider)) {
    return {
      kind: "attention",
      statusLabel: r(msg({ context: "provider status" })`Update available`),
      detail:
        provider.versionAdvisory?.message ??
        r(msg`A newer ${{ provider: displayName }} version is available on this computer.`),
      ...action({
        kind: "external-update",
        label: r(msg({ context: "verb, provider settings button" })`Update`),
      }),
      busy: false,
    };
  }
  if (hasInstallableCompatibilityRemedy(provider)) {
    return {
      kind: "attention",
      statusLabel:
        provider.compatibilityAdvisory?.status === "broken"
          ? r(msg("Incompatible version"))
          : r(msg("Unsupported version")),
      detail: r(
        msg`${{
          advisory:
            provider.compatibilityAdvisory?.message ??
            r(msg`This ${{ provider: displayName }} version is not supported.`),
        }} Install Scient's verified ${{ provider: displayName }} to use a supported version; the current installation stays untouched.`,
      ),
      ...action({
        kind: "runtime",
        label: r(msg({ context: "verb, provider settings button" })`Install`),
        runtimeAction: "install",
      }),
      busy: false,
    };
  }
  if (needsManagedRuntimeRecovery(provider)) {
    const canRepair = provider.connection?.runtime?.actions.includes("repair") ?? false;
    return {
      kind: "attention",
      statusLabel: r(msg({ context: "provider status" })`Runtime needs repair`),
      detail: provider.message ?? r(msg`${{ provider: displayName }} could not start correctly.`),
      ...(canRepair
        ? action({
            kind: "runtime",
            label: r(msg({ context: "verb, provider settings button" })`Repair`),
            runtimeAction: "repair",
          })
        : action({
            kind: "manage",
            label: r(msg({ context: "verb, provider settings button" })`Manage`),
          })),
      busy: false,
    };
  }

  if (provider.driver === "pi") {
    const discovered = provider.status === "ready" && provider.models.length > 0;
    return {
      kind: discovered ? "ready" : "manual",
      statusLabel: discovered ? r(msg("Models available")) : r(msg("Configure Pi")),
      detail: provider.message ?? r(msg("Connect a custom model or configure a provider in Pi.")),
      ...action({
        kind: "manage",
        label: r(msg({ context: "verb, provider settings button" })`Manage`),
      }),
      busy: false,
    };
  }
  if (provider.auth.status === "authenticated" || provider.auth.required === false) {
    if (provider.status !== "ready" || provider.models.length === 0) {
      return {
        kind: "attention",
        statusLabel: r(msg({ context: "provider status" })`Needs attention`),
        detail:
          provider.message ??
          r(msg`${{ provider: displayName }} is connected but has no available model.`),
        ...action({
          kind: "manage",
          label: r(msg({ context: "verb, provider settings button" })`Manage`),
        }),
        busy: false,
      };
    }
    return {
      kind: "ready",
      statusLabel: r(msg({ context: "provider status" })`Ready`),
      detail:
        provider.auth.required === false
          ? r(msg("Ready without account sign-in."))
          : (provider.auth.label ?? provider.auth.email ?? r(msg("Account connected."))),
      ...action({
        kind: "manage",
        label: r(msg({ context: "verb, provider settings button" })`Manage`),
      }),
      busy: false,
    };
  }
  const connectionOperation = provider.connection?.operation ?? null;
  // This client's start is in flight and the server has not yet reported it.
  if (options.startingHere && !isActiveProviderConnectionOperation(connectionOperation)) {
    return {
      kind: "signing-in",
      statusLabel: r(msg({ context: "provider status" })`Starting`),
      detail: provider.connection?.startingMessage ?? DEFAULT_PROVIDER_STARTING_MESSAGE,
      ...action({
        kind: "continue",
        label: r(msg({ context: "verb, provider settings button" })`Continue`),
      }),
      busy: true,
    };
  }
  if (connectionOperation?.status === "failed") {
    const canRetrySignIn = (provider.connection?.methods.length ?? 0) > 0;
    return {
      kind: "failed",
      statusLabel: connectionOperation.failedAfterSignIn
        ? r(msg({ context: "provider status" })`Setup failed`)
        : r(msg({ context: "provider status" })`Sign-in failed`),
      // After the sign-in finished, the server's sentence is diagnostic; say what happened.
      detail: connectionOperation.failedAfterSignIn
        ? connectionOperation.method.endsWith("_credentials")
          ? r(msg`Connected, but ${{ provider: displayName }} couldn’t start. Try again.`)
          : r(msg`Signed in, but ${{ provider: displayName }} couldn’t start. Try again.`)
        : connectionOperation.message,
      ...(canRetrySignIn
        ? action({
            kind: "sign-in",
            label: r(msg({ context: "verb, provider settings button" })`Retry`),
          })
        : action({
            kind: "manage",
            label: r(msg({ context: "verb, provider settings button" })`Manage`),
          })),
      busy: false,
    };
  }
  if (connectionOperation && isActiveProviderConnectionOperation(connectionOperation)) {
    return {
      kind: "signing-in",
      statusLabel:
        connectionOperation.status === "verifying"
          ? r(msg({ context: "provider status" })`Verifying`)
          : connectionOperation.status === "starting"
            ? r(msg({ context: "provider status" })`Starting`)
            : r(msg({ context: "provider status" })`Signing in`),
      detail: connectionOperation.message,
      ...action({
        kind: "continue",
        label: r(msg({ context: "verb, provider settings button" })`Continue`),
      }),
      busy: true,
    };
  }
  if ((provider.connection?.methods.length ?? 0) > 0) {
    return {
      kind: "sign-in-required",
      statusLabel: r(msg({ context: "provider status" })`Sign-in required`),
      detail:
        provider.driver === "codex"
          ? r(msg("Connect your ChatGPT account."))
          : provider.driver === "droid"
            ? r(msg("Sign in with your existing Factory subscription."))
            : r(msg("Connect your account.")),
      ...action({
        kind: "sign-in",
        label: r(msg({ context: "verb, provider settings button" })`Sign in`),
      }),
      busy: false,
    };
  }
  return {
    kind: "manual",
    statusLabel: r(msg({ context: "provider status" })`Manual setup`),
    detail: provider.message ?? r(msg("Use the provider's advanced configuration.")),
    ...NO_ACTION,
    busy: false,
  };
}
