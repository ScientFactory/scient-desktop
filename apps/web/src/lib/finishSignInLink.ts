import type { AccountHandoffAccessInput } from "@t3tools/contracts/scient/accounts";

export type SignInRequest = (
  action: AccountHandoffAccessInput["action"],
) => AccountHandoffAccessInput;

// Keep the locator in a closure until the standalone route takes it. Never pass it through
// the router, a query key, browser storage or a redirect to sign in or pair this device.
export let initialSignInRequest: SignInRequest | null = null;

export function captureFinishSignInLink({
  location,
  history,
}: {
  location: Pick<Location, "pathname" | "search" | "hash">;
  history: Pick<History, "state" | "replaceState">;
}) {
  if (!location || (location.pathname !== "/finish" && location.pathname !== "/finish/")) return;
  const { search, hash } = location;
  history.replaceState(history.state, "", "/finish");
  const locator = hash.slice(1);
  initialSignInRequest =
    !search && /^[A-Za-z0-9_-]{43}$/.test(locator) ? (action) => ({ locator, action }) : null;
}

export function clearFinishSignInLink() {
  initialSignInRequest = null;
}

/** A second link opened on /finish only changes the fragment. Capture it before history listeners. */
export function watchFinishSignInLinks(receive: (request: SignInRequest | null) => void) {
  clearFinishSignInLink();
  const read = () => {
    if (window.location.pathname !== "/finish" || !window.location.hash) return;
    captureFinishSignInLink(window);
    receive(initialSignInRequest);
    clearFinishSignInLink();
  };
  window.addEventListener("popstate", read, true);
  window.addEventListener("hashchange", read, true);
  return () => {
    window.removeEventListener("popstate", read, true);
    window.removeEventListener("hashchange", read, true);
  };
}
