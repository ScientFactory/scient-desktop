import { describe, expect, it } from "@effect/vitest";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";

import { ownedSession, ownedSessionWithNotice, type AgentScope } from "./agentComputeScope.ts";

describe("an agent's compute session", () => {
  it.effect("is started once when a chat's first two calls arrive together", () =>
    Effect.gen(function* () {
      const sessions: ComputeSessionRecord[] = [];
      let starts = 0;
      const gateway = {
        listSessions: () => Effect.yieldNow.pipe(Effect.as([...sessions])),
        startSession: (input: Pick<ComputeSessionRecord, "sessionId" | "languageId" | "owner">) =>
          Effect.sync(() => {
            starts += 1;
            const session = { ...input, status: "ready" } as ComputeSessionRecord;
            sessions.push(session);
            return session;
          }),
      };
      const scope = { cwd: "/project", threadId: "thread", gateway } as unknown as AgentScope;
      const owner = { _tag: "agent", threadId: "thread" } as const;
      const [first, second] = yield* Effect.all(
        [ownedSession(scope, "python", owner), ownedSession(scope, "python", owner)],
        { concurrency: 2 },
      );
      expect(starts).toBe(1);
      expect(second.sessionId).toBe(first.sessionId);
    }),
  );

  // regression: after a session was closed or lost, the next call silently started a new one and
  // the agent learned only from a NameError.
  describe("tells the agent once when its namespace is gone", () => {
    const fakeGateway = (initial: ReadonlyArray<ComputeSessionRecord>) => {
      const sessions = [...initial];
      let started = 0;
      return {
        sessions,
        gateway: {
          listSessions: () => Effect.succeed([...sessions]),
          startSession: (input: Pick<ComputeSessionRecord, "sessionId" | "languageId" | "owner">) =>
            Effect.sync(() => {
              started += 1;
              const session = {
                ...input,
                status: "ready",
                generation: 1,
                identity: {},
                createdAt: `2026-12-18T10:00:0${started}.000Z`,
              } as unknown as ComputeSessionRecord;
              sessions.push(session);
              return session;
            }),
        },
      };
    };
    const owner = { _tag: "agent", threadId: "thread" } as const;

    it.effect("after the previous session was closed", () =>
      Effect.gen(function* () {
        const { gateway } = fakeGateway([
          {
            sessionId: "agent-old",
            languageId: "python",
            owner,
            status: "stopped",
            generation: 1,
            identity: {},
            createdAt: "2026-12-18T08:00:00.000Z",
            closedAt: "2026-12-18T09:30:00.000Z",
            lostReason: "Closed after 60 minutes idle to free memory.",
          } as unknown as ComputeSessionRecord,
        ]);
        const scope = { cwd: "/replaced", threadId: "thread", gateway } as unknown as AgentScope;
        const first = yield* ownedSessionWithNotice(scope, "python", owner);
        expect(first.notice).toContain("Your previous one (agent-old) ended");
        expect(first.notice).toContain("Closed after 60 minutes idle");
        const second = yield* ownedSessionWithNotice(scope, "python", owner);
        expect(second.session.sessionId).toBe(first.session.sessionId);
        expect(second.notice).toBeNull();
      }),
    );

    it.effect("after its session was restarted", () =>
      Effect.gen(function* () {
        const { gateway, sessions } = fakeGateway([]);
        const scope = { cwd: "/restarted", threadId: "thread", gateway } as unknown as AgentScope;
        const first = yield* ownedSessionWithNotice(scope, "python", owner);
        expect(first.notice).toBeNull();
        sessions[0] = { ...sessions[0]!, generation: 2 } as ComputeSessionRecord;
        expect((yield* ownedSessionWithNotice(scope, "python", owner)).notice).toContain(
          "was restarted since your last call",
        );
        expect((yield* ownedSessionWithNotice(scope, "python", owner)).notice).toBeNull();
      }),
    );

    it.effect("on the first call that can show it", () =>
      Effect.gen(function* () {
        const { gateway } = fakeGateway([
          {
            sessionId: "agent-lost",
            languageId: "python",
            owner,
            status: "lost",
            generation: 1,
            identity: {},
            createdAt: "2026-12-18T08:00:00.000Z",
            closedAt: "2026-12-18T09:00:00.000Z",
            lostReason: "The server restarted while this session was running.",
          } as unknown as ComputeSessionRecord,
        ]);
        const scope = { cwd: "/pending", threadId: "thread", gateway } as unknown as AgentScope;
        // A package install starts the session but has nowhere to say it.
        yield* ownedSession(scope, "python", owner);
        expect((yield* ownedSessionWithNotice(scope, "python", owner)).notice).toContain(
          "The server restarted",
        );
      }),
    );
  });
});
