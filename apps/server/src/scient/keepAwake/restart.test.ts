// SCIENT-OWNED: automatic restart is stricter than a sleep hold.
import { describe, expect, it } from "@effect/vitest";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { canRestart as check } from "./restart.ts";
const local = AuthSessionId.make("local");
const remote = AuthSessionId.make("remote");
const canRestart = check.bind(null, local);
const shell = {
  status: "idle",
  activityRunStatus: null,
  pendingRuntimeRequest: null,
  pendingBackgroundTasks: [],
} as const;
describe("unattended restart", () => {
  it.each(["queued", "waiting", "running", "starting", "preparing"] as const)(
    "blocks a %s turn",
    (status) => {
      expect(canRestart([{ ...shell, status }], [], [])).toBe(false);
    },
  );
  it("blocks commands and terminal startup, but a persistent watch can resume", () => {
    expect(
      canRestart(
        [{ ...shell, pendingBackgroundTasks: [{ taskId: "job", kind: "command" }] }],
        [],
        [],
      ),
    ).toBe(false);
    expect(canRestart([], [{ status: "starting", hasRunningSubprocess: false }], [])).toBe(false);
    expect(canRestart([], [{ status: "running", hasRunningSubprocess: true }], [])).toBe(false);
    expect(
      canRestart(
        [{ ...shell, pendingBackgroundTasks: [{ taskId: "pr", kind: "monitor" }] }],
        [],
        [],
      ),
    ).toBe(true);
  });
  it("waits for active remote users and accepts a local Quit", () => {
    const active = { recentlyInteracted: true, visible: true, focused: true };
    expect(canRestart([], [], [{ ...active, sessionId: remote }])).toBe(false);
    expect(canRestart([], [], [{ ...active, sessionId: remote, recentlyInteracted: false }])).toBe(
      false,
    );
    expect(canRestart([], [], [{ ...active, sessionId: local }])).toBe(true);
  });
});
