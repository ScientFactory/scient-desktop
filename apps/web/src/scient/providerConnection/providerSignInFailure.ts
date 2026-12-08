import type {
  FeedbackErrorContext,
  ProviderConnectionOperation,
  ServerProvider,
} from "@t3tools/contracts";

/** Why a provider needs its sign-in repaired, as a closed code a report carries. */
export type ProviderSignInFailureCode =
  | "sign-in-failed"
  | "sign-in-failed-after-sign-in"
  /** A provider that was working lost its sign-in; Reconnect repairs it. */
  | "sign-in-expired"
  | "signed-out";

export interface ProviderSignInFailure {
  readonly reason: ProviderSignInFailureCode;
  /** What a Report attaches: the words the person saw and the code `<driver>/<reason>`. */
  readonly error: FeedbackErrorContext;
}

/** The sign-in failure a provider shows, or null when it shows none. */
export function providerSignInFailure(
  provider: ServerProvider,
  operation: ProviderConnectionOperation | null | undefined = provider.connection?.operation,
): ProviderSignInFailure | null {
  const failed = operation?.status === "failed" ? operation : null;
  const unauthenticated = provider.auth.status === "unauthenticated" && !!provider.message;
  const reason: ProviderSignInFailureCode | null = failed
    ? failed.failedAfterSignIn
      ? "sign-in-failed-after-sign-in"
      : "sign-in-failed"
    : unauthenticated && provider.status === "warning"
      ? "sign-in-expired"
      : unauthenticated
        ? "signed-out"
        : null;
  const message = failed?.message ?? provider.message;
  if (reason === null || !message) return null;
  return {
    reason,
    error: { message: message.slice(0, 8000), code: `${provider.driver}/${reason}`.slice(0, 128) },
  };
}
