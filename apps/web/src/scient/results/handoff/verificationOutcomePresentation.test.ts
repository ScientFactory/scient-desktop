import type { ResultHandoffVerification } from "@t3tools/contracts";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { verificationOutcomeSummary } from "./verificationOutcomePresentation";

const env: NonNullable<ResultHandoffVerification["environment"]> = {
  language: "Python",
  version: "3.12.13",
  platform: "darwin",
  architecture: "arm64",
  locale: "en_US.UTF-8",
  timezone: "UTC",
};

describe("verificationOutcomeSummary", () => {
  it("uses Verified only when all outputs matched without caveats", () => {
    expect(
      verificationOutcomeSummary(
        {
          status: "verified",
          environment: env,
          outputs: [
            { path: "metrics.json", status: "matched" },
            { path: "roc.png", status: "matched" },
          ],
        },
        mSource,
      ),
    ).toEqual({ label: "Verified", completed: true });
  });
});
