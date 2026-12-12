import { EnvironmentId, type PullRequestFilterOptions } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mergePullRequestFilterOptionsView } from "./pullRequests";

describe("pull request filter-option state", () => {
  it("keeps healthy options and exposes host failures alongside environment failures", () => {
    const labels = [{ name: "release", color: null }];
    const authors = [{ login: "octocat", name: null, avatarUrl: null }];
    const partialFailure = "Some repositories could not be searched.";
    const queryError = "The environment request failed.";

    const view = mergePullRequestFilterOptionsView(
      [
        [
          EnvironmentId.make("healthy"),
          { labels, authors, references: [], truncated: false } satisfies PullRequestFilterOptions,
        ],
        [
          EnvironmentId.make("partial"),
          { labels: [], authors: [], references: [], truncated: false, partialFailure },
        ],
      ],
      queryError,
    );

    expect(view.labels).toEqual(labels);
    expect(view.authors).toEqual(authors);
    expect(view.truncated).toBe(false);
    expect(view.error?.split("\n")).toEqual([queryError, partialFailure]);
  });
});
