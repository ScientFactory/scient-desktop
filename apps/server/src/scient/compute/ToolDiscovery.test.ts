import { describe, expect, it, vi } from "vite-plus/test";

import { runToolScan, type ToolScanMessage } from "./ToolDiscovery.ts";
import type { FoundLanguageTool } from "./ToolScan.ts";

const perl: FoundLanguageTool = {
  languageId: "perl",
  name: "perl",
  executable: "/usr/bin/perl",
  identity: "/usr/bin/perl",
  version: null,
  origin: null,
};

/** A scan whose worker is driven by hand, as a real one would answer or stall. */
function harness(stalled: ReadonlyArray<string> = []) {
  const runs: Array<{
    skip: ReadonlyArray<string>;
    send: (message: ToolScanMessage) => void;
    fail: () => void;
    stopped: boolean;
  }> = [];
  const stalls: string[] = [];
  const result = runToolScan(
    (skip, onMessage, onFailure) => {
      const run = { skip, send: onMessage, fail: onFailure, stopped: false };
      runs.push(run);
      return {
        stop: () => {
          run.stopped = true;
          return new Promise<void>(() => undefined);
        },
      };
    },
    stalled,
    (source) => stalls.push(source),
    () => undefined,
    { count: 0 },
  );
  return { runs, stalls, result };
}

describe("the scan's deadline", () => {
  it("sets a stalled place aside, keeps what was found, and finishes the rest in a new worker", async () => {
    vi.useFakeTimers();
    try {
      const { runs, stalls, result } = harness();
      runs[0]!.send({ kind: "start", source: "/usr/bin" });
      runs[0]!.send({ kind: "found", source: "/usr/bin", tools: [perl] });
      runs[0]!.send({ kind: "start", source: "/mnt/dead" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(stalls).toEqual(["/mnt/dead"]);
      expect(runs[0]!.stopped).toBe(true);
      expect(runs[1]!.skip).toEqual(["/usr/bin", "/mnt/dead"]);
      runs[1]!.send({ kind: "done" });
      const snapshot = await result;
      expect(snapshot.complete).toBe(false);
      expect(snapshot.tools.get("perl")).toEqual([perl]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers when the worker cannot start", async () => {
    const { runs, result } = harness();
    runs[0]!.fail();
    expect((await result).complete).toBe(false);
  });
});
