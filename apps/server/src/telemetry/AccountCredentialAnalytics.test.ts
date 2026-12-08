import type { AccountSignIn, AccountsSnapshot, AccountSummary } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { createAccountCredentialObserver } from "./AccountCredentialAnalytics.ts";

const row = (signIn: AccountSignIn | undefined) =>
  ({
    accountId: "acct-1",
    name: "Jane's library login",
    details: { kind: "website", sites: ["https://login.example.org/sso"], username: "jane" },
    ...(signIn === undefined ? {} : { signIn }),
  }) as unknown as AccountSummary;

const snapshot = (signIn: AccountSignIn | undefined) =>
  ({ accounts: [row(signIn)] }) as unknown as AccountsSnapshot;

const at = (minute: number) => `2026-12-08T10:${String(minute).padStart(2, "0")}:00.000Z`;
const credential = { kind: "website", id: "acct-1", site: "https://login.example.org/sso" };

describe("account credential observer", () => {
  it("reports a session found ended as a break, and the person's own sign-out as an end", () => {
    const observer = createAccountCredentialObserver();
    const signal = () => undefined;
    expect(
      observer.observe(snapshot({ state: "signed-in", at: at(0), by: "look" }), 0, signal),
    ).toEqual([]);
    expect(
      observer.observe(snapshot({ state: "signed-out", at: at(1), by: "look" }), 1, signal),
    ).toEqual([{ type: "broke", credential, detectedBy: "account_check", state: "signed_out" }]);
    expect(
      observer.observe(snapshot({ state: "signed-in", at: at(2), by: "action" }), 2, signal),
    ).toEqual([{ type: "signedIn", credential, via: "unknown" }]);

    expect(
      observer.observe(snapshot({ state: "signed-out", at: at(3), by: "action" }), 3, signal),
    ).toEqual([{ type: "forget", credential }]);
    expect(observer.states()).toEqual([]);
  });

  it("credits a transition to the code acting on the row", () => {
    const observer = createAccountCredentialObserver();
    observer.observe(snapshot({ state: "signed-in", at: at(0), by: "look" }), 0, () => undefined);
    expect(
      observer.observe(snapshot({ state: "needs-you", at: at(1), by: "action" }), 1, (key) =>
        key === "account:acct-1" ? { detectedBy: "renewal", via: "renewal" } : undefined,
      ),
    ).toEqual([{ type: "broke", credential, detectedBy: "renewal", state: "needs_2fa" }]);
  });
});
