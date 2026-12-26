import { describe, expect, it } from "@effect/vitest";
import type { ComputeSessionRecord } from "@t3tools/contracts/scient-compute";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { ownedSession, type AgentScope } from "./agentComputeScope.ts";

describe("an agent's compute session", () => {
  it.effect("is started once when a chat's first two calls arrive together", () =>
    Effect.gen(function* () {
      const sessions: ComputeSessionRecord[] = [];
      let starts = 0;
      const gateway = {
        ownedSessions: () => Effect.yieldNow.pipe(Effect.as([...sessions])),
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
      expect(second.session.sessionId).toBe(first.session.sessionId);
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
          ownedSessions: () => Effect.succeed([...sessions]),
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
            lostReason: "Closed to make room for another session.",
          } as unknown as ComputeSessionRecord,
        ]);
        const scope = { cwd: "/replaced", threadId: "thread", gateway } as unknown as AgentScope;
        const first = yield* ownedSession(scope, "python", owner);
        expect(first.notice).toContain("Your previous one (agent-old) ended");
        expect(first.notice).toContain("Closed to make room");
        // A run that failed before its result was returned leaves the notice for the next one.
        expect((yield* ownedSession(scope, "python", owner)).notice).toBe(first.notice);
        yield* first.delivered;
        const second = yield* ownedSession(scope, "python", owner);
        expect(second.session.sessionId).toBe(first.session.sessionId);
        expect(second.notice).toBeNull();
      }),
    );

    it.effect("after its session was restarted", () =>
      Effect.gen(function* () {
        const { gateway, sessions } = fakeGateway([]);
        const scope = { cwd: "/restarted", threadId: "thread", gateway } as unknown as AgentScope;
        const first = yield* ownedSession(scope, "python", owner);
        expect(first.notice).toBeNull();
        sessions[0] = { ...sessions[0]!, generation: 2 } as ComputeSessionRecord;
        const restarted = yield* ownedSession(scope, "python", owner);
        expect(restarted.notice).toContain("was restarted since your last call");
        yield* restarted.delivered;
        expect((yield* ownedSession(scope, "python", owner)).notice).toBeNull();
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
        expect((yield* ownedSession(scope, "python", owner)).notice).toContain(
          "ended at 2026-12-18T09:00:00.000Z: The server restarted while this session was running.",
        );
      }),
    );
  });

  it.effect("is not reused while it is closing; a new one starts once its place is free", () =>
    Effect.gen(function* () {
      const owner = { _tag: "agent", threadId: "thread" } as const;
      const closing = {
        sessionId: "agent-closing",
        languageId: "python",
        owner,
        status: "stopping",
        generation: 1,
        identity: {},
        createdAt: "2026-12-18T08:00:00.000Z",
        closedAt: null,
        lostReason: null,
      } as unknown as ComputeSessionRecord;
      const ended = {
        ...closing,
        status: "stopped",
        closedAt: "2026-12-18T09:00:00.000Z",
        lostReason: "Closed to make room for another session.",
      } as ComputeSessionRecord;
      let current = closing;
      const order: string[] = [];
      const gateway = {
        ownedSessions: () => Effect.sync(() => [current]),
        subscribeSessions: () =>
          Effect.succeed(
            Stream.make({ _tag: "session-snapshot", session: closing }).pipe(
              Stream.concat(
                Stream.fromEffect(
                  Effect.sync(() => {
                    current = ended;
                    return { _tag: "session-updated", session: ended };
                  }),
                ),
              ),
            ),
          ),
        getSession: () => Effect.sync(() => (order.push("released"), current)),
        startSession: (input: object) =>
          Effect.sync(() => {
            order.push("started");
            return { ...closing, ...input, status: "ready", createdAt: "2026-12-18T09:00:01.000Z" };
          }),
      };
      const scope = { cwd: "/closing", threadId: "thread", gateway } as unknown as AgentScope;
      const { session, notice } = yield* ownedSession(scope, "python", owner);
      expect(session.sessionId).not.toBe("agent-closing");
      expect(order).toEqual(["released", "started"]);
      expect(notice).toContain("Closed to make room");
    }),
  );
});
