import { RunId } from "@t3tools/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const stoppedAt = new Date(2026, 9, 20, 12, 0);

describe("usageLimitRecoveryBannerItem with another signed-in model", () => {
  it("offers to continue with it, also when the reset time is unknown", () => {
    const item = usageLimitRecoveryBannerItem({
      runId: RunId.make("run-1"),
      errorCode: null,
      resetAt: null,
      stoppedAt: stoppedAt.toISOString(),
      settled: false,
      requestPending: false,
      snoozedUntil: null,
      recovery: null,
      timestampFormat: "12-hour",
      onChange: async () => {},
      continueWith: { modelName: "GPT-6 Luna", onContinue: () => {} },
    });
    expect(renderToStaticMarkup(<>{item.actions}</>)).toContain("Continue with GPT-6 Luna");
  });
});
