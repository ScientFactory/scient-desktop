import {
  type PullRequestCheck,
  PullRequestComment,
  ThreadPullRequestWatch,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { evaluatePullRequestWatch as evaluate } from "./pullRequestWatch.ts";

// These cases read the head once or at one moment, so the no-checks notice never comes due.
const evaluatePullRequestWatch = (
  ...args: Parameters<typeof evaluate> extends [...infer Head, number] ? Head : never
) => evaluate(...args, 0);

const STARTED = "2026-10-02T12:00:00.000Z";

const watch = (overrides: Partial<ThreadPullRequestWatch> = {}): ThreadPullRequestWatch => ({
  startedAt: STARTED,
  headSha: null,
  failedChecks: [],
  passed: false,
  passedChecks: [],
  remarksThrough: STARTED,
  remarkIds: [],
  conflicting: false,
  wakes: 0,
  ...overrides,
});

const check = (name: string, status: PullRequestCheck["status"]): PullRequestCheck => ({
  name,
  status,
  description: null,
  url: `https://ci.example/${name}`,
});

// A Forgejo "warning" status as the Forgejo reader maps it: pending on the wire for released
// clients, with the outcome current readers settle on. The mapping itself is tested beside the
// reader in @t3tools/source-control-forgejo (forgejoPullRequestJson.scient.test.ts).
const forgejoWarningCheck = (context: string): PullRequestCheck => ({
  name: context,
  status: "pending",
  outcome: "warning",
  description: "finished with warnings",
  url: null,
});

type Detail = Parameters<typeof evaluatePullRequestWatch>[1];

// Forgejo declares no `checksAlwaysReport`.
const forgejoCapabilities: Detail["capabilities"] = {
  diff: true,
  comment: true,
  actions: [],
  mergeMethods: [],
  search: false,
  review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
  reviewers: { request: false, listCandidates: false },
  checksAlwaysReport: false,
};

const detail = (overrides: Partial<Detail> = {}): Detail => ({
  capabilities: forgejoCapabilities,
  headSha: "aaaaaaaaaa",
  checks: [check("lint", "success"), check("test", "pending")],
  mergeability: "mergeable",
  viewer: "agent-user",
  author: { login: "agent-user", name: null, avatarUrl: null },
  ...overrides,
});

const noRemarks: ReadonlyArray<PullRequestComment> = [];

describe("evaluatePullRequestWatch with Forgejo warnings", () => {
  it.each(["pending", "neutral"] as const)(
    "does not report a Forgejo warning as passed with a %s wire status",
    (status) => {
      const requiredWarning = { ...forgejoWarningCheck("lint"), status, required: true };
      const result = evaluatePullRequestWatch(
        watch(),
        detail({ checks: [requiredWarning] }),
        noRemarks,
      );

      assert.deepEqual(result.changes, []);
      assert.isFalse(result.next.passed);
    },
  );

  it("settles an owed advisory warning without reporting the checks passed", () => {
    const required = { ...check("required", "success"), required: true };
    const early = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [required, check("lint", "pending")] }),
      noRemarks,
    );
    assert.deepEqual(early.changes, [{ kind: "checks-passed", count: 1, required: true }]);
    assert.deepEqual(early.next.owedChecks, ["lint"]);

    const warning = evaluatePullRequestWatch(
      early.next,
      detail({ checks: [required, forgejoWarningCheck("lint")] }),
      noRemarks,
    );
    assert.deepEqual(warning.changes, []);
    assert.deepEqual(warning.next.owedChecks, []);
    assert.isTrue(warning.next.passed);
    assert.deepEqual(
      evaluatePullRequestWatch(
        warning.next,
        detail({ checks: [required, forgejoWarningCheck("lint")] }),
        noRemarks,
      ).changes,
      [],
    );
  });

  // The warning outcome must not change how a plain neutral or skipped check counts.
  it("continues to treat neutral and skipped checks as passed", () => {
    const result = evaluatePullRequestWatch(
      watch(),
      detail({ checks: [check("neutral", "neutral"), check("skipped", "skipped")] }),
      noRemarks,
    );
    assert.deepEqual(result.changes, [{ kind: "checks-passed", count: 2, required: false }]);
  });
});
