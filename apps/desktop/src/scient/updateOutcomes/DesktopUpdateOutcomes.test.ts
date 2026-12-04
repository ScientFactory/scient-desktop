import { describe, expect, it } from "@effect/vitest";

import { checkTrigger } from "./DesktopUpdateOutcomes.ts";

describe("checkTrigger", () => {
  it("counts the pollers and their retries as background checks", () => {
    for (const reason of [
      "startup",
      "poll",
      "resume",
      "startup-retry",
      "poll-retry",
      "resume-retry",
    ]) {
      expect(checkTrigger(reason)).toBe("background");
    }
  });

  it("counts a check someone asked for as theirs", () => {
    expect(checkTrigger("menu")).toBe("user");
    expect(checkTrigger("retry")).toBe("user");
  });
});
