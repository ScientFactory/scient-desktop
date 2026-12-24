import { describe, expect, it } from "vite-plus/test";

import { deriveForkTitle } from "./scientForkTitle.ts";

const ORIGIN = { id: "thread-origin", title: "Origin conversation" };

function derive(input: {
  readonly origin?: { readonly id: string; readonly title: string };
  readonly originHasForkLineage?: boolean;
  readonly projectThreads?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}): string {
  return deriveForkTitle({
    origin: input.origin ?? ORIGIN,
    originHasForkLineage: input.originHasForkLineage ?? false,
    projectThreads: input.projectThreads ?? [ORIGIN],
  });
}

describe("deriveForkTitle", () => {
  it("skips suffixes already taken by sibling threads", () => {
    expect(
      derive({
        projectThreads: [
          ORIGIN,
          { id: "fork-a", title: "Origin conversation (2)" },
          { id: "fork-b", title: "Origin conversation (3)" },
        ],
      }),
    ).toBe("Origin conversation (4)");
  });

  it("preserves a meaningful suffix on a renamed fork", () => {
    expect(
      derive({
        origin: { id: "fork-a", title: "Experiment (2024)" },
        originHasForkLineage: true,
        projectThreads: [ORIGIN, { id: "fork-a", title: "Experiment (2024)" }],
      }),
    ).toBe("Experiment (2024) (2)");
  });

  it("increments generated numbering when reforking", () => {
    expect(
      derive({
        origin: { id: "fork-a", title: "Origin conversation (2)" },
        originHasForkLineage: true,
        projectThreads: [ORIGIN, { id: "fork-a", title: "Origin conversation (2)" }],
      }),
    ).toBe("Origin conversation (3)");
  });
});
