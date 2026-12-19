import { describe, expect, it } from "@effect/vitest";

import { toolAnswer } from "./ToolAnswers.ts";

describe("toolAnswer", () => {
  it("tells a declined or timed-out key card from a saved one", () => {
    const args = { name: "OpenAI", reason: "for the analysis" };
    expect(toolAnswer("scient_account_add", args, { status: "saved", accountId: "a" })).toEqual({
      answer: "saved",
      cardShown: true,
      accountKind: "api_key",
    });
    expect(
      toolAnswer("scient_account_add", args, { status: "declined", note: "The user declined." }),
    ).toMatchObject({ answer: "declined", cardShown: true });
    expect(
      toolAnswer("scient_account_add", args, { status: "timed_out", note: "No answer." }),
    ).toMatchObject({ answer: "timed_out", cardShown: true });
  });

  it("knows when no card was shown", () => {
    // A key the agent already had is saved as is.
    expect(
      toolAnswer(
        "scient_account_add",
        { name: "OpenAI", reason: "r", value: "sk-private" },
        { status: "saved", accountId: "a" },
      ),
    ).toEqual({ answer: "saved", cardShown: false, accountKind: "api_key" });
    // Accounts already had a working sign-in for the site.
    expect(
      toolAnswer(
        "scient_account_add",
        { kind: "website", name: "GitHub", reason: "r", site: "github.com" },
        { status: "exists", accountId: "a", usage: [] },
      ),
    ).toEqual({ answer: "exists", cardShown: false, accountKind: "website" });
    expect(
      toolAnswer(
        "request_secret",
        { label: "Token", reason: "r", value: "private" },
        {
          status: "saved",
        },
      ),
    ).toEqual({ answer: "saved", cardShown: false });
  });

  it("reads a secret card's answer and a sign-in's result", () => {
    expect(
      toolAnswer("request_secret", { label: "Token", reason: "r" }, { status: "declined" }),
    ).toEqual({ answer: "declined", cardShown: true });
    expect(
      toolAnswer("scient_account_sign_in", { accountId: "a" }, { outcome: "password-rejected" }),
    ).toEqual({ answer: "password-rejected" });
  });

  it("sends nothing it does not know", () => {
    expect(toolAnswer("scient_theme_set", {}, { status: "saved" })).toBeUndefined();
    expect(toolAnswer("request_secret", {}, { status: "a free-text status" })).toBeUndefined();
    expect(toolAnswer("request_secret", {}, undefined)).toBeUndefined();
    expect(
      toolAnswer("scient_account_add", { kind: "private-kind" }, { status: "saved" }),
    ).not.toHaveProperty("accountKind");
  });
});
