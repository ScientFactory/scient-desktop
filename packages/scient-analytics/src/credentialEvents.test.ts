import { describe, expect, it } from "@effect/vitest";

import { normalizeInheritedEvent } from "./contract.ts";
import { eventContractViolation } from "./wireContract.ts";

const hostile = {
  path: "/Users/someone/private",
  url: "https://idp.example.ac.il/login?user=someone",
  error: "PRIVATE-CONTENT",
  username: "someone",
  accountName: "My bank",
  customField: "private-experiment",
};

const context = { appVersion: "0.6.40", buildChannel: "stable" as const };

const wire = (name: string, properties: Readonly<Record<string, unknown>>) => {
  const event = normalizeInheritedEvent(name, properties, context);
  if (event === null) throw new Error(`dropped ${name}`);
  expect(
    eventContractViolation({
      name: event.name,
      privacyLevel: event.privacyLevel,
      consentLevel: event.privacyLevel,
      properties: event.properties,
    }),
  ).toBeNull();
  const { appVersion: _a, buildChannel: _b, contractRevision: _c, ...rest } = event.properties;
  return rest;
};

describe("credential events", () => {
  it.each([
    ["203.0.113.7", "ip"],
    ["[2001:db8::1]", "ip"],
    ["local", "local"],
    ["file", "file"],
    ["someone@example.com", undefined],
    ["huji", undefined],
    ["Lab-JaneDoe", undefined],
    ["192.168.4.20", "local"],
    ["100.100.1.1", "local"],
    ["[fd00::1]", "local"],
    // A name with no public suffix resolves only on the computer's own network.
    ["john.smith", "local"],
    ["server.corp", "local"],
    ["printer.home.arpa", "local"],
    ["idp.cc.huji.ac.il", "idp.cc.huji.ac.il"],
  ])("sends site %s as %s", (site, expected) => {
    expect(
      wire("credential.restored", { credentialKind: "website", site, via: "person" }).site,
    ).toBe(expected);
  });

  it.each([
    ["idp.cc.huji.ac.il", "idp.cc.huji.ac.il"],
    ["john.smith", "local"],
    ["https://idp.example.ac.il/login?user=someone", undefined],
  ])("names a sign-in feature's site %s as a credential event would: %s", (site, expected) => {
    expect(wire("feature.used", { feature: "accounts.browser_window", site }).site).toBe(expected);
  });

  it.each([
    ["provider", "codex", "codex"],
    ["api_key", "anthropic", "anthropic"],
    ["dictation", "openrouter", "openrouter"],
    ["source_control", "azure-devops", "azure-devops"],
    [
      "connector",
      "io.github.modelcontextprotocol/servers",
      "io.github.modelcontextprotocol/servers",
    ],
    // A name the person chose, shaped like an identifier, is never an owner.
    ["provider", "john.smith", undefined],
    ["api_key", "Lab-JaneDoe", undefined],
    ["dictation", "thesis-draft.pdf", undefined],
    ["source_control", "Lab-JaneDoe", undefined],
    ["connector", "john.smith", undefined],
    ["connector", "thesis-draft.pdf", undefined],
    ["connector", "notion", undefined],
    ["website", "john.smith", undefined],
  ])("sends a %s credential owned by %s as %s", (credentialKind, credentialOwner, expected) => {
    expect(
      wire("credential.restored", { credentialKind, credentialOwner, via: "person" })
        .credentialOwner,
    ).toBe(expected);
  });

  const identifierShaped = ["john.smith", "Lab-JaneDoe", "thesis-draft.pdf"];
  it.each([
    ["credential.broke", ["credentialKind", "detectedBy", "state"]],
    ["credential.restored", ["via"]],
    ["credential.inventory", ["status", "ageBucket"]],
    ["credential.repair", ["surface", "action", "outcome"]],
    ["credential.renewal", ["trigger", "outcome", "twoFactor"]],
    ["credential.needs_you", ["reason", "raisedBy", "outcome"]],
    ["credential.check", ["outcome", "verdict"]],
    ["credential.resumed", ["outcome"]],
    ["credential.transfer", ["stage", "reason"]],
    ["credential.key", ["action", "delivery", "reason"]],
  ])("%s accepts only listed values for %j", (name, fields) => {
    for (const value of identifierShaped) {
      const sent = wire(
        name,
        Object.fromEntries([
          ["credentialKind", "website"],
          ...fields.map((field) => [field, value]),
          ["credentialOwner", value],
        ]),
      );
      for (const field of [...fields, "credentialOwner"])
        expect([undefined, "unknown"]).toContain(sent[field]);
      expect(JSON.stringify(sent).toLowerCase()).not.toContain(value.toLowerCase());
    }
  });

  it("counts the inventory by kind, status and age only, never by owner or site", () => {
    expect(
      wire("credential.inventory", {
        credentialKind: "website",
        credentialOwner: "bank",
        site: "bank.example",
        status: "working",
        ageBucket: "30-90d",
        count: 4,
      }),
    ).toEqual({ credentialKind: "website", status: "working", ageBucket: "30-90d", count: 4 });
    expect(
      wire("credential.inventory", { credentialKind: "website", ageBucket: 9, count: -1 }),
    ).toEqual({ credentialKind: "website", status: "unknown", ageBucket: "unknown", count: 0 });
  });

  it("sends a renewal's two-factor method, code wait and attempts as buckets", () => {
    expect(
      wire("credential.renewal", {
        credentialKind: "website",
        site: "portal.example.org",
        trigger: "background",
        outcome: "needs_2fa",
        twoFactor: "mail",
        hujiAutomatic: true,
        codeWaitMs: 70_000,
        attemptsLastHour: 3,
        sinceSignInMs: 20 * 86_400_000,
        ...hostile,
      }),
    ).toEqual({
      credentialKind: "website",
      credentialOwner: "portal.example.org",
      site: "portal.example.org",
      trigger: "background",
      outcome: "needs_2fa",
      twoFactor: "mail",
      codeWaitBucket: "under-5m",
      codeDelayBucket: "1-3m",
      attemptsBucket: "2-3",
      sinceSignInBucket: "7-30d",
    });
    expect(
      wire("credential.renewal", {
        credentialKind: "university",
        trigger: "background",
        outcome: "ok",
        hujiAutomatic: true,
      }),
    ).toMatchObject({ hujiAutomatic: true });
  });

  it("distinguishes second-scale waits while preserving historical renewal buckets", () => {
    for (const [codeWaitMs, codeDelayBucket] of [
      [2000, "1-5s"],
      [240000, "3-10m"],
    ] as const)
      expect(
        wire("credential.renewal", {
          credentialKind: "website",
          trigger: "person",
          outcome: "ok",
          codeWaitMs,
        }),
      ).toMatchObject({ codeWaitBucket: "under-5m", codeDelayBucket });
  });

  it("closes every code observation, even with a hostile reader or page", () => {
    expect(
      wire("feature.used", {
        feature: "accounts.code_attempt",
        trigger: "manual_tab",
        outcome: "passed_step",
        match: "single",
        entry: "selected",
        source: "whatsapp",
        whatsappRead: "found",
        mailRead: "PRIVATE-CONTENT",
        messagesRead: "timeout",
        matchMs: 1234,
        offerMs: 4987,
        entryMs: 5150,
        durationMs: 16000,
        code: "123456",
        sender: "example",
        site: "example.org",
        ...hostile,
      }),
    ).toEqual({
      feature: "accounts.code_attempt",
      trigger: "manual_tab",
      outcome: "passed_step",
      match: "single",
      entry: "selected",
      source: "whatsapp",
      whatsappRead: "found",
      retried: false,
      messagesRead: "timeout",
      matchBucket: "1-5s",
      offerBucket: "1-5s",
      entryBucket: "5-15s",
      durationBucket: "15-60s",
    });
  });

  it("keeps a key event's listed reason and its consumers as a bucket", () => {
    expect(
      wire("credential.key", {
        credentialKind: "api_key",
        action: "refused",
        delivery: "header",
        reason: "service_refused",
        consumers: 2,
      }),
    ).toEqual({
      credentialKind: "api_key",
      action: "refused",
      delivery: "header",
      reason: "service_refused",
      consumersBucket: "2-3",
    });
    expect(
      wire("credential.key", { credentialKind: "api_key", action: "refused", reason: "no_site" }),
    ).not.toHaveProperty("reason");
  });
});

