import type { AccountId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { dictationStates } from "./CredentialInventories.ts";

const key = (id: string) => id as AccountId;
const at = "2026-12-08T10:00:00.000Z";

describe("dictation inventory", () => {
  it("counts an engine working only while the Accounts key it names is saved and not refused", () => {
    const engine = (
      id: string,
      binding: { accountId?: AccountId; customModelConnectionId?: string },
    ) => ({ id, provider: "openai", model: "gpt-transcribe", ...binding }) as const;
    const states = dictationStates(
      [
        engine("refused", { accountId: key("key-refused") }),
        engine("works", { accountId: key("key-works") }),
        engine("never-refused", { accountId: key("key-fresh") }),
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
    );
    expect(states.map(({ credential, working }) => [credential.id, working])).toEqual([
      ["refused", false],
      ["works", true],
      ["never-refused", true],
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
});
