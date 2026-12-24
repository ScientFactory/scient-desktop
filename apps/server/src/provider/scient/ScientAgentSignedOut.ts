import { isOmpMissingCredential } from "../omp/OmpTurnOutcome.ts";

const SIGN_IN_AGAIN = "Sign in again with Reconnect in the composer, or in Settings › Providers.";

/** The agent's `notice` source when its auth layer signed a model account out on its own. */
const SIGNED_OUT_NOTICE_SOURCE = "auth";
const TERMINAL_ADVICE = /\s*Run \/login to sign in again\.?\s*$/u;

/**
 * Scient's wording for the agent's "… was signed out automatically. Run /login to sign in
 * again." notice, or undefined for any other notice. `/login` exists only in the agent's
 * terminal; in Scient the account is signed in again from the composer.
 */
export function scientAgentSignedOutNotice(event: {
  readonly source?: unknown;
  readonly message?: unknown;
}): string | undefined {
  const { source, message } = event;
  if (source !== SIGNED_OUT_NOTICE_SOURCE || typeof message !== "string") return undefined;
  if (!TERMINAL_ADVICE.test(message)) return undefined;
  return `${message.replace(TERMINAL_ADVICE, "")} ${SIGN_IN_AGAIN}`;
}

/**
 * Scient's wording for a turn that failed because its model's account has no usable sign-in, or
 * the agent's own text for any other failure. The agent speaks of an API key and `/login` even
 * when an account's sign-in ended.
 */
export const scientAgentFailureDetail = (detail: string) =>
  isOmpMissingCredential(detail)
    ? `This model's account is signed out, or its sign-in expired. ${SIGN_IN_AGAIN}`
    : detail;
