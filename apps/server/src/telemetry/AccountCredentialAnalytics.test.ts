import type { AccountNeedsYou, AccountSignIn, AccountsSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  type AccountSignal,
  accountSaveFacts,
  createAccountCredentialObserver,
  renewalOutcome,
  renewalStop,
  renewalTwoFactor,
  signInHealth,
} from "./AccountCredentialAnalytics.ts";
import {
  MANAGED_DEVICE_MESSAGE,
  SIGN_IN_CHOOSE_ACCOUNT,
  SIGN_IN_TOO_LONG,
} from "../scient/accounts/signIn/decision.ts";

type Needs = ReadonlyArray<Pick<AccountNeedsYou, "needId" | "since"> & Record<string, string>>;

const snapshot = (signIn: AccountSignIn, needsYou?: Needs) =>
  ({
    accounts: [
      {
        accountId: "acct-1",
        name: "Jane's library login",
        details: { kind: "website", sites: ["https://login.example.org/sso"], username: "jane" },
        signIn,
      },
    ],
    ...(needsYou === undefined ? {} : { needsYou }),
  }) as unknown as AccountsSnapshot;

const keys = (signIn?: AccountSignIn, needsYou?: Needs) =>
  ({
    accounts: [
      {
        accountId: "key-1",
        name: "Lab OpenAI key",
        details: { kind: "api-key", sites: ["https://api.example.org"], auth: { type: "bearer" } },
        ...(signIn === undefined ? {} : { signIn }),
      },
    ],
    ...(needsYou === undefined ? {} : { needsYou }),
  }) as unknown as AccountsSnapshot;

const keyCredential = { kind: "api_key", id: "key-1", site: "https://api.example.org" };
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

  it("counts a key once a use worked, and breaks it as rejected when uses refuse it", () => {
    const refused = { state: "failed", at: at(1), by: "look" } as const;

    // Saved but never used: not counted, and a refusal breaks nothing that was seen working.
    const fresh = createAccountCredentialObserver();
    fresh.observe(keys(), 0, () => undefined);
    expect(fresh.states()).toEqual([]);
    expect(fresh.observe(keys(refused), 1, () => ({ detectedBy: "connector_call" }))).toEqual([]);
    expect(fresh.states()).toEqual([{ credential: keyCredential, working: false }]);

    // Its first success: seen working from then on.
    const firstUse = createAccountCredentialObserver();
    firstUse.observe(keys(), 0, () => undefined);
    expect(
      firstUse.observe(keys({ state: "signed-in", at: at(1), by: "look" }), 1, () => undefined),
    ).toEqual([{ type: "working", credential: keyCredential }]);
    expect(firstUse.states()).toEqual([{ credential: keyCredential, working: true }]);
    expect(firstUse.observe(keys(refused), 2, () => ({ detectedBy: "turn_failure" }))).toEqual([
      { type: "broke", credential: keyCredential, detectedBy: "turn_failure", state: "rejected" },
    ]);
    expect(
      firstUse.observe(keys({ state: "signed-in", at: at(3), by: "look" }), 3, () => undefined),
    ).toEqual([{ type: "working", credential: keyCredential }]);
  });
});

describe("Needs you entries", () => {
  const signedIn = { state: "signed-in", at: at(0), by: "look" } as const;
  const signInNeed = { needId: "sign-in:acct-1", accountId: "acct-1", since: at(1) };
  const allowNeed = { needId: "allow:acct-1", accountId: "acct-1", action: "allow", since: at(1) };
  const none = () => undefined;
  const signals =
    (byKey: Record<string, AccountSignal>) =>
    (key: string): AccountSignal | undefined =>
      byKey[key];

  it("reports a raise with who raised it, and an answered sign-in with its wait", () => {
    const observer = createAccountCredentialObserver();
    const signedOut = { state: "signed-out", at: at(1), by: "look" } as const;
    observer.observe(snapshot(signedIn, []), 0, none);
    expect(
      observer.observe(
        snapshot(signedOut, [signInNeed]),
        60_000,
        signals({ "account:acct-1": { raisedBy: "scheduled_task" } }),
      ),
    ).toContainEqual({
      type: "needsYou",
      credential,
      fields: { reason: "sign_in", raisedBy: "scheduled_task", outcome: "raised" },
    });
    expect(
      observer
        .observe(
          snapshot({ state: "signed-in", at: at(5), by: "action" }, []),
          Date.parse(at(5)),
          none,
        )
        .filter((action) => action.type === "needsYou"),
    ).toEqual([
      {
        type: "needsYou",
        credential,
        fields: {
          reason: "sign_in",
          raisedBy: "scheduled_task",
          outcome: "answered",
          waitMs: 4 * 60_000,
        },
      },
    ]);
  });

  it("takes the clearing code's word, and calls an unexplained end abandoned", () => {
    const observer = createAccountCredentialObserver();
    observer.observe(snapshot(signedIn, []), 0, none);
    observer.observe(snapshot(signedIn, [allowNeed]), 1, none);
    const ended = (needEnd?: "dismissed" | "expired") =>
      observer
        .observe(
          snapshot(signedIn, []),
          2,
          signals(needEnd === undefined ? {} : { "need:allow:acct-1": { needEnd } }),
        )
        .map((action) => (action.type === "needsYou" ? action.fields.outcome : action.type));
    expect(ended("dismissed")).toEqual(["dismissed"]);
    observer.observe(snapshot(signedIn, [allowNeed]), 3, none);
    expect(ended("expired")).toEqual(["expired"]);
    observer.observe(snapshot(signedIn, [allowNeed]), 4, none);
    expect(ended()).toEqual(["abandoned"]);
  });

  it("sends no end for an entry the first snapshot already held", () => {
    const observer = createAccountCredentialObserver();
    expect(observer.observe(snapshot(signedIn, [allowNeed]), 0, none)).toEqual([]);
    expect(
      observer.observe(
        snapshot(signedIn, []),
        1,
        signals({ "need:allow:acct-1": { needEnd: "answered" } }),
      ),
    ).toEqual([]);
  });

  it("reports a refused key's entry as a secret, answered once the key is no longer refused", () => {
    const refused = { state: "failed", at: at(1), by: "look" } as const;
    const keyNeed = { needId: "key:key-1", accountId: "key-1", since: at(1) };
    const outcomes = (after: AccountSignIn | undefined) => {
      const observer = createAccountCredentialObserver();
      observer.observe(keys(signedIn, []), 0, none);
      expect(
        observer
          .observe(keys(refused, [keyNeed]), 1, none)
          .filter((action) => action.type === "needsYou"),
      ).toEqual([
        {
          type: "needsYou",
          credential: keyCredential,
          fields: { reason: "secret", raisedBy: "unknown", outcome: "raised" },
        },
      ]);
      return observer
        .observe(keys(after, []), 2, none)
        .flatMap((action) => (action.type === "needsYou" ? [action.fields.outcome] : []));
    };
    // A use worked, or a new value replaced it.
    expect(outcomes(signedIn)).toEqual(["answered"]);
    expect(outcomes(undefined)).toEqual(["answered"]);
  });
});

