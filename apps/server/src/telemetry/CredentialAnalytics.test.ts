import { describe, expect, it } from "@effect/vitest";

import { createCredentialLedger, type Credential } from "./CredentialAnalytics.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const university: Credential = {
  kind: "university",
  id: "account-1",
  site: "https://idp.cc.huji.ac.il/idp/profile/SAML2?user=someone",
};
const connector: Credential = {
  kind: "connector",
  id: "connector-1",
  owner: "notion",
  site: "mcp.notion.com",
};

describe("credential ledger", () => {
  it("reports a broken spell once, aged from the last sign-in, and its end once", () => {
    const ledger = createCredentialLedger();
    expect(ledger.signedIn(university, "person", 0)).toBeUndefined();
    // A look that finds it working is not a sign-in: the age still counts from day 0.
    expect(ledger.working(university, 2 * DAY)).toBeUndefined();
    const broke = ledger.broke(university, { detectedBy: "renewal", state: "needs_2fa" }, 3 * DAY);
    expect(broke).toEqual({
      name: "credential.broke",
      properties: {
        credentialKind: "university",
        site: "idp.cc.huji.ac.il",
        detectedBy: "renewal",
        state: "needs_2fa",
        sinceSignInMs: 3 * DAY,
      },
    });
    expect(
      ledger.broke(university, { detectedBy: "account_check", state: "signed_out" }, 4 * DAY),
    ).toBeUndefined();
    expect(ledger.signedIn(university, "person", 3 * DAY + 5 * HOUR)).toEqual({
      name: "credential.restored",
      properties: {
        credentialKind: "university",
        site: "idp.cc.huji.ac.il",
        via: "person",
        sinceBrokeMs: 5 * HOUR,
      },
    });
    expect(ledger.signedIn(university, "person", 4 * DAY)).toBeUndefined();
    expect(ledger.sinceSignIn(university, 5 * DAY)).toBe(DAY);
  });

  it("leaves the age unknown for a credential first seen broken", () => {
    const ledger = createCredentialLedger();
    expect(
      ledger.broke(connector, { detectedBy: "connector_call", state: "expired" }, DAY)?.properties,
    ).toEqual({
      credentialKind: "connector",
      credentialOwner: "notion",
      site: "mcp.notion.com",
      detectedBy: "connector_call",
      state: "expired",
    });
    expect(ledger.working(connector, 2 * DAY)).toEqual({
      name: "credential.restored",
      properties: {
        credentialKind: "connector",
        credentialOwner: "notion",
        site: "mcp.notion.com",
        via: "unknown",
        sinceBrokeMs: DAY,
      },
    });
  });

  it("counts the inventory by kind, status and age, and drops what no source lists", () => {
    const ledger = createCredentialLedger();
    const other: Credential = { kind: "university", id: "account-2", site: "idp.example.org" };
    const gone: Credential = { kind: "university", id: "account-3" };
    ledger.signedIn(university, "person", 0);
    ledger.signedIn(other, "person", 12 * DAY);
    ledger.signedIn(gone, "person", 10 * DAY);
    ledger.broke(connector, { detectedBy: "status_probe", state: "unknown" }, 10 * DAY);
    const events = ledger.inventory(
      [
        { credential: university, working: true },
        { credential: other, working: true },
        // Its source says connected, but the ledger saw it break and never come back.
        { credential: connector, working: true },
      ],
      new Set(["university", "connector"]),
      40 * DAY,
    );
    expect(events.map((event) => event.properties)).toEqual([
      { credentialKind: "university", status: "working", ageBucket: "30-90d", count: 1 },
      { credentialKind: "university", status: "working", ageBucket: "7-30d", count: 1 },
      { credentialKind: "connector", status: "broken", ageBucket: "unknown", count: 1 },
    ]);
    expect(ledger.sinceSignIn(gone, 40 * DAY)).toBeUndefined();
    expect(ledger.inventoryDue(40 * DAY + HOUR)).toBe(false);
    expect(ledger.inventoryDue(41 * DAY)).toBe(true);
  });

  it("keeps its state across a restart and saves only after a change", () => {
    const ledger = createCredentialLedger();
    ledger.signedIn(university, "person", 0);
    const saved = ledger.takeChanges();
    expect(ledger.takeChanges()).toBeUndefined();
    expect(saved === undefined ? undefined : JSON.stringify(saved)).not.toMatch(
      /idp|huji|someone|account-1/u,
    );
    const restarted = createCredentialLedger(saved);
    expect(
      restarted.broke(university, { detectedBy: "page", state: "signed_out" }, 2 * DAY)?.properties
        .sinceSignInMs,
    ).toBe(2 * DAY);
  });
});
