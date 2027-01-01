import { msg } from "gt-react";
import type {
  ProviderConnectionMethod,
  ProviderConnectionOperation,
  ProviderManagedRuntimeAction,
  ProviderRuntimeOperation,
  ProviderRuntimeSummary,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { MessageResolver } from "~/i18n/messages";

const TERMINAL_CONNECTION_STATUSES = new Set<ProviderConnectionOperation["status"]>([
  "connected",
  "failed",
  "cancelled",
]);

const TERMINAL_RUNTIME_STATUSES = new Set<ProviderRuntimeOperation["status"]>([
  "succeeded",
  "failed",
  "cancelled",
]);

/** `label` is in the UI language, from the resolver the caller passes. */
export type ProviderConnectionPresentation = {
  readonly kind:
    | "unavailable"
    | "not-installed"
    | "setting-up"
    | "not-required"
    | "connected"
    | "connecting"
    | "not-connected"
    | "unsupported";
  readonly label: string;
};

export function isActiveProviderConnectionOperation(
  operation: ProviderConnectionOperation | null | undefined,
): boolean {
  return (
    operation !== null &&
    operation !== undefined &&
    !TERMINAL_CONNECTION_STATUSES.has(operation.status)
  );
}

/**
 * What an active sign-in waits for the user to do in Scient: read a device code to type on the
 * provider's page, or paste back what the provider shows. A redirect URL needs pasting only on
 * another device, where the provider cannot reach the server's local return address.
 */
export function providerConnectionInputNeeded(
  operation: ProviderConnectionOperation | null | undefined,
  onThisDevice: boolean,
): "device-code" | "code" | null {
  if (
    !operation ||
    !isActiveProviderConnectionOperation(operation) ||
    operation.status === "starting" ||
    operation.status === "verifying"
  ) {
    return null;
  }
  if (operation.userCode !== undefined) return "device-code";
  if (operation.acceptsAuthorizationCode !== true) return null;
  return operation.authorizationResponseKind === "callback_url" && onThisDevice ? null : "code";
}

export function isActiveProviderRuntimeOperation(
  operation: ProviderRuntimeOperation | null | undefined,
): boolean {
  return (
    operation !== null &&
    operation !== undefined &&
    !TERMINAL_RUNTIME_STATUSES.has(operation.status)
  );
}

/** An update Scient runs on its own switches over quietly, so it shows nowhere as an update. */
export function activeProviderRuntimeUpdateOperation(
  runtime: ProviderRuntimeSummary | null | undefined,
): ProviderRuntimeOperation | null {
  const operation = runtime?.operation;
  return operation?.action === "update" &&
    !operation.background &&
    isActiveProviderRuntimeOperation(operation)
    ? operation
    : null;
}

/** How much of the download has arrived, while one is running. */
export function runtimeDownloadPercent(
  operation: ProviderRuntimeOperation | null | undefined,
): number | null {
  return operation?.downloadedBytes !== undefined && operation.totalBytes !== undefined
    ? Math.min(100, Math.round((operation.downloadedBytes / operation.totalBytes) * 100))
    : null;
}

/** A failure the user should see: one from a change Scient started on its own stays quiet. */
export function isUserFacingRuntimeFailure(
  operation: ProviderRuntimeOperation | null | undefined,
): boolean {
  return operation?.status === "failed" && !operation.background;
}

export function providerLifecycleFailureMessage(value: unknown, fallback: string): string {
  if (
    value !== null &&
    typeof value === "object" &&
    "message" in value &&
    typeof value.message === "string" &&
    value.message.trim().length > 0
  ) {
    return value.message;
  }
  return fallback;
}

const CANCEL_RUNTIME_ACTION_LABELS = {
  install: (provider: string) => msg`Cancel ${{ provider }} installation`,
  update: (provider: string) => msg`Cancel ${{ provider }} update`,
  repair: (provider: string) => msg`Cancel ${{ provider }} repair`,
  remove: (provider: string) => msg`Cancel ${{ provider }} removal`,
} satisfies Record<ProviderManagedRuntimeAction, (provider: string) => unknown>;

/** The accessible name of a short "Cancel" button that stops a runtime operation. */
export function cancelRuntimeActionLabel(
  displayName: string,
  action: ProviderManagedRuntimeAction,
  resolve: MessageResolver,
): string {
  return resolve(CANCEL_RUNTIME_ACTION_LABELS[action](displayName));
}

/** The message of a runtime operation that failed while doing `action`. */
export function failedRuntimeOperationMessage(
  operation: ProviderRuntimeOperation | null | undefined,
  action: ProviderManagedRuntimeAction,
): string | null {
  return isUserFacingRuntimeFailure(operation) && operation?.action === action
    ? operation.message
    : null;
}

/**
 * Why a managed runtime needs repair: a repair that failed, else the
 * provider's current error. An earlier failed install or update says nothing
 * about the runtime's present state.
 */
export function managedRuntimeRepairMessage(
  provider: ServerProvider,
  displayName: string,
  operation: ProviderRuntimeOperation | null | undefined = provider.connection?.runtime?.operation,
  resolve: MessageResolver,
): string {
  return (
    failedRuntimeOperationMessage(operation, "repair") ??
    provider.message ??
    resolve(msg`${{ provider: displayName }}’s private runtime could not start.`)
  );
}

/** "this Mac", a noun phrase the setup sentences take as `{computer}`. */
export function providerRuntimeComputerLabel(
  provider: ServerProvider,
  resolve: MessageResolver,
): string {
  const target = provider.connection?.runtime?.target;
  if (target?.startsWith("darwin-")) return resolve(msg("this Mac"));
  if (target?.startsWith("win32-")) return resolve(msg("this Windows computer"));
  if (target?.startsWith("linux-")) return resolve(msg("this Linux computer"));
  return resolve(msg("this computer"));
}

export function providerAccountIdentity(provider: ServerProvider): string | null {
  return provider.auth.email?.trim() || provider.auth.label?.trim() || null;
}

/**
 * A runtime change that is under way. One that waits for the provider to go
 * idle has changed nothing yet: the provider works as before and its account
 * can still be signed in or out, so it does not count.
 */
export function hasActiveProviderRuntimeOperation(provider: ServerProvider | undefined): boolean {
  const operation = provider?.connection?.runtime?.operation;
  return isActiveProviderRuntimeOperation(operation) && operation?.waitingForIdle !== true;
}

/**
 * A successful runtime operation can reach the provider stream one event
 * before the next probe updates `installed`. Treat the authoritative managed
 * runtime selection as installed so the UI hands off directly to account
 * setup instead of flashing an unusable install state.
 */
export function isProviderRuntimePresentedAsInstalled(
  provider: ServerProvider | undefined,
): boolean {
  return provider?.installed === true || provider?.connection?.runtime?.source === "scient_managed";
}

/** Cursor's runtime is an optional CLI; its conversations use the SDK bundled with Scient. */
export function isProviderRuntimeOptional(provider: Pick<ServerProvider, "driver">): boolean {
  return provider.driver === "cursor";
}

export function isProviderAccountConnected(provider: ServerProvider | undefined): boolean {
  return provider?.auth.status === "authenticated";
}

const CONNECTION_LABELS = {
  unavailable: msg("Unavailable"),
  "setting-up": msg("Setting up"),
  "not-installed": msg("Tool not installed"),
  "not-required": msg("No sign-in needed"),
  connected: msg("Connected"),
  connecting: msg("Connecting"),
  "not-connected": msg("Not connected"),
  unsupported: msg("Manual setup"),
} satisfies Record<ProviderConnectionPresentation["kind"], string>;

/** Where the provider's connection stands, without the words for it. */
export function providerConnectionKind(
  provider: ServerProvider | undefined,
): ProviderConnectionPresentation["kind"] {
  if (!provider || !provider.enabled || provider.availability === "unavailable") {
    return "unavailable";
  }
  if (hasActiveProviderRuntimeOperation(provider)) return "setting-up";
  if (!isProviderRuntimePresentedAsInstalled(provider)) return "not-installed";
  if (provider.auth.required === false) return "not-required";
  if (provider.auth.status === "authenticated") return "connected";
  if (isActiveProviderConnectionOperation(provider.connection?.operation)) return "connecting";
  if ((provider.connection?.methods.length ?? 0) > 0) return "not-connected";
  return "unsupported";
}

export function providerConnectionPresentation(
  provider: ServerProvider | undefined,
  resolve: MessageResolver,
): ProviderConnectionPresentation {
  const kind = providerConnectionKind(provider);
  return { kind, label: resolve(CONNECTION_LABELS[kind]) };
}

export function shouldShowProviderLifecycleSetupInComposer(
  provider: ServerProvider | undefined,
  runtime: ProviderRuntimeSummary | null | undefined = provider?.connection?.runtime,
): boolean {
  const kind = providerConnectionKind(provider);
  return (
    kind === "not-installed" ||
    (kind === "setting-up" && activeProviderRuntimeUpdateOperation(runtime) === null) ||
    kind === "not-connected" ||
    kind === "connecting"
  );
}

/**
 * Whether the composer names this provider as the sign-in to renew. A chat that runs on it, or a
 * new chat whose draft or project chose it, says which one; a provider Scient picked on its own
 * leaves the choice of AI open.
 */
export function composerNamesProviderToReconnect(
  provider: ServerProvider,
  chosen: { readonly lockedToProvider: boolean; readonly requested: boolean },
): boolean {
  if (!chosen.lockedToProvider && !chosen.requested) return false;
  const kind = providerConnectionKind(provider);
  return kind === "not-connected" || kind === "connecting";
}

export function isProviderAccountPresentedAsConnected(
  provider: ServerProvider | undefined,
): boolean {
  return (
    providerConnectionKind(provider) === "connected" ||
    (hasActiveProviderRuntimeOperation(provider) && isProviderAccountConnected(provider))
  );
}

export function canManageProviderLifecycle(provider: ServerProvider | undefined): boolean {
  const runtime = provider?.connection?.runtime;
  if (runtime) return true;
  const kind = providerConnectionKind(provider);
  return (
    kind === "setting-up" ||
    kind === "connected" ||
    kind === "connecting" ||
    kind === "not-connected"
  );
}

/**
 * A managed executable can still exist while its provider probe proves that it
 * no longer starts correctly. Route that state to runtime recovery instead of
 * presenting account sign-in as the next action.
 */
/**
 * The installed private runtime failed its capability check, so a healthy
 * system runtime is standing in for it until the private copy is repaired or
 * updated.
 */
export function isManagedRuntimeBypassed(provider: ServerProvider | undefined): boolean {
  const runtime = provider?.connection?.runtime;
  return (
    runtime?.source === "system" &&
    runtime.managedVersion !== null &&
    runtime.actions.includes("repair")
  );
}

/** An installed runtime version this release does not support, which Scient can replace. */
export function hasInstallableCompatibilityRemedy(provider: ServerProvider | undefined): boolean {
  const status = provider?.compatibilityAdvisory?.status;
  return (
    (status === "unsupported" || status === "broken") &&
    (provider?.connection?.runtime?.actions.includes("install") ?? false)
  );
}

/** The selected Scient-managed runtime itself reports that it needs repair, whatever its provider says. */
export function isSelectedManagedRuntimeUnhealthy(runtime: ProviderRuntimeSummary): boolean {
  return runtime.source === "scient_managed" && runtime.healthy === false;
}

/** Provider execution errors can diagnose its runtime; Cursor SDK errors cannot diagnose its CLI. */
export function needsManagedRuntimeRecovery(provider: ServerProvider | undefined): boolean {
  const runtime = provider?.connection?.runtime;
  return (
    provider?.driver !== "cursor" &&
    runtime?.source === "scient_managed" &&
    runtime.healthy !== true &&
    provider?.status === "error" &&
    provider.auth.status !== "unauthenticated"
  );
}

export function preferredProviderConnectionMethod(
  provider: ServerProvider,
): ProviderConnectionMethod | undefined {
  const methods = provider.connection?.methods ?? [];
  return methods.includes("codex_browser")
    ? "codex_browser"
    : methods.includes("claude_subscription")
      ? "claude_subscription"
      : methods.includes("antigravity_google")
        ? "antigravity_google"
        : methods.includes("antigravity_credentials")
          ? "antigravity_credentials"
          : methods.includes("droid_device_pairing")
            ? "droid_device_pairing"
            : methods.includes("cursor_browser")
              ? "cursor_browser"
              : methods.includes("codex_device_code")
                ? "codex_device_code"
                : methods.includes("claude_console")
                  ? "claude_console"
                  : undefined;
}

export function isSafeProviderAuthorizationUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