describe("agent sign-in failures", () => {
  it.each([
    ["scient", { failureCode: "oauth-expiry" }, "expired"],
    ["claudeAgent", { failureCode: "assistant_oauth_org_not_allowed" }, "wrong_account"],
    ["claudeAgent", { failureCode: "api_error_401", httpStatus: 401 }, "invalid"],
    ["codex", { failureCode: "unauthorized" }, "invalid"],
    ["codex", { failureCode: "subscription_sharing_v2_user_not_eligible" }, "plan"],
    ["droid", { failureCode: "no_active_subscription" }, "plan"],
    ["codex", { httpStatus: 401 }, "invalid"],
    ["codex", { failureCode: "usageLimitExceeded" }, undefined],
    // A code the provider does not list says nothing about the account.
    ["codex", { failureCode: "oauth-expiry" }, undefined],
  ] as const)("reads %s's %j as authFailure %s", (provider, failure, authFailure) => {
    expect(
      wire("provider.turn.failed", { provider, failureClass: "provider_error", ...failure })
        .authFailure,
    ).toBe(authFailure);
  });

  it("prefers the adapter's own closed reading and drops any other value", () => {
    const failed = (authFailure: string) =>
      wire("provider.turn.failed", {
        provider: "claudeAgent",
        failureCode: "assistant_authentication_failed",
        authFailure,
      }).authFailure;
    expect(failed("expired")).toBe("expired");
    expect(failed("token expired at 10:31")).toBe("invalid");
  });

  it("pairs a sign-in's start and end by ref and says whether it was a reconnect", () => {
    const signIn = (name: string, attemptRef: unknown, signInKind: unknown) =>
      wire(name, { provider: "codex", action: "sign-in", attemptRef, signInKind });
    expect(signIn("provider.lifecycle.started", "0123456789abcdef", "reconnect")).toMatchObject({
      attemptRef: "0123456789abcdef",
      signInKind: "reconnect",
    });
    const hostileEnd = signIn("provider.lifecycle.completed", "op_private-operation-id", "again");
    expect(hostileEnd).not.toHaveProperty("attemptRef");
    expect(hostileEnd).not.toHaveProperty("signInKind");
  });
});
