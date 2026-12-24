import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderConnectionOperation } from "@t3tools/contracts/providerLifecycle";
import { it, expect, vi } from "vite-plus/test";
import { page } from "vitest/browser";
import { render } from "../../../test/render";
import { OnboardingSignInContext } from "./onboardingSignIn";
import { resetProviderSignInForTests } from "./providerSignInFlow";
import { useProviderSignInBrowser } from "./useProviderSignInBrowser";

const url = "https://example.org/authorize";
function Retry() {
  const operation: ProviderConnectionOperation = {
    status: "waiting_for_browser",
    operationId: "auth-1",
    method: "codex_browser",
    authorizationUrl: url,
    authorizationUrlKind: "primary",
    startedAt: "2026-12-14T19:00:00Z",
    finishedAt: null,
    message: "Waiting",
  };
  const browser = useProviderSignInBrowser(
    { environmentId: EnvironmentId.make("local"), instanceId: ProviderInstanceId.make("codex") },
    operation,
    "Codex",
  );
  return <button onClick={() => void browser.reopen()}>Reopen</button>;
}
it("uses the chosen onboarding profile when reopening a sign-in page", async () => {
  const open = vi.fn().mockResolvedValue(undefined);
  resetProviderSignInForTests({ open });
  try {
    await using _screen = await render(
      <OnboardingSignInContext.Provider
        value={{ chromeProfile: "Profile 2", requested: vi.fn(), installed: vi.fn() }}
      >
        <Retry />
      </OnboardingSignInContext.Provider>,
      { router: false },
    );
    await page.getByRole("button", { name: "Reopen" }).click();
    expect(open.mock.calls).toEqual([[url, "Profile 2"]]);
  } finally {
    resetProviderSignInForTests();
  }
});
