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
  /** One model account of a provider that holds several lost its sign-in. */
  | "account-signed-out"
  /** Never signed in, or signed out on purpose: nothing to report. */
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
  /** A signed-out model account shown with its Reconnect, and the words shown for it. */
  signedOutAccount?: { readonly message: string },
): ProviderSignInFailure | null {
  if (signedOutAccount !== undefined)
    return failure(provider, "account-signed-out", signedOutAccount.message);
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
  return failure(provider, reason, message);
}

const failure = (
  provider: ServerProvider,
  reason: ProviderSignInFailureCode,
  message: string,
): ProviderSignInFailure => ({
  reason,
  error: { message: message.slice(0, 8000), code: `${provider.driver}/${reason}`.slice(0, 128) },
});
