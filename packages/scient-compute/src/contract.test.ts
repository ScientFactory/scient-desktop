import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { ComputeManagedRuntimeStatus, ComputeOutput } from "./contract.ts";

const decodeOutput = Schema.decodeUnknownSync(ComputeOutput);

describe("compute contract", () => {
  it("accepts managed status from older hosts and preserves new generation identity", () => {
    const decode = Schema.decodeUnknownSync(ComputeManagedRuntimeStatus);
    const previousStatus = {
      installed: true,
      selection: "managed",
      runtimeVersion: "Python 3.12.13",
      toolkitRevision: "reviewed-1",
      updateAvailable: false,
      operation: null,
      failureMessage: null,
    };
    expect(decode(previousStatus).generationId).toBeUndefined();
    expect(decode(previousStatus).toolkitIds).toEqual([]);
    expect(decode(previousStatus).toolkitChanges).toBeUndefined();
    expect(decode({ ...previousStatus, toolkitChanges: [] }).toolkitChanges).toEqual([]);
    expect(() =>
      decode({
        ...previousStatus,
        toolkitChanges: Array.from({ length: 65 }, () => ({
          toolkitId: "python-image-analysis",
          install: true,
          state: "queued",
          error: null,
        })),
      }),
    ).toThrow();
    expect(decode({ ...previousStatus, generationId: "repaired-1" }).generationId).toBe(
      "repaired-1",
    );
    expect(
      decode({
        ...previousStatus,
        generationId: "repaired-2",
        toolkitIds: ["python-data-and-figures"],
      }).toolkitIds,
    ).toEqual(["python-data-and-figures"]);
    expect(
      decode({ ...previousStatus, installed: false, generationId: null }).generationId,
    ).toBeNull();
  });

  it("keeps older retained diagnostics readable without structured frames", () => {
    const output = decodeOutput({
      _tag: "diagnostic",
      sequence: 0,
      observedAt: "2026-08-19T00:00:00.000Z",
      diagnostic: {
        errorName: "ValueError",
        message: "bad value",
        traceback: ['  File "<string>", line 1, in <module>'],
      },
    });

    expect(output).toMatchObject({
      _tag: "diagnostic",
      diagnostic: { frames: [] },
    });
  });
});
