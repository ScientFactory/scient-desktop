import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  getEnvironmentScientAnalyticsStatus,
  recordEnvironmentScientAnalyticsEvent,
} from "@t3tools/client-runtime/state/scient-analytics";
import type { ScientAnalyticsUiEvent, EnvironmentId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef } from "react";
import * as Option from "effect/Option";

import { runtime } from "../../lib/runtime";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import {
  createAnalyticsClientGate,
  type FinishScientUiOperation,
  type ScientUiOperationKind,
} from "./clientGate";

const gate = createAnalyticsClientGate<PreparedConnection>({
  status: (prepared) => runtime.runPromise(getEnvironmentScientAnalyticsStatus(prepared)),
  record: (prepared, event) =>
    runtime.runPromise(recordEnvironmentScientAnalyticsEvent({ prepared, event })),
});

/**
 * Observe current view after consent discovery, not historical clicks. A new `viewKey`, which is
 * never sent, counts the same event again, such as another tab of the same kind.
 * One-off outcomes can keep their receipt across window visibility and reconnections.
 */
export function useScientAnalyticsView(
  event: ScientAnalyticsUiEvent | null,
  explicitEnvironmentId?: EnvironmentId | null,
  viewKey?: string,
  oncePerOpening = false,
) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = explicitEnvironmentId === undefined ? primary : explicitEnvironmentId;
  const prepared = usePreparedConnection(environmentId);
  const connection = Option.getOrNull(prepared);
  const eventKey = event === null ? null : JSON.stringify([viewKey ?? null, event]);
  const sentKey = useRef<string | null>(null);
  const read = useEffectEvent(() => (document.visibilityState === "hidden" ? null : event));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a view observation with the analytics gate plus a document visibilitychange listener, disposed on unmount
  useEffect(() => {
    if (sentKey.current !== eventKey) sentKey.current = null;
    if (connection === null || eventKey === null) return;
    const observation = gate.observeView(
      connection,
      () => (oncePerOpening && sentKey.current === eventKey ? null : read()),
      oncePerOpening
        ? () => {
            sentKey.current = eventKey;
          }
        : undefined,
    );
    document.addEventListener("visibilitychange", observation.refresh);
    return () => {
      observation.dispose();
      document.removeEventListener("visibilitychange", observation.refresh);
    };
  }, [connection, eventKey, oncePerOpening]);
}

export function beginScientUiOperation(
  environmentId: EnvironmentId,
  kind: ScientUiOperationKind,
  trigger: "user" | "agent" | "other" = "user",
): FinishScientUiOperation {
  try {
    const prepared = readPreparedConnection(environmentId);
    return prepared === null ? () => {} : gate.beginOperation(prepared, kind, trigger);
  } catch {
    return () => {};
  }
}

/** Analytics is never allowed to delay or fail the product action being measured. */
export function recordScientAnalytics(
  prepared: PreparedConnection | null,
  event: ScientAnalyticsUiEvent,
): void {
  if (prepared === null) return;
  gate.record(prepared, event);
}

/**
 * The consent context product-level work beginning now belongs to, or undefined when it may not
 * be collected. Its outcome is recorded with `recordScientAnalyticsInContext`.
 */
export function scientAnalyticsProductContext(environmentId: EnvironmentId): string | undefined {
  try {
    const prepared = readPreparedConnection(environmentId);
    return prepared === null ? undefined : gate.productContext(prepared);
  } catch {
    return undefined;
  }
}

/** Records an outcome only under the consent context its work began in; the server checks too. */
export function recordScientAnalyticsInContext(
  environmentId: EnvironmentId,
  context: string,
  event: ScientAnalyticsUiEvent,
): void {
  const prepared = readPreparedConnection(environmentId);
  if (prepared !== null) gate.recordInContext(prepared, context, event);
}

export function useRecordScientAnalytics() {
  const environmentId = usePrimaryEnvironmentId();
  const prepared = usePreparedConnection(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- primes the imperative analytics gate whenever the prepared connection changes
  useEffect(() => {
    if (Option.isSome(prepared)) gate.prime(prepared.value);
  }, [prepared]);
  return (event: ScientAnalyticsUiEvent) => {
    recordScientAnalytics(
      environmentId === null ? null : readPreparedConnection(environmentId),
      event,
    );
  };
}

/** Bind a committed dictation to its original connection and consent context. */
export function useBeginVoiceAnalytics(explicitEnvironmentId?: EnvironmentId) {
  const primary = usePrimaryEnvironmentId();
  const environmentId = explicitEnvironmentId ?? primary;
  const prepared = usePreparedConnection(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- primes the imperative analytics consent cache when the bound connection changes
  useEffect(() => {
    if (Option.isSome(prepared)) gate.prime(prepared.value);
  }, [prepared]);
  return () => {
    const connection = environmentId === null ? null : readPreparedConnection(environmentId);
    return connection === null ? () => {} : gate.beginVoiceOperation(connection);
  };
}

/** The same binding outside React: a dictation's events go to the connection it began on. */
export function beginVoiceAnalytics(
  environmentId: EnvironmentId,
): (event: ScientAnalyticsUiEvent) => void {
  try {
    const connection = readPreparedConnection(environmentId);
    return connection === null ? () => {} : gate.beginVoiceOperation(connection);
  } catch {
    return () => {};
  }
}
