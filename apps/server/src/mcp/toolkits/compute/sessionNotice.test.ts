import { describe, expect, it } from "@effect/vitest";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";

import { endedPredecessor, endedSessionMessage, replacedSessionNotice } from "./sessionNotice.ts";

const owner = { _tag: "agent", threadId: "thread" } as const;

const session = (
  overrides: Partial<Record<keyof ComputeSessionRecord, unknown>>,
): ComputeSessionRecord =>
  ({
    sessionId: "agent-new",
    languageId: "python",
    owner,
    status: "ready",
    identity: { runtimeProcessId: 1 },
    createdAt: "2026-12-18T10:00:00.000Z",
    closedAt: null,
    lostReason: null,
    ...overrides,
  }) as unknown as ComputeSessionRecord;

describe("the notice for a replaced session", () => {
  const current = session({});

  it("names the session that ended last, and why", () => {
    const older = session({
      sessionId: "agent-older",
      status: "stopped",
      createdAt: "2026-12-17T08:00:00.000Z",
    });
    const reaped = session({
      sessionId: "agent-reaped",
      status: "stopped",
      createdAt: "2026-12-18T08:00:00.000Z",
      closedAt: "2026-12-18T09:15:00.000Z",
      lostReason: "Closed after 60 minutes idle to free memory.",
    });
    const previous = endedPredecessor([older, reaped, current], current, owner);
    expect(previous?.sessionId).toBe("agent-reaped");
    const notice = replacedSessionNotice(previous!, current);
    expect(notice).toContain("new python session");
    expect(notice).toContain(
      "(agent-reaped) ended at 2026-12-18T09:15:00.000Z: Closed after 60 minutes idle to free memory.",
    );
    expect(notice).toContain("Variables, imports and data held in memory are gone");
    expect(notice).toContain("files on disk are unchanged");
  });

  it("says nothing for a first session, another chat's, another language's or a fresh run's", () => {
    const others = [
      session({
        sessionId: "other-chat",
        status: "stopped",
        owner: { _tag: "agent", threadId: "x" },
      }),
      session({ sessionId: "r", status: "stopped", languageId: "r" }),
      session({ sessionId: "fresh", status: "stopped", lifetime: "fresh" }),
      // Never answered, so it held nothing to lose.
      session({ sessionId: "failed-start", status: "failed", identity: null }),
      // Still live: not this owner's predecessor.
      session({ sessionId: "live", status: "ready", createdAt: "2026-12-18T09:00:00.000Z" }),
    ];
    expect(endedPredecessor(others, current, owner)).toBeNull();
    expect(endedPredecessor([current], current, owner)).toBeNull();
  });

  it("explains a session lost when the server restarted", () => {
    const lost = session({
      sessionId: "agent-lost",
      status: "lost",
      createdAt: "2026-12-01T08:00:00.000Z",
      closedAt: "2026-12-01T09:00:00.000Z",
      lostReason: "The server restarted while this session was running.",
    });
    expect(replacedSessionNotice(lost, current)).toContain(
      "ended at 2026-12-01T09:00:00.000Z: The server restarted while this session was running.",
    );
  });

  it("tells an agent naming an ended session why it ended", () => {
    const message = endedSessionMessage(
      session({ sessionId: "agent-old", status: "stopped", closedAt: "2026-12-18T09:00:00.000Z" }),
    );
    expect(message).toContain("Session 'agent-old' was stopped at 2026-12-18T09:00:00.000Z.");
    expect(message).toContain("Its variables are gone");
  });

  it("gives the same reason in the notice and to an agent naming the ended session", () => {
    const closed = session({
      sessionId: "agent-reaped",
      status: "stopped",
      closedAt: "2026-12-18T09:15:00.000Z",
      lostReason: "Closed to make room for another session",
    });
    const reason =
      "ended at 2026-12-18T09:15:00.000Z: Closed to make room for another session. ";
    expect(endedSessionMessage(closed)).toContain(`Session 'agent-reaped' ${reason}`);
    expect(replacedSessionNotice(closed, current)).toContain(`(agent-reaped) ${reason}`);
  });

  it("does not claim a one-run session lost variables", () => {
    const message = endedSessionMessage(
      session({ sessionId: "fresh", status: "stopped", lifetime: "fresh" }),
    );
    expect(message).toBe(
      "Session 'fresh' ran one file once and was stopped. Read its runs with scient_compute_output. Omit session to run code in this chat's own session, which starts when needed, or a saved script from a clean start.",
    );
  });
});
