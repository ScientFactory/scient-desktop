import { assert, describe, it } from "@effect/vitest";

import {
  assertScientBetaTargetAheadOfStable,
  isExactScientReleaseVersion,
  scientServerAssetName,
} from "./scientRelease.ts";

describe("Scient release distribution", () => {
  it("rejects Beta candidates behind or equal to current Stable", () => {
    assert.doesNotThrow(() =>
      assertScientBetaTargetAheadOfStable("0.6.23-beta.20261010.1", "0.6.22"),
    );
    assert.throws(() => assertScientBetaTargetAheadOfStable("0.0.46-beta.20261010.1", "0.6.22"));
    assert.throws(() => assertScientBetaTargetAheadOfStable("0.6.22-beta.20261010.1", "0.6.22"));
  });

  it("rejects channel names and shell-like values", () => {
    assert.isFalse(isExactScientReleaseVersion("latest"));
    assert.isFalse(isExactScientReleaseVersion("00.6.0"));
    assert.isFalse(isExactScientReleaseVersion("0.6.0; touch /tmp/no"));
    assert.throws(() => scientServerAssetName("latest"));
  });
});
