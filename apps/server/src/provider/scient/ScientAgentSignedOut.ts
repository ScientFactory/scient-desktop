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
  return `${message.replace(TERMINAL_ADVICE, "")} Sign in again with Reconnect in the composer, or in Settings › Providers.`;
}

/**
 * The agent's two texts for a model it has no usable credential for: a run, and a refused prompt.
 * The reason for switching to a fallback model puts "Request failed: " before the first.
 */
const MISSING_CREDENTIAL =
  /^(?:Request failed: )?No API key (?:for provider: \S+$|found for \S+\.\s+Use \/login, set an API key environment variable\b)/u;

/**
 * Scient's wording when the agent found no usable credential for the model, or undefined for any
 * other failure. The agent speaks of an API key and `/login` even when an account's sign-in ended.
 * It also says this when a sign-in could not be renewed for a moment, so the text alone never
 * proves an account signed out.
 */
export function scientAgentMissingSignIn(detail: string): string | undefined {
  if (!MISSING_CREDENTIAL.test(detail.trim())) return undefined;
  return "Scient Agent couldn't use this model's account. Its sign-in may have expired. Try again, or check the account in Settings › Providers.";
}
