import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProviderSlashCommand } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import {
  parseScientFeedbackCommand,
  renameCodexFeedbackCommand,
  codexOpenAiFeedbackText,
} from "./feedbackSlashCommand";

const codex = ProviderDriverKind.make("codex");

describe("/feedback", () => {
  it("leaves other text and Codex's OpenAI command alone", () => {
    expect(parseScientFeedbackCommand("please /feedback")).toBeNull();
    expect(parseScientFeedbackCommand("/feedbacks")).toBeNull();
    expect(parseScientFeedbackCommand("/feedback-openai broken")).toBeNull();
  });

  it("turns /feedback-openai into the /feedback text Codex's upload reads", () => {
    expect(codexOpenAiFeedbackText("/feedback-openai")).toBe("/feedback");
    expect(codexOpenAiFeedbackText("/feedback-openai the tool hung")).toBe(
      "/feedback the tool hung",
    );
    expect(codexOpenAiFeedbackText("/feedback the tool hung")).toBeNull();
    expect(codexOpenAiFeedbackText("/feedback-openaix")).toBeNull();
  });

  it("renames only Codex's /feedback, and only beside Scient's", () => {
    const codexFeedback: ServerProviderSlashCommand = {
      name: "feedback",
      description: "Send this thread and Codex logs to OpenAI",
    };
    expect(renameCodexFeedbackCommand(codex, codexFeedback, true)).toEqual({
      ...codexFeedback,
      name: "feedback-openai",
    });
    expect(renameCodexFeedbackCommand(codex, codexFeedback, false)).toBe(codexFeedback);
    expect(
      renameCodexFeedbackCommand(ProviderDriverKind.make("claudeAgent"), codexFeedback, true),
    ).toBe(codexFeedback);
    const goal: ServerProviderSlashCommand = { name: "goal" };
    expect(renameCodexFeedbackCommand(codex, goal, true)).toBe(goal);
  });
});
