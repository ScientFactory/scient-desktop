import { describe, expect, it } from "@effect/vitest";

import { SecretProviderId } from "../secretReference.ts";
import {
  AccountId,
  accountKeyReference,
  keyServesOrigin,
  keyServesUse,
  referencedAccountId,
} from "./accounts.ts";

describe("keyServesOrigin", () => {
  it("lets a key saved by host serve that host over https only", () => {
    const sites = ["api.openai.com"];
    expect(keyServesOrigin(sites, "https://api.openai.com")).toBe(true);
    expect(keyServesOrigin(sites, "http://api.openai.com")).toBe(false);
    expect(keyServesOrigin(sites, "https://api.openai.com:8443")).toBe(false);
    expect(keyServesOrigin(sites, "https://eu.api.openai.com")).toBe(false);
    expect(keyServesOrigin(["http://127.0.0.1:1234"], "http://127.0.0.1:1234")).toBe(true);
  });
});

describe("referencedAccountId", () => {
  it("leaves a secret provider the person named scient-accounts to that provider", () => {
    const accountId = AccountId.make("acc_synthetic1");
    expect(referencedAccountId(accountKeyReference(accountId))).toBe(accountId);
    expect(
      referencedAccountId({
        provider: SecretProviderId.make("scient-accounts"),
        reference: "op://Work/OpenAI/credential",
      }),
    ).toBeUndefined();
  });
});

describe("keyServesUse", () => {
  const key = (extra: object) =>
    ({
      details: { kind: "api-key", sites: ["openrouter.ai"], auth: { type: "bearer" }, ...extra },
    }) as never;
  it("lets a key kept for one use serve only it, and a legacy Voice key only Voice and agents", () => {
    const kept = key({ privateTo: { kind: "text-generator", id: "titles", name: "Titles" } });
    expect(keyServesUse(kept, { kind: "text-generator", id: "titles" })).toBe(true);
    for (const use of [
      { kind: "text-generator", id: "other" },
      { kind: "voice", id: "" },
      { kind: "library", id: "zotero" },
      { kind: "variable", id: "" },
      { kind: "request", id: "" },
    ] as const)
      expect(keyServesUse(kept, use)).toBe(false);
    const speech = key({ speechOnly: true });
    expect(keyServesUse(speech, { kind: "voice", id: "" })).toBe(true);
    expect(keyServesUse(speech, { kind: "request", id: "" })).toBe(true);
    expect(keyServesUse(speech, { kind: "library", id: "zotero" })).toBe(false);
    expect(keyServesUse(key({}), { kind: "library", id: "zotero" })).toBe(true);
  });
});
