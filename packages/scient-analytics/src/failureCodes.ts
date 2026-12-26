/**
 * Which provider failure codes may leave the computer as `failureCode`. Some adapters pass through
 * a provider's free string, and looking like an identifier does not make it a category, so each
 * provider's known codes are listed and anything else is dropped, never truncated or hashed.
 * The contract applies this list itself, so no caller can widen it.
 */

/** Codes the host itself sets, whatever the provider. */
const HOST_CODES = new Set(["oom_kill", "retry_stalled", "prompt_inactivity", "startup_timeout"]);

/** Scient Agent and Oh My Pi: the agent's error kinds and the OMP host's outcome reasons. */
const OMP_CODES = new Set([
  "cost_cap",
  "openrouter_spending_limit",
  "oauth-expiry",
  "usage-limit",
  "account-policy",
  "auth-failed",
  "content-blocked",
  "payload-rejected",
  "context-overflow",
  "grammar",
  "fast-mode-unsupported",
  "cache-control-unsupported",
  "malformed-function-call",
  "stale-responses-item",
  "thinking-loop",
  "empty-response",
  "provider-finish-error",
  "timeout",
  "network",
  "silent-abort",
  "user-interrupt",
  "abort",
  "transient",
  "process_exit",
  "prompt_result_timeout",
  "drain_busy",
  "idle_confirmation_failed",
  "unconfirmed",
  "command_rejected",
  // No cause from the agent: where the failure's evidence came from.
  "unrecognized_error_kind",
  "prompt_result_error",
  "retry_exhausted",
  "assistant_error",
  "prompt_command_failed",
  "command_timeout",
  "rpc_failed",
]);

/** The Claude Agent SDK's closed assistant-message errors. */
const CLAUDE_ASSISTANT_ERRORS = [
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "billing_error",
  "rate_limit",
  "overloaded",
  "invalid_request",
  "model_not_found",
  "server_error",
  "max_output_tokens",
  "cloud_credential_error",
];

/**
 * Claude Agent SDK result subtypes and terminal reasons, its assistant errors (as
 * `assistant_<error>`), process exits, and Scient's own Claude codes.
 */
const CLAUDE_CODES = new Set([
  "error_max_turns",
  "error_during_execution",
  "error_max_budget_usd",
  "error_max_structured_output_retries",
  "process_killed_by_signal",
  "process_exited_nonzero",
  "claude_mod_ui_unsupported",
  "compaction_failed",
  "claude_request_unanswered",
  "claude_stream_ended",
  "claude_query_failed",
  "sdk_result_error",
  // TerminalReason, minus `completed`.
  "blocking_limit",
  "rapid_refill_breaker",
  "prompt_too_long",
  "image_error",
  "model_error",
  "api_error",
  "malformed_tool_use_exhausted",
  "aborted_streaming",
  "aborted_tools",
  "stop_hook_prevented",
  "hook_stopped",
  "tool_deferred",
  "max_turns",
  "background_requested",
  "budget_exhausted",
  "structured_output_retry_exhausted",
  "tool_deferred_unavailable",
  "turn_setup_failed",
  ...CLAUDE_ASSISTANT_ERRORS.map((error) => `assistant_${error}`),
]);

/** Codex app-server error variants. */
const CODEX_CODES = new Set([
  "contextWindowExceeded",
  "usageLimitExceeded",
  "rateLimitExceeded",
  "serverOverloaded",
  "internalServerError",
  "unauthorized",
  "badRequest",
  "sandboxError",
  "threadRollbackFailed",
  "other",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
  "activeTurnNotSteerable",
  // ChatGPT sharing's own reasons, which Codex relays and `CodexManagedErrors` curates.
  "subscription_sharing_v2_user_not_eligible",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  "subscription_sharing_usage_unavailable",
  "subscription_sharing_unsupported_capability",
  "subscription_sharing_v2_client_not_enabled",
  "subscription_sharing_v2_route_not_supported",
  "subscription_sharing_v2_invalid_user",
  "subscription_sharing_v2_user_unavailable",
  "subscription_sharing_user_not_eligible",
  "subscription_sharing_route_not_supported",
  "subscription_sharing_invalid_user",
  "subscription_sharing_user_unavailable",
  "chatpass_v2_scope_not_authorized",
  "chatpass_v2_invalid_authorization_context",
]);

/** Antigravity: Google's RPC status names, and Scient's harness error categories. */
const ANTIGRAVITY_CODES = new Set([
  "CANCELLED",
  "UNKNOWN",
  "INVALID_ARGUMENT",
  "DEADLINE_EXCEEDED",
  "NOT_FOUND",
  "ALREADY_EXISTS",
  "PERMISSION_DENIED",
  "RESOURCE_EXHAUSTED",
  "FAILED_PRECONDITION",
  "ABORTED",
  "OUT_OF_RANGE",
  "UNIMPLEMENTED",
  "INTERNAL",
  "UNAVAILABLE",
  "DATA_LOSS",
  "UNAUTHENTICATED",
  "QUOTA_EXHAUSTED",
  "mcp_load_failed",
  "harness_error",
]);

