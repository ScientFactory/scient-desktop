import { describe, expect, it } from "vite-plus/test";

import { composerEnterWouldSubmit } from "./composerSendBlocked";

describe("composerEnterWouldSubmit", () => {
  const question = (isLastQuestion: boolean, canAdvance: boolean) => ({
    isLastQuestion,
    canAdvance,
  });

  it("follows the draft when no question is pending", () => {
    for (const hasMessageToSend of [true, false]) {
      expect(
        composerEnterWouldSubmit({
          hasMessageToSend,
          pendingProgress: null,
          pendingAnswersResolved: false,
        }),
      ).toBe(hasMessageToSend);
    }
  });

  it("stays quiet on an unanswered question, even with text typed", () => {
    expect(
      composerEnterWouldSubmit({
        hasMessageToSend: true,
        pendingProgress: question(true, false),
        pendingAnswersResolved: false,
      }),
    ).toBe(false);
    expect(
      composerEnterWouldSubmit({
        hasMessageToSend: true,
        pendingProgress: question(false, false),
        pendingAnswersResolved: false,
      }),
    ).toBe(false);
  });

  it("speaks up when Enter would submit the last answer or advance to the next question", () => {
    expect(
      composerEnterWouldSubmit({
        hasMessageToSend: false,
        pendingProgress: question(true, false),
        pendingAnswersResolved: true,
      }),
    ).toBe(true);
    expect(
      composerEnterWouldSubmit({
        hasMessageToSend: false,
        pendingProgress: question(false, true),
        pendingAnswersResolved: false,
      }),
    ).toBe(true);
  });
});
