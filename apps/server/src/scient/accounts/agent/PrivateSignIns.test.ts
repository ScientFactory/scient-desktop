import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  AuthSessionId,
  AuthStandardClientScopes,
  AuthPreviewOperateScope,
  AuthSettingsWriteScope,
  PreviewTabId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { PrivateSignIns } from "./PrivateSignIns.ts";
import { trustedSignInDevice } from "./signInDevice.ts";

const job = {
  threadId: ThreadId.make("message-yourself"),
  runId: RunId.make("unique-request"),
  storeId: "linked-owner",
  self: "own-chat",
};
const tabId = PreviewTabId.make("protected-browser-tab");
const threadId = ThreadId.make("scient-paper-get");
const phone = { sessionId: AuthSessionId.make("phone-session"), proofKeyThumbprint: "trusted-key" };
const second = {
  sessionId: AuthSessionId.make("tablet-session"),
  proofKeyThumbprint: "another-key",
};

const setup = Effect.gen(function* () {
  const registry = new PrivateSignIns();
  registry.jobs([job]);
  const older = yield* registry.view(threadId, tabId);
  let permitted = true;
  const attempt = registry.protect({
    job,
    tabId,
    threadId,
    profileName: "University",
    permitted: Effect.sync(() => permitted),
  });
  expect(older?.signal.aborted).toBe(true);
  expect(yield* registry.view(threadId, tabId)).toBeUndefined();
  expect(yield* registry.invitations(job)).toEqual([]);
  attempt.show("first", "idp.example.org", 30000);
  const [invitation] = yield* registry.invitations(job);
  expect(invitation?.url).toMatch(/^https:\/\/app\.scientfactory\.com\/finish#[a-zA-Z0-9_-]{43}$/);
  const locator = new URL(invitation!.url).hash.slice(1);
  expect(invitation?.id).not.toBe(locator);
  const access = (action: "inspect" | "release" | "claim", device = phone) =>
    registry.access({ locator, action }, device);
  return {
    registry,
    attempt,
    locator,
    access,
    revoke: () => {
      permitted = false;
    },
  };
});
it.effect("requires an owner device and the exact self job for a sign-in invitation", () =>
  Effect.gen(function* () {
    const { registry, locator, access } = yield* setup;
    for (const wrong of [
      { ...job, threadId },
      { ...job, runId: RunId.make("another-run") },
      { ...job, self: "peer" },
      { ...job, storeId: "different-store" },
    ])
      expect(yield* registry.invitations(wrong)).toEqual([]);
    expect(yield* registry.access({ locator, action: "claim" })).toEqual({ state: "unavailable" });
    const selfJob = registry.jobTag(job)!;
    expect(selfJob).toMatch(/^[a-f0-9]{64}$/);
    expect(registry.job({ ...job, selfJob })).toEqual(job);
    expect(registry.job({ ...job, selfJob: "different" })).toBeUndefined();
    const review = yield* access("inspect");
    expect(review).toEqual({
      state: "pending",
      site: "idp.example.org",
      profileName: "University",
      expiresAt: "1970-01-01T00:00:30.000Z",
    });
    const results = yield* Effect.all([access("claim"), access("claim", second)], {
      concurrency: "unbounded",
    });
    expect(results.map((r) => r.state).toSorted()).toEqual(["busy", "claimed"]);
    const owner = results[0].state === "claimed" ? phone : second;
    const claimed = yield* access("inspect", owner);
    if (claimed.state !== "claimed") throw new Error("missing private claim");
    expect(claimed).toMatchObject({ tabId, threadId });
    expect(claimed.viewerKey).not.toBe(locator);
    expect((yield* access("release", { ...owner, proofKeyThumbprint: "other-key" })).state).toBe(
      "busy",
    );
    expect(yield* access("claim", owner)).toEqual(claimed);
    expect((yield* access("release", owner)).state).toBe("pending");
    expect(yield* access("claim", owner)).not.toEqual(claimed);
  }),
);
it.effect("does not revive the first claim after Stop, a re-link, replacement, or restart", () =>
  Effect.gen(function* () {
    for (const end of ["Stop", "relink", "replacement", "expired", "revoked", "finish"]) {
      yield* TestClock.setTime(0);
      const { registry, attempt, locator, access, revoke } = yield* setup;
      const claim = yield* access("claim");
      if (claim.state !== "claimed") throw new Error("missing private claim");
      const proof = { sessionId: phone.sessionId, viewerKey: claim.viewerKey };
      const connection = yield* registry.view(threadId, tabId, proof);
      expect(connection?.signal.aborted).toBe(false);
      if (end === "Stop") registry.jobs([]);
      if (end === "relink") registry.jobs([{ ...job, storeId: "changed" }]);
      if (end === "replacement") attempt.show("second", "other.example.org", 25000);
      if (end === "expired") yield* TestClock.adjust("30 seconds");
      if (end === "revoked") revoke();
      if (end === "finish") attempt.finish();
      registry.jobs([job]);
      expect(yield* access("claim")).toEqual({ state: "unavailable" });
      expect(connection?.signal.aborted).toBe(true);
      if (end !== "replacement") expect(yield* attempt.current).toBe(false);
      expect(yield* registry.view(threadId, tabId, proof)).toBeUndefined();
      expect(yield* new PrivateSignIns().access({ locator, action: "claim" }, phone)).toEqual({
        state: "unavailable",
      });
    }
  }),
);
it.effect("revoking the paired device stops an already-open viewer without a client poll", () =>
  Effect.gen(function* () {
    const { registry, attempt, locator } = yield* setup;
    let allowed = true;
    const device = yield* trustedSignInDevice(
      {
        ...phone,
        subject: "cloud-connect",
        method: "bearer-access-token" as const,
        scopes: AuthStandardClientScopes,
      },
      { isConnectDeviceTrusted: () => Effect.succeed(allowed) },
    );
    const claim = yield* registry.access({ action: "claim", locator }, device);
    if (claim.state !== "claimed") throw new Error("missing claim");
    const live = yield* registry.view(threadId, tabId, {
      sessionId: phone.sessionId,
      viewerKey: claim.viewerKey,
    });
    expect(live?.signal.aborted).toBe(false);
    allowed = false;
    expect(yield* attempt.current).toBe(false);
    expect(live?.signal.aborted).toBe(true);
    allowed = true;
    expect(yield* registry.access({ action: "claim", locator }, device)).toEqual({
      state: "unavailable",
    });
  }),
);
it.effect("requires a trusted Connect proof and both scopes, even when the link is known", () =>
  Effect.gen(function* () {
    const session = {
      ...phone,
      subject: "cloud-connect",
      method: "bearer-access-token" as const,
      scopes: AuthStandardClientScopes,
    };
    const grants = {
      isConnectDeviceTrusted: (key: string) => Effect.succeed(key === phone.proofKeyThumbprint),
    };
    expect(yield* trustedSignInDevice(session, grants)).toMatchObject(phone);
    for (const other of [
      { ...session, subject: "paired" },
      { ...session, proofKeyThumbprint: "untrusted" },
      { ...session, proofKeyThumbprint: "" },
      { ...session, scopes: [AuthPreviewOperateScope] },
      { ...session, scopes: [AuthSettingsWriteScope] },
    ])
      expect(yield* trustedSignInDevice(other, grants)).toBeUndefined();
  }),
);