/** Droid's turn-end reasons, and Factory's missing-subscription code. */
const DROID_CODES = new Set([
  "model_usage_exhausted",
  "model_rate_limited",
  "model_authentication_failed",
  "model_provider_unreachable",
  "model_provider_unavailable",
  "model_request_rejected",
  "prompt_rejected",
  "no_approver_available",
  "host_resources_exhausted",
  "completion_persistence_failed",
  "structured_output_missing",
  "structured_output_invalid",
  "structured_output_schema_invalid",
  "process_exit",
  "error",
  "no_active_subscription",
]);

const HTTP_CODE = /^http_[1-5]\d\d$/u;
const CLAUDE_API_ERROR_CODE = /^api_error_[1-5]\d\d$/u;

/**
 * The class to report for a failure whose validated code names it more exactly. Scient Agent can
 * end a turn on a usage-limit kind without the cost cap or HTTP 429 its classifier keys on, so
 * that turn says provider_error while its code says usage-limit. Only the report changes: the
 * classifier also drives recovery, which keeps its own class.
 */
export function analyticsFailureClass(
  provider: string,
  failureClass: string,
  failureCode: string | undefined,
): string {
  return (provider === "scient" || provider === "omp") &&
    failureClass === "provider_error" &&
    failureCode === "usage-limit"
    ? "usage_limit"
    : failureClass;
}

/** The code to report for a failure of `provider`, or undefined when it is not a known category. */
export function analyticsFailureCode(provider: string, code: unknown): string | undefined {
  if (typeof code !== "string") return undefined;
  if (HOST_CODES.has(code)) return code;
  switch (provider) {
    case "scient":
    case "omp":
      return OMP_CODES.has(code) || HTTP_CODE.test(code) ? code : undefined;
    case "claudeAgent":
      return CLAUDE_CODES.has(code) || CLAUDE_API_ERROR_CODE.test(code) ? code : undefined;
    case "codex":
      return CODEX_CODES.has(code) ? code : undefined;
    case "antigravity":
      return ANTIGRAVITY_CODES.has(code) ? code : undefined;
    case "droid":
      return DROID_CODES.has(code) ? code : undefined;
    default:
      return undefined;
  }
}

/** What a sign-in failure means for the account, the same for every agent. */
export type AuthFailure = "expired" | "revoked" | "wrong_account" | "plan" | "policy" | "invalid";

const AUTH_FAILURES: Readonly<Record<string, AuthFailure>> = {
  // Scient Agent and Oh My Pi error kinds
  "oauth-expiry": "expired",
  "auth-failed": "invalid",
  "account-policy": "policy",
  // Claude Agent SDK assistant errors
  assistant_authentication_failed: "invalid",
  assistant_cloud_credential_error: "invalid",
  assistant_oauth_org_not_allowed: "wrong_account",
  assistant_account_on_hold: "policy",
  assistant_verification_required: "policy",
  assistant_billing_error: "plan",
  // Codex and ChatGPT sharing
  unauthorized: "invalid",
  chatpass_v2_invalid_authorization_context: "invalid",
  chatpass_v2_scope_not_authorized: "policy",
  subscription_sharing_v2_invalid_user: "wrong_account",
  subscription_sharing_invalid_user: "wrong_account",
  subscription_sharing_v2_user_unavailable: "revoked",
  subscription_sharing_user_unavailable: "revoked",
  subscription_sharing_v2_user_not_eligible: "plan",
  subscription_sharing_user_not_eligible: "plan",
  // Antigravity and Droid
  UNAUTHENTICATED: "invalid",
  PERMISSION_DENIED: "policy",
  model_authentication_failed: "invalid",
  no_active_subscription: "plan",
};

/**
 * The account problem a failed turn reports, from its validated code, or a 401 with no more
 * exact code; undefined when the failure is not about the sign-in. A bare 403 is left out: it
 * also refuses a model, a region or a request, so only a code that names the account counts.
 */
export function analyticsAuthFailure(
  provider: string,
  failureCode: string | undefined,
  httpStatus: number | undefined,
): AuthFailure | undefined {
  const code = analyticsFailureCode(provider, failureCode);
  if (code !== undefined && Object.hasOwn(AUTH_FAILURES, code)) return AUTH_FAILURES[code];
  if (code === "api_error_401" || code === "http_401") return "invalid";
  return httpStatus === 401 ? "invalid" : undefined;
}
