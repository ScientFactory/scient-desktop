import type { FailureOwner } from "@scientfactory/analytics";

/** Compute's typed errors whose `reason` is one of their own closed literals. */
const COMPUTE_ERROR_TAGS: ReadonlySet<string> = new Set([
  "ComputeOperationError",
  "ComputeGatewayError",
]);

/**
 * Who each Compute reason belongs to when an agent's tool call fails on it: a session or run the
 * call named wrongly is its input; a runtime the computer lacks is its environment; a full host,
 * a lost connection or unsaved state is Scient's.
 */
export const COMPUTE_TOOL_CLASS_OWNERS: Readonly<Record<string, FailureOwner>> = {
  compute_session_not_found: "input",
  compute_session_not_running: "input",
  compute_session_terminal: "input",
  compute_session_conflict: "input",
  compute_generation_stale: "input",
  compute_workspace_changed: "input",
  compute_source_not_runnable: "input",
  compute_execution_not_found: "input",
  compute_execution_already_finished: "input",
  compute_execution_conflict: "input",
  compute_project_not_initialized: "input",
  compute_source_invalid: "input",
  compute_runtime_missing: "environment",
  compute_runtime_not_found: "environment",
  compute_runtime_unusable: "environment",
  compute_language_unavailable: "environment",
  compute_capability_missing: "environment",
  compute_queue_full: "scient",
  compute_capacity_reached: "scient",
  compute_transport_failed: "scient",
  compute_persistence_failed: "scient",
  compute_settings_failed: "scient",
  compute_operation_failed: "unknown",
};

/**
 * The closed failure class of a Compute error an agent's tool call failed with, from its typed
 * `reason`; undefined for an error without one. Its message is never read.
 */
export function computeToolFailureClass(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { _tag: tag, reason } = error as { readonly _tag?: unknown; readonly reason?: unknown };
  if (typeof tag !== "string" || !COMPUTE_ERROR_TAGS.has(tag) || typeof reason !== "string")
    return undefined;
  const failureClass = `compute_${reason.replaceAll("-", "_")}`;
  return Object.hasOwn(COMPUTE_TOOL_CLASS_OWNERS, failureClass) ? failureClass : undefined;
}