describe("renewal outcomes", () => {
  it.each([
    ["signed-in", undefined, undefined, "ok"],
    ["password-rejected", undefined, undefined, "wrong_password"],
    ["code-rejected", undefined, undefined, "code_rejected"],
    ["limited", undefined, undefined, "limited"],
    ["needs-user", { kind: "push" }, undefined, "needs_2fa"],
    ["needs-user", { kind: "captcha" }, undefined, "failed"],
    ["needs-user", { kind: "code" }, "blocked_by_policy", "blocked_by_policy"],
    ["failed", undefined, "site_changed", "site_changed"],
    ["failed", undefined, undefined, "failed"],
  ] as const)("reads %s (%o, %s) as %s", (outcome, factor, cause, expected) => {
    expect(renewalOutcome(outcome, factor, cause)).toBe(expected);
  });

  it.each([
    [{ kind: "captcha" }, "Complete the CAPTCHA in the browser.", "captcha"],
    [{ kind: "other" }, SIGN_IN_CHOOSE_ACCOUNT, "choose_account"],
    [undefined, MANAGED_DEVICE_MESSAGE, "managed_device"],
    [undefined, SIGN_IN_TOO_LONG, "too_many_steps"],
    [undefined, "The page shows another account, not Jane's library login.", "wrong_account"],
    [
      undefined,
      "You signed out of Jane's library login, so Scient won't sign back in.",
      "signed_out_here",
    ],
    [{ kind: "other" }, "It needs you.", "needs_person"],
    [undefined, "A message only the site wrote: jane@example.org", "other"],
    [undefined, undefined, "other"],
  ] as const)(
    "names where a failed attempt stopped (%o, %s) as %s",
    (factor, message, expected) => {
      expect(renewalStop(factor, message)).toBe(expected);
    },
  );

  const seen = {
    delivered: undefined,
    typedKey: false,
    factor: undefined,
    metCode: false,
    sawCodeBox: false,
    signedIn: false,
  } as const;
  it.each([
    [{ delivered: "mail" }, "mail"],
    [{ typedKey: true, delivered: undefined }, "totp"],
    [{ factor: { kind: "code", via: "text" } }, "messages"],
    [{ factor: { kind: "code" } }, "code"],
    [{ factor: { kind: "passkey" } }, "passkey"],
    [{ metCode: true, sawCodeBox: false }, "push"],
    [{ metCode: true, sawCodeBox: true }, "code"],
    [{ signedIn: true }, "none"],
    [{}, undefined],
  ] as const)("names the second factor of %o as %s", (fields, expected) => {
    expect(renewalTwoFactor({ ...seen, ...fields })).toBe(expected);
  });
});

describe("Accounts funnel facts", () => {
  const website = {
    kind: "website",
    sites: ["https://login.example.org"],
    username: "jane",
  } as never;

  it("names a save's row kind and whether it is new, edited or a key repair", () => {
    expect(accountSaveFacts({ details: website })).toEqual({
      variant: "create",
      accountKind: "website",
    });
    expect(
      accountSaveFacts({
        accountId: "acct-1",
        details: { kind: "api-key", sites: [], auth: { kind: "bearer" } } as never,
      }),
    ).toEqual({ variant: "update", accountKind: "api_key" });
    expect(accountSaveFacts({ accountId: "acct-1", keyRepair: {}, details: website })).toEqual({
      variant: "repair",
      accountKind: "website",
    });
  });

  it("tells a working sign-in from a broken or signed-out one", () => {
    const at = "2026-12-18T10:00:00.000Z";
    expect(signInHealth({ state: "signed-in", at })).toBe("working");
    expect(signInHealth({ state: "password-rejected", at })).toBe("broken");
    expect(signInHealth({ state: "needs-you", at })).toBe("broken");
    expect(signInHealth({ state: "signed-out", at })).toBe("signed_out");
    expect(signInHealth({ state: "unknown", at })).toBe("unknown");
    expect(signInHealth(undefined)).toBe("unknown");
  });
});
