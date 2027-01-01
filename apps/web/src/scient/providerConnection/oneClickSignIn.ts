import type { ProviderConnectionMethod } from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";

/**
 * Methods that start a browser login directly, with nothing to choose or
 * enter first. Any other method shows a choice, a code or a pairing in its
 * setup view.
 */
const BROWSER_SIGN_IN_METHODS: ReadonlySet<ProviderConnectionMethod> = new Set([
  "codex_browser",
  "claude_subscription",
  "cursor_browser",
  "antigravity_google",
]);

/** The one method a single click can start for this provider, if there is exactly one. */
export function oneClickSignInMethod(provider: ServerProvider): ProviderConnectionMethod | null {
  // After a failure Antigravity offers recovery with the saved account, an updated
  // runtime, or a fresh Google sign-in. A row click must not choose for the user.
  const last = provider.connection?.operation;
  if (last?.method === "antigravity_google" && last.status === "failed") return null;
  const methods = (provider.connection?.methods ?? []).filter((method) =>
    BROWSER_SIGN_IN_METHODS.has(method),
  );
  return methods.length === 1 ? methods[0]! : null;
}
