import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import { expect, it } from "vite-plus/test";

import { accountRepairPrompt, connectorRepairPrompt } from "./credentialRepair";

const login = (
  signIn: AccountSummary["signIn"],
  extra: Partial<Extract<AccountSummary["details"], { kind: "website" }>> = {},
) =>
  ({
    details: { kind: "website", sites: ["https://portal.example.org/login"], ...extra },
    signIn,
  }) as Pick<AccountSummary, "details" | "signIn">;

it("treats only a broken sign-in as a repair, broken since it was last seen so", () => {
  const at = "2026-12-01T10:00:00.000Z";
  expect(accountRepairPrompt(login({ state: "password-rejected", at }), "accounts")).toEqual({
    surface: "accounts",
    credentialKind: "website",
    site: "https://portal.example.org/login",
    brokenSince: at,
  });
  // Working, or never signed in: a Sign in there is not a repair.
  expect(accountRepairPrompt(login({ state: "signed-in", at }), "accounts")).toBeUndefined();
  expect(accountRepairPrompt(login(undefined), "accounts")).toBeUndefined();
  // A Needs-you sign-in is a repair from when it was raised, whatever the row says.
  const since = "2026-12-02T08:00:00.000Z";
  expect(
    accountRepairPrompt(
      login({ state: "signed-out", at }, { institution: { name: "U", domain: "u.edu" } as never }),
      "needs_you",
      since,
    ),
  ).toMatchObject({ credentialKind: "university", brokenSince: since });
  expect(accountRepairPrompt(undefined, "notification", since)).toEqual({
    surface: "notification",
    credentialKind: "website",
    site: undefined,
    brokenSince: since,
  });
});

it("names a connector by its registry or catalog entry only", () => {
  const connector = (source: ConnectorSummary["source"], status: ConnectorSummary["status"]) => ({
    source,
    status,
    url: "https://mcp.example.com/sse?key=secret",
  });
  const registry = { type: "registry", name: "io.example/notes", version: "1" } as const;
  expect(connectorRepairPrompt(connector(registry, "needs-auth"), "connector_card")).toEqual({
    surface: "connector_card",
    credentialKind: "connector",
    credentialOwner: "io.example/notes",
    site: "https://mcp.example.com/sse?key=secret",
  });
  expect(
    connectorRepairPrompt(connector({ type: "url" }, "needs-credential"), "accounts")
      ?.credentialOwner,
  ).toBeUndefined();
  expect(connectorRepairPrompt(connector(registry, "connected"), "composer")).toBeUndefined();
});
