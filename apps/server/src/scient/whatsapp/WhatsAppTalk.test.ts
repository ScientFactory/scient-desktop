import { expect, it } from "@effect/vitest";
import { PreviewTabId } from "@t3tools/contracts/preview";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { PrivateSignIns } from "../accounts/agent/PrivateSignIns.ts";
import { makeTalkHandoffs } from "./WhatsAppTalk.ts";

const owner = {
  threadId: ThreadId.make("thread"),
  runId: RunId.make("run"),
  storeId: "store",
  self: "123@s.whatsapp.net",
};

it.effect.each([
  { state: "unknown", papers: 0, saved: 0, unfiled: 0, expected: "unrelated" },
  { state: "working", papers: 2, saved: 0, unfiled: 0, expected: "working" },
  {
    state: "working",
    papers: 2,
    saved: 1,
    unfiled: 0,
    expected: { saved: 1, savedKey: "batch", pending: true },
  },
  {
    state: "needs-you",
    papers: 2,
    saved: 1,
    unfiled: 0,
    expected: { saved: 1, savedKey: "batch", pending: true },
  },
  { state: "needs-you", papers: 1, saved: 0, unfiled: 0, expected: "unrelated" },
  { state: "issue", papers: 2, saved: 0, unfiled: 0, expected: "unavailable" },
  {
    state: "issue",
    papers: 2,
    saved: 1,
    unfiled: 0,
    expected: { saved: 1, savedKey: "batch", pending: false },
  },
  {
    state: "saved",
    papers: 1,
    saved: 1,
    unfiled: 1,
    expected: { saved: 1, savedKey: "batch", pending: false },
  },
  { state: "saved", papers: 2, saved: 1, unfiled: 0, expected: "unavailable" },
  { state: "saved", papers: 0, saved: 0, unfiled: 0, expected: "unavailable" },
  { state: "saved", papers: 2, saved: 2, unfiled: 0, expected: "saved" },
] as const)(
  "checks $state for $papers papers, $saved saved, $unfiled unfiled",
  ({ state, papers, saved, unfiled, expected }) =>
    Effect.gen(function* () {
      const hooks = yield* makeTalkHandoffs(new PrivateSignIns(), (job) => {
        expect(job).toEqual(owner);
        return Effect.succeed({ state, papers, saved, unfiled, savedKey: "batch" });
      });
      expect(yield* hooks.paperProgress(owner)).toEqual(expected);
    }),
);

it.effect(
  "waits only for a live sign-in owned by the self job and disarms it on listener exit",
  () =>
    Effect.gen(function* () {
      const signIns = new PrivateSignIns();
      const { threadId, runId, self, storeId } = owner;
      const protect = () =>
        signIns.protect({
          tabId: PreviewTabId.make("preview"),
          threadId,
          job: owner,
          permitted: Effect.succeed(true),
          profileName: "profile",
        });
      const tab = protect();
      let replacement: ReturnType<typeof protect> | undefined;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const hooks = yield* makeTalkHandoffs(signIns, () =>
            Effect.succeed({ state: "needs-you", papers: 1, saved: 0, unfiled: 0, savedKey: "" }),
          );
          hooks.selfJobs([owner]);
          tab.show("first", "example.invalid", 1_000);
          expect(yield* hooks.paperProgress(owner)).toBe("working");
          expect(yield* hooks.paperProgress({ ...owner, runId: RunId.make("other") })).toBe(
            "unrelated",
          );
          expect(yield* hooks.signInInvitations(threadId, runId, "other", self)).toEqual([]);
          expect(yield* hooks.signInInvitations(threadId, runId, storeId, "other")).toEqual([]);
          const [initial] = yield* hooks.signInInvitations(threadId, runId, storeId, self);
          expect(initial?.expiresAt).toBe(1_000);
          expect(initial?.id).toBeTruthy();
          expect(yield* hooks.signInInvitations(threadId, runId, storeId, self)).toEqual([initial]);
          yield* TestClock.adjust("1 second");
          expect(yield* hooks.paperProgress(owner)).toBe("unrelated");
          // Expiry ends that attempt. A fresh attempt may issue a new invitation.
          expect(tab.active()).toBe(false);
          replacement = protect();
          replacement.show("second", "example.invalid", 2_000);
          expect(replacement.active()).toBe(true);
          expect(yield* hooks.paperProgress(owner)).toBe("working");
          const [second] = yield* hooks.signInInvitations(threadId, runId, storeId, self);
          expect(second?.id).not.toBe(initial?.id);
        }),
      );
      expect(tab.active()).toBe(false);
      expect(replacement?.active()).toBe(false);
      expect(signIns.job(owner)).toBeUndefined();
      expect(yield* signIns.invitations(owner)).toEqual([]);
    }),
);
