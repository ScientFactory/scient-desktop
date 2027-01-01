import type { AccountId } from "@t3tools/contracts/scient/accounts";
import { describe, expect, it } from "@effect/vitest";

import { withKeyUse } from "../scient/accounts/keyRefusals.ts";
import { dictationStates } from "./CredentialInventories.ts";

const key = (id: string) => id as AccountId;
const at = "2026-12-08T10:00:00.000Z";

describe("dictation inventory", () => {
  it("counts an engine working only while the Accounts key it names worked, is saved and not refused", () => {
    const engine = (
      id: string,
      binding: { accountId?: AccountId; customModelConnectionId?: string },
    ) => ({ id, provider: "openai", model: "gpt-transcribe", ...binding }) as const;
    const states = dictationStates(
      [
        engine("refused", { accountId: key("key-refused") }),
        engine("works", { accountId: key("key-works") }),
        engine("never-used", { accountId: key("key-fresh") }),
        engine("removed", { accountId: key("key-gone") }),
        engine("through-connection", { customModelConnectionId: "conn-account" }),
        engine("connection-slot", { customModelConnectionId: "conn-slot" }),
      ],
      [
        { accountId: key("key-refused"), signIn: { state: "failed", at } },
        { accountId: key("key-works"), signIn: { state: "signed-in", at } },
        { accountId: key("key-fresh") },
      ],
      [{ id: "conn-account", accountId: key("key-refused") }, { id: "conn-slot" }],
      [],
    );
    // A key never seen working is left out, as API keys are: it may be unused or mistyped.
    expect(states.map(({ credential, working }) => [credential.id, working])).toEqual([
      ["refused", false],
      ["works", true],
      ["removed", false],
      ["through-connection", false],
    ]);
    expect(states[0]?.credential).toEqual({
      kind: "dictation",
      id: "refused",
      owner: "openai",
      site: "api.openai.com",
    });
  });

  it("counts an engine broken once the speech service refuses its key, while the key still works", () => {
    const engine = (id: string) =>
      ({ id, provider: "openai", model: "gpt-transcribe", accountId: key("key-shared") }) as const;
    const refusedBy = (accountId: AccountId, kind: "voice" | "connector", id: string) =>
      ({ accountId, use: { kind, id }, version: "v1", at, outcome: "refused" }) as const;
    // The engine's own 401, twice: one use, so Accounts doesn't mark the key failed.
    const once = withKeyUse([], refusedBy(key("key-shared"), "voice", "refused-engine"));
    const twice = withKeyUse(
      once.refusals,
      refusedBy(key("key-shared"), "voice", "refused-engine"),
    );
    expect(twice.key).toBe("unchanged");
    const refusals = [
      ...twice.refusals,
      ...withKeyUse([], refusedBy(key("key-other"), "voice", "other-key-engine")).refusals,
      ...withKeyUse([], refusedBy(key("key-shared"), "connector", "other-engine")).refusals,
    ];
    const states = dictationStates(
      [engine("refused-engine"), engine("other-key-engine"), engine("other-engine")],
      [{ accountId: key("key-shared"), signIn: { state: "signed-in", at } }],
      [],
      refusals,
    );
    expect(states.map(({ credential, working }) => [credential.id, working])).toEqual([
      ["refused-engine", false],
      ["other-key-engine", true],
      ["other-engine", true],
    ]);
  });
});
