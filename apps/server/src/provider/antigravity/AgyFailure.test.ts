import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";

import { agyFailure, isAgyFailureReport } from "./AgyFailure.ts";

const now = DateTime.makeUnsafe("2026-12-23T07:56:00.000Z");

describe("agyFailure", () => {
  it("reads a failed run's report, without its machine-readable line", () => {
    const stderr =
      'error: Model not found.\nAGY_ERROR: {"short_error":"NOT_FOUND (code 404): Model not found.","status":"NOT_FOUND","error_code":404,"code_kind":"http"}\n';
    expect(agyFailure(stderr, now)).toEqual({
      message: "Model not found.",
      usageLimit: false,
      code: "NOT_FOUND",
      httpStatus: 404,
    });
    expect(agyFailure("AGY_ERROR: print timeout reached", now).message).toBe(
      "print timeout reached",
    );
  });

  it("recognizes a spent quota stated only in words", () => {
    expect(agyFailure("Individual quota reached. Resets in 1h30m.", now)).toEqual({
      message: "Individual quota reached. Resets in 1h30m.",
      usageLimit: true,
      resetAt: "2026-12-23T09:26:00.000Z",
    });
  });

  it("does not take a later crash for the run's own report", () => {
    expect(isAgyFailureReport('AGY_ERROR: {"short_error":"x"}\npanic: runtime error')).toBe(false);
  });
});
