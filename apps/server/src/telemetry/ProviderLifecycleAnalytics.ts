import type {
  ProviderRuntimeOperation,
  ProviderStatusCheckFailure,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";

import { analyticsSignInRef } from "./AnalyticsRunRef.ts";

const MAX_INSTANCES = 1_000;

interface Operation {
  readonly key: string;
  readonly action: string;
  readonly stage: string;
  readonly startedAt: string;
  readonly finishedAt: string | null;
  readonly outcome: "completed" | "failed" | "cancelled" | null;
  /** The owner's typed classification of a failure; never derived from its message. */
  readonly failureClass?: string;
  /** Who started a runtime change and how its download went. */
  readonly details?: Readonly<Record<string, unknown>>;
}

interface Snapshot {
  readonly installed: boolean;
  readonly source: string;
  readonly state: ServerProvider["status"];
  readonly readinessKnown: boolean;
  readonly checkFailure: ProviderStatusCheckFailure | "not_authenticated" | undefined;
  readonly runtime: Operation | null;
  readonly connection: Operation | null;
  readonly update: Operation | null;
}

interface Event {
  readonly name: string;
  readonly properties: Readonly<Record<string, unknown>>;
}

type SignInKind = "first" | "reconnect";

/** An operation whose start was reported; a sign-in keeps what its outcome repeats. */
interface AdmittedStart {
  readonly key: string;
  readonly signInKind?: SignInKind;
}

/** A sign-in's start and outcome share its ref and kind, so the two pair. */
function withSignIn(event: Event, start: AdmittedStart): Event {
  return {
    ...event,
    properties: {
      ...event.properties,
      attemptRef: analyticsSignInRef(start.key),
      ...(start.signInKind === undefined ? {} : { signInKind: start.signInKind }),
    },
  };
}

/** A started sign-in that left the snapshot without an outcome: it was dropped. */
function droppedSignIn(provider: string, source: string, last: Operation | null): Event {
  return {
    name: "provider.lifecycle.cancelled",
    properties: {
      provider,
      action: "sign-in",
      source,
      stage: last?.stage ?? "unknown",
      signInPage: last?.details?.signInPage ?? "none",
    },
  };
}

/** How the download went: closed values and numbers the contract buckets, never hosts or paths. */
function downloadDetails(
  download: NonNullable<ProviderRuntimeOperation["download"]>,
): Readonly<Record<string, unknown>> {
  return {
    resumedBytes: download.resumedBytes,
    downloadSource: download.source,
    downloadVariant: download.compressed ? "compressed" : "raw",
    ...(download.sourceKind === undefined ? {} : { sourceKind: download.sourceKind }),
    ...(download.tries === undefined ? {} : { downloadAttempts: download.tries }),
    ...(download.progressPercent === undefined
      ? {}
      : { progressPercent: download.progressPercent }),
    ...(download.bytesPerSecond === undefined ? {} : { bytesPerSecond: download.bytesPerSecond }),
    ...(download.networkKind === undefined ? {} : { networkKind: download.networkKind }),
    ...(download.compressedFailure === undefined
      ? {}
      : { compressedFailure: download.compressedFailure }),
  };
}

/** Older clients cannot decode a new operation failure class, so a stall travels as `timeout`. */
function runtimeFailureClass(
  failureClass: NonNullable<ProviderRuntimeOperation["failureClass"]>,
  download: ProviderRuntimeOperation["download"],
): string {
  return failureClass === "timeout" && download?.networkKind === "stalled"
    ? "stalled"
    : failureClass;
}

function snapshot(provider: ServerProvider): Snapshot {
  const runtime = provider.connection?.runtime;
  const operation = runtime?.operation;
  const connection = provider.connection?.operation;
  const update = provider.updateState;
  return {
    installed: provider.installed,
    source: provider.installed ? (runtime?.source ?? "unknown") : "missing",
    state: provider.status,
    readinessKnown: !provider.statusFromCache && provider.availability !== "unavailable",
    checkFailure:
      provider.connection?.checkFailure ??
      (provider.auth.status === "unauthenticated" ? "not_authenticated" : undefined),
    runtime: operation
      ? {
          key: operation.operationId,
          action: operation.action,
          stage: operation.status,
          startedAt: operation.startedAt,
          finishedAt: operation.finishedAt,
          outcome:
            operation.status === "succeeded"
              ? "completed"
              : operation.status === "failed" || operation.status === "cancelled"
                ? operation.status
                : null,
          ...(operation.failureClass === undefined
            ? {}
            : { failureClass: runtimeFailureClass(operation.failureClass, operation.download) }),
          details: {
            trigger: operation.background ? "background" : "user",
            ...(operation.attempt === undefined ? {} : { attempt: operation.attempt }),
            ...(operation.failedCheck === undefined ? {} : { failedCheck: operation.failedCheck }),
            ...(operation.download === undefined ? {} : downloadDetails(operation.download)),
          },
        }
      : null,
    connection: connection
      ? {
          key: connection.operationId,
          action: "sign-in",
          stage: connection.status,
          startedAt: connection.startedAt,
          finishedAt: connection.finishedAt,
          outcome:
            connection.status === "connected"
              ? "completed"
              : connection.status === "failed" || connection.status === "cancelled"
                ? connection.status
                : null,
          details: {
            ...(connection.status === "failed"
              ? { failureReason: connection.failureReason ?? "unknown" }
              : {}),
            // Later snapshots drop the page; `observe` keeps the one it waited on.
            ...(connection.status === "waiting_for_browser" ||
            connection.status === "waiting_for_device_code"
              ? { signInPage: connection.authorizationUrlKind ?? "none" }
              : {}),
          },
        }
      : null,
    update:
      update?.startedAt && update.status !== "idle"
        ? {
            key: update.startedAt,
            action: "update",
            stage: update.status,
            startedAt: update.startedAt,
            finishedAt: update.finishedAt,
            outcome:
              update.status === "succeeded" || update.status === "unchanged"
                ? "completed"
                : update.status === "failed"
                  ? "failed"
                  : null,
          }
        : null,
  };
}

function lifecycleEvent(
  provider: string,
  source: string,
  previous: Operation | null,
  next: Operation | null,
): Event | null {
  if (!next) return null;
  const sameOperation = previous?.key === next.key;
  if (sameOperation && previous.outcome !== null) return null;
  // A terminal snapshot without an observed start may predate this
  // server session. Never replay it as a new completed operation.
  if (!sameOperation && next.outcome !== null) return null;
  if (sameOperation && next.outcome === null) return null;
  const durationMs =
    next.finishedAt === null ? undefined : Date.parse(next.finishedAt) - Date.parse(next.startedAt);
  return {
    name: `provider.lifecycle.${next.outcome ?? "started"}`,
    properties: {
      provider,
      action: next.action,
      source,
      stage: next.outcome === null ? next.stage : (previous?.stage ?? "unknown"),
      durationMs,
      // The UI message is deliberately not inspected: it can contain paths,
      // credentials, provider output, or URLs. The owner sets the typed class.
      ...(next.outcome === "failed" ? { failureClass: next.failureClass ?? "unknown" } : {}),
      // A sign-in that ended before it waited on any page waited on none.
      ...(next.action === "sign-in" && next.outcome !== null ? { signInPage: "none" } : {}),
      ...next.details,
    },
  };
}

/** A sign-in reports the page it waited on, which its later snapshots no longer carry. */
function keepSignInPage(before: Snapshot | undefined, next: Snapshot): Snapshot {
  const page = before?.connection?.details?.signInPage;
  if (
    page === undefined ||
    next.connection === null ||
    next.connection.key !== before?.connection?.key ||
    next.connection.details?.signInPage !== undefined
  ) {
    return next;
  }
  return {
    ...next,
    connection: { ...next.connection, details: { ...next.connection.details, signInPage: page } },
  };
}

/** Observes canonical snapshots without storing account, path, model, or message data. */
export function createProviderLifecycleAnalyticsMapper() {
  const previous = new Map<string, Snapshot>();
  // Installation analytics is provider-level, not instance-level. A user may
  // configure several instances of one driver, and exposing instance IDs would
  // add unnecessary identity surface. "Installed" therefore means that at
  // least one settled instance of the provider is installed.
  const previousInstallations = new Map<string, boolean>();
  const observedStarts = new Map<
    string,
    Partial<Record<"runtime" | "connection" | "update", AdmittedStart>>
  >();
  // Instances seen signed in this server run, the provider status cache's first snapshot included.
  const signedIn = new Set<string>();
  // Since when each instance has been in warning or error, so a recovery says how long it lasted.
  const brokenSince = new Map<string, number>();
  let initialized = false;

  /**
   * `signedInBefore` lists the instances an earlier run saw signed in, from the credential ledger,
   * so a sign-in after a restart still counts as a reconnect.
   */
  const observe = (
    providers: ReadonlyArray<ServerProvider>,
    signedInBefore: ReadonlySet<string> = new Set(),
    /** The observation time; without it, breaks are not timed. */
    now?: number,
  ): ReadonlyArray<Event> => {
    const events: Event[] = [];
    const present = new Set<string>();
    const presentDrivers = new Set<string>();
    const pendingDrivers = new Set<string>();
    const installations = new Map<string, boolean>();
    const limitedProviders = providers.slice(0, MAX_INSTANCES);

    for (const provider of limitedProviders) {
      const driver = String(provider.driver);
      presentDrivers.add(driver);
      if (provider.probePending) {
        pendingDrivers.add(driver);
        continue;
      }
      installations.set(driver, (installations.get(driver) ?? false) || provider.installed);
    }

    for (const [driver, installed] of installations) {
      // Do not publish a provisional aggregate while any instance of the same
      // provider is still being probed.
      if (pendingDrivers.has(driver)) continue;
      const before = previousInstallations.get(driver);
      if (before === undefined) {
        events.push({
          name: "provider.installation.observed",
          properties: { provider: driver, installed },
        });
      } else if (before !== installed) {
        events.push({
          name: "provider.installation.changed",
          properties: { provider: driver, fromInstalled: before, toInstalled: installed },
        });
      }
      previousInstallations.set(driver, installed);
    }

    for (const driver of previousInstallations.keys())
      if (!presentDrivers.has(driver)) previousInstallations.delete(driver);

    for (const provider of limitedProviders) {
      const id = String(provider.instanceId);
      present.add(id);
      if (provider.probePending) continue;
      const before = previous.get(id);
      const next = keepSignInPage(before, snapshot(provider));
      previous.set(id, next);
      const hadAccount = signedIn.has(id) || signedInBefore.has(id);
      if (provider.auth.status === "authenticated") signedIn.add(id);
      const driver = String(provider.driver);
      const failure =
        (next.state === "error" || next.state === "warning") && next.checkFailure !== undefined
          ? { checkFailure: next.checkFailure }
          : {};
      const firstCheck =
        provider.enabled &&
        next.readinessKnown &&
        next.state !== "disabled" &&
        (!before?.readinessKnown || before.state === "disabled");
      if (firstCheck) {
        events.push({
          name: "provider.readiness.observed",
          properties: {
            provider: driver,
            state: next.state,
            runtimeSource: next.source,
            ...failure,
          },
        });
      }
      // A break starts at the first observed warning or error and ends when the instance is ready
      // again; disabling it or leaving the snapshot drops it unreported.
      const broken = next.state === "error" || next.state === "warning";
      const since = brokenSince.get(id);
      if (!next.readinessKnown || next.state === "disabled") brokenSince.delete(id);
      else if (broken && since === undefined && now !== undefined) brokenSince.set(id, now);
      else if (next.state === "ready") brokenSince.delete(id);
      if (before) {
        if (before.readinessKnown && next.readinessKnown && before.state !== next.state)
          events.push({
            name: "provider.readiness.changed",
            properties: {
              provider: driver,
              from: before.state,
              to: next.state,
              ...failure,
              ...(next.state === "ready" && since !== undefined && now !== undefined
                ? { sinceBrokeMs: Math.max(0, now - since) }
                : {}),
            },
          });
        if (before.source !== next.source)
          events.push({
            name: "provider.runtime.source.changed",
            properties: { provider: driver, from: before.source, to: next.source },
          });
      }
      if (!initialized || !before) continue;
      const admitted = observedStarts.get(id) ?? {};
      observedStarts.set(id, admitted);
      for (const key of ["runtime", "connection", "update"] as const) {
        const started = admitted[key];
        if (key === "connection" && started !== undefined && next.connection?.key !== started.key) {
          events.push(withSignIn(droppedSignIn(driver, before.source, before.connection), started));
          delete admitted[key];
        }
        const event = lifecycleEvent(driver, before.source, before[key], next[key]);
        if (!event) continue;
        let start: AdmittedStart;
        if (event.name === "provider.lifecycle.started") {
          start = {
            key: next[key]!.key,
            ...(key === "connection" ? { signInKind: hadAccount ? "reconnect" : "first" } : {}),
          };
          admitted[key] = start;
        } else {
          const admittedStart = admitted[key];
          if (admittedStart?.key !== next[key]!.key) continue;
          start = admittedStart;
          delete admitted[key];
        }
        events.push(key === "connection" ? withSignIn(event, start) : event);
      }
    }
    for (const key of previous.keys())
      if (!present.has(key)) {
        previous.delete(key);
        observedStarts.delete(key);
        signedIn.delete(key);
        brokenSince.delete(key);
      }
    initialized = true;
    return events;
  };

  return {
    observe,
    clear: () => {
      previous.clear();
      previousInstallations.clear();
      observedStarts.clear();
      signedIn.clear();
      brokenSince.clear();
      initialized = false;
    },
  };
}
