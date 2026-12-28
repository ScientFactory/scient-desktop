import type {
  PullRequestCheck,
  PullRequestComment,
  PullRequestReviewThread,
} from "@t3tools/contracts/pullRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFixFindingsHandoff,
  classifyPullRequestChecks,
  describePullRequestChecks,
  groupPullRequestChecks,
} from "./pullRequestDetail.logic";
import { pullRequestChecksState, summarizePullRequestChecks } from "./pullRequestPresentation";

const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  name,
  status,
  description: null,
  url: null,
});

describe("pull request warning checks", () => {
  it("keeps terminal warnings distinct from passing and failed checks", () => {
    const warning: PullRequestCheck = { ...check("lint", "neutral"), outcome: "warning" };
    const success = check("build", "success");
    const neutral = check("neutral", "neutral");
    const skipped = check("skipped", "skipped");
    expect(classifyPullRequestChecks([warning, success])).toBe("warning");
    expect(describePullRequestChecks([warning, success])).toBe("1 warning");
    expect(groupPullRequestChecks([warning, success, neutral, skipped])).toEqual({
      attention: [warning],
      running: [],
      completed: [success, neutral, skipped],
    });
    expect(pullRequestChecksState([warning, success])).toBe("warning");
    expect(summarizePullRequestChecks([warning, success])).toBe("1 warning");
  });

  it.each(["neutral", "pending", "failure"] as const)(
    "does not turn a %s warning outcome into a failing-check handoff",
    (status) => {
      const base = {
        number: 42,
        title: "Add the pull requests page",
        url: "https://github.com/example/repo/pull/42",
        headBranch: "feat/page",
        baseBranch: "main",
        state: "open" as const,
        isDraft: false,
        comments: [] as ReadonlyArray<PullRequestComment>,
        reviewThreads: [] as ReadonlyArray<PullRequestReviewThread>,
        commentsTruncated: false,
      };
      const failingCheck = { ...check("typecheck", "failure"), description: "2 errors" };
      const genuine = buildFixFindingsHandoff({ ...base, checks: [failingCheck] });
      expect(genuine.prompt).toContain(failingCheck.name);
      const withWarning = buildFixFindingsHandoff({
        ...base,
        checks: [
          failingCheck,
          { ...failingCheck, name: "advisory-warning", status, outcome: "warning" },
        ],
      });
      expect(withWarning).toEqual(genuine);
    },
  );
});
