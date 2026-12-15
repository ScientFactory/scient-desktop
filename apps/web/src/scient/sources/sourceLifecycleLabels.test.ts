import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { noticeChangesLine } from "./sourceLifecycleLabels";

describe("source lifecycle labels", () => {
  it("counts each paper of the weekly check once, under its most serious new notice", () => {
    expect(
      noticeChangesLine(
        [
          { sourceId: "a", kind: "expression-of-concern", change: "added" },
          { sourceId: "a", kind: "retraction", change: "added" },
          { sourceId: "b", kind: "retraction", change: "added" },
          { sourceId: "c", kind: "correction", change: "added" },
          { sourceId: "d", kind: "retraction", change: "withdrawn" },
        ],
        mSource,
      ),
    ).toBe(
      "The weekly check found: 2 papers were retracted, 1 paper was corrected, 1 paper was reinstated.",
    );
    expect(noticeChangesLine([], mSource)).toBeNull();
  });
});
