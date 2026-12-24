import { describe, expect, it } from "vite-plus/test";

import {
  classifyOmpTurnOutcome,
  type OmpTurnEvidence,
  type OmpTurnVerdict,
} from "./OmpTurnOutcome.ts";
import { ompTarget } from "./OmpTarget.ts";

const terminal = { settlement: "terminal" } as const;

const cases: ReadonlyArray<readonly [string, OmpTurnEvidence, OmpTurnVerdict]> = [
  [
    "a spending cap needs the user, not a retry",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "Session cost cap reached",
      promptErrorCode: "cost_cap",
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "Session cost cap reached",
      failureClass: "usage_limit",
      failureCode: "cost_cap",
    },
  ],
  [
    "the most specific of several kinds names the failure, beside its status",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "429 Usage limit reached",
      promptHttpStatus: 429,
      promptErrorKinds: ["transient", "usage-limit"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "429 Usage limit reached",
      failureClass: "usage_limit",
      failureCode: "usage-limit",
      httpStatus: 429,
    },
  ],
  [
    "a billing failure without a reset time keeps the provider's message as an ordinary failure",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "400 Your credit balance is too low to access the Anthropic API.",
      promptHttpStatus: 400,
      promptErrorKinds: ["usage-limit"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "400 Your credit balance is too low to access the Anthropic API.",
      failureCode: "usage-limit",
      httpStatus: 400,
    },
  ],
  [
    "a server overload labelled as a usage limit is not the account's limit",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "503 RESOURCE_EXHAUSTED: Server overloaded",
      promptHttpStatus: 503,
      promptResetAt: Date.UTC(2026, 11, 17, 8, 0, 0),
      promptErrorKinds: ["transient", "usage-limit"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "503 RESOURCE_EXHAUSTED: Server overloaded",
      failureCode: "usage-limit",
      httpStatus: 503,
    },
  ],
  [
    "a usage limit labelled by kind with a reset time needs the user and keeps the time",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "402 Payment required",
      promptHttpStatus: 402,
      promptResetAt: Date.UTC(2026, 11, 17, 8, 0, 0),
      promptErrorKinds: ["usage-limit"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "402 Payment required",
      failureClass: "usage_limit",
      resetAt: "2026-12-17T08:00:00.000Z",
      failureCode: "usage-limit",
      httpStatus: 402,
    },
  ],
  [
    "a network failure is named apart from a transient provider error",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "Couldn't reach chatgpt.com (getaddrinfo ENOTFOUND).",
      promptErrorKinds: ["transient", "network"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "Couldn't reach chatgpt.com (getaddrinfo ENOTFOUND).",
      failureCode: "network",
    },
  ],
  [
    "a kind names the failure without changing its class",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "401 invalid API key",
      promptHttpStatus: 401,
      promptErrorKinds: ["auth-failed"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "401 invalid API key",
      failureCode: "auth-failed",
      httpStatus: 401,
    },
  ],
  [
    "an agent without kinds is named by its HTTP status",
    { ...terminal, promptStatus: "error", promptError: "overloaded", promptHttpStatus: 503 },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "overloaded",
      failureCode: "http_503",
      httpStatus: 503,
    },
  ],
  [
    "a kind this host does not know and an impossible status name only an unknown kind",
    {
      ...terminal,
      promptStatus: "error",
      promptError: "boom",
      promptHttpStatus: 0,
      promptErrorKinds: ["future-kind"],
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "boom",
      failureCode: "unrecognized_error_kind",
    },
  ],
  [
    "an unconfirmed drain is uncertain, even after a model error",
    { settlement: "unconfirmed", stopReason: "error" },
    { outcome: "unknown" },
  ],
  [
    "an abort fails with stopReason abort",
    { ...terminal, stopReason: "aborted", errorMessage: "Request was aborted" },
    { outcome: "failed", stopReason: "abort", errorMessage: "Request was aborted" },
  ],
  [
    "a model error fails with the message's error",
    { ...terminal, stopReason: "error", errorMessage: "401 invalid API key" },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "401 invalid API key",
      failureCode: "assistant_error",
    },
  ],
  [
    "a run without error kinds names a missing credential by its text",
    { ...terminal, stopReason: "error", errorMessage: "No API key for provider: anthropic" },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "No API key for provider: anthropic",
      failureCode: "auth-failed",
    },
  ],
  [
    "a key set up wrongly for an account pool is not a missing sign-in",
    {
      ...terminal,
      stopReason: "error",
      errorMessage:
        "No API key for provider: anthropic (session s1 is restricted to its OAuth account pool, but models.yml configures an apiKey for this provider)",
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage:
        "No API key for provider: anthropic (session s1 is restricted to its OAuth account pool, but models.yml configures an apiKey for this provider)",
      failureCode: "assistant_error",
    },
  ],
  [
    "a model error prefers the retry's final error",
    {
      ...terminal,
      stopReason: "error",
      errorMessage: "429 attempt 3",
      retryExhausted: true,
      retryFinalError: "429 after 3 attempts",
    },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "429 after 3 attempts",
      failureCode: "retry_exhausted",
    },
  ],
  [
    "prompt_result error without a message error uses the prompt error",
    { ...terminal, promptStatus: "error", promptError: "provider unavailable" },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "provider unavailable",
      failureCode: "prompt_result_error",
    },
  ],
  [
    "an exhausted retry fails even when the last stop was not an error",
    { ...terminal, stopReason: "stop", retryExhausted: true, retryFinalError: "Retry cancelled" },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "Retry cancelled",
      failureCode: "retry_exhausted",
    },
  ],
  [
    "prompt_result completed outranks a stale error stop",
    { ...terminal, promptStatus: "completed", stopReason: "error", errorMessage: "old" },
    { outcome: "completed" },
  ],
  [
    "a length stop completes with its stop reason",
    { ...terminal, stopReason: "length", promptStatus: "completed" },
    { outcome: "completed", stopReason: "length" },
  ],
  ["no evidence at all completes", terminal, { outcome: "completed" }],
  [
    "an unknown prompt status falls back to the message evidence",
    { ...terminal, promptStatus: "paused", stopReason: "error", errorMessage: "boom" },
    {
      outcome: "failed",
      stopReason: "error",
      errorMessage: "boom",
      failureCode: "assistant_error",
    },
  ],
];

describe("classifyOmpTurnOutcome", () => {
  it.each(cases)("%s", (_label, evidence, verdict) => {
    expect(classifyOmpTurnOutcome(ompTarget, evidence)).toEqual(verdict);
  });
});
