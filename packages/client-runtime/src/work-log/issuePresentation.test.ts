import { describe, expect, it } from "vite-plus/test";
import { activityIssuePolicy } from "./issuePresentation.ts";

describe("built-in issue ownership", () => {
  // regression: cdcacd8050 fix(chat): route capability failures to their owning controls
  it.each([
    // One row per consequence class: a misrouted kind fails its row.
    ["checkpoint.capture.failed", "file-history", false],
    ["provider.turn.start.failed", "turn", true],
    ["runtime.error", "turn", true],
  ] as const)("classifies %s by consequence", (kind, owner, severe) => {
    expect(activityIssuePolicy(kind)).toMatchObject({ owner, severe });
  });
  it("does not infer an unknown issue from a prototype key", () => {
    expect(activityIssuePolicy("__proto__")).toBeUndefined();
  });
});
