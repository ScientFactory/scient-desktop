import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { AccountId, type GuestSignInInput } from "@t3tools/contracts/scient/accounts";
import { AuthSessionId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AuthStandardClientScopes,
  AuthPreviewOperateScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { PreviewTabId } from "@t3tools/contracts/preview";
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

const browserKey = "a".repeat(43);
const otherBrowser = "b".repeat(43);
const configured = () => {
  const registry = new PrivateSignIns();
  registry.configure(Effect.succeed("host.example.org"), "Lab Mac");
  return registry;
};
const browser =
  (registry: PrivateSignIns, locator: string) =>
  (action: GuestSignInInput["action"], key = browserKey) =>
    registry.guest({ action, locator, browserKey: key });
const wrongCode = (code: string) => (code[0] === "0" ? "1" : "0") + code.slice(1);

it.effect("shares an existing tab only on request and requires the matching card approval", () =>
  Effect.gen(function* () {
    const registry = configured();
    const card = {
      handoffId: "existing",
      threadId,
      tabId,
      accountId: AccountId.make("acc_example_test"),
      accountName: "University",
      site: "example.org",
      kind: "passkey" as const,
      startedAt: "1970-01-01T00:00:00.000Z",
      expiresAt: "1970-01-01T00:00:30.000Z",
    };
    const status = registry.status(card.handoffId);
    expect(yield* status).toEqual({ state: "unavailable" });
    yield* registry.shareCard(card, PreviewTabId.make("other"), "University", Effect.succeed(true));
    expect(yield* status).toEqual({ state: "unavailable" });
    yield* registry.shareCard(card, tabId, "University", Effect.succeed(true));
    const link = yield* status;
    if (link.state !== "ready") throw new Error("Expected a shared sign-in");
    expect(link.url).toMatch(/^https:\/\/host\.example\.org\/finish#[\w-]{43}$/);
    const locator = new URL(link.url).hash.slice(1);
    const guest = browser(registry, locator);
    expect(yield* guest("inspect")).toEqual({
      state: "pending",
      kind: "existing",
      computer: "Lab Mac",
      site: card.site,
      expiresAt: card.expiresAt,
    });
    const request = yield* guest("claim");
    if (request.state !== "approval") throw new Error("Expected a browser challenge");
    expect(request.code).toMatch(/^\d{8}$/);
    expect(yield* guest("claim")).toEqual(request);
    expect(yield* guest("claim", otherBrowser)).toEqual({ state: "busy" });
    expect(yield* registry.guestView(threadId, tabId, locator)).toBeUndefined();
    expect(yield* registry.approveCard("other", request.code)).toBe(false);
    expect(yield* registry.approveCard(link.handoffId, wrongCode(request.code))).toBe(false);
    expect(yield* guest("claim")).toEqual(request);
    expect(yield* registry.approveCard(link.handoffId, request.code)).toBe(true);
    expect(yield* registry.approveCard(link.handoffId, request.code)).toBe(false);
    const claim = yield* guest("claim");
    if (claim.state !== "claimed") throw new Error("Expected an authorized browser");
    expect(yield* guest("finish")).toEqual({ state: "unavailable" });
    const live = yield* registry.guestView(threadId, tabId, claim.viewerKey);
    expect(live?.signal.aborted).toBe(false);
    registry.endCard(link.handoffId);
    expect(live?.signal.aborted).toBe(true);
    expect(yield* guest("claim")).toEqual({ state: "unavailable" });
    expect(yield* registry.guestView(threadId, tabId, claim.viewerKey)).toBeUndefined();
    expect(registry.protected(tabId)).toBe(false);
  }),
);

it.effect("a shared link ends after three minutes while its card keeps waiting for a new one", () =>
  Effect.gen(function* () {
    const registry = configured();
    const card = {
      handoffId: "long",
      threadId,
      tabId,
      accountId: AccountId.make("acc_example_test"),
      accountName: "University",
      site: "example.org",
      kind: "code" as const,
      startedAt: "1970-01-01T00:00:00.000Z",
      expiresAt: "1970-01-01T00:15:00.000Z",
    };
    const share = registry.shareCard(card, tabId, "University", Effect.succeed(true));
    yield* TestClock.adjust("1 minute");
    yield* share;
    const first = yield* registry.status(card.handoffId);
    expect(first).toMatchObject({ state: "ready", expiresAt: "1970-01-01T00:04:00.000Z" });
    yield* TestClock.adjust("3 minutes");
    expect(yield* registry.status(card.handoffId)).toEqual({ state: "unavailable" });
    expect(registry.protected(tabId)).toBe(false);
    yield* share;
    const second = yield* registry.status(card.handoffId);
    expect(second).toMatchObject({ state: "ready", expiresAt: "1970-01-01T00:07:00.000Z" });
    registry.endCard(card.handoffId);
  }),
);

const invited = Effect.gen(function* () {
  const context = yield* setup;
  const { registry, locator } = context;
  registry.configure(Effect.succeed("host.example.org"), "Lab Mac");
  const [invitation] = yield* registry.invitations(job);
  if (!invitation) throw new Error("Expected a private invitation");
  const guest = browser(registry, locator);
  expect(yield* guest("inspect")).toMatchObject({ state: "pending", kind: "whatsapp" });
  const request = yield* guest("claim");
  if (request.state !== "approval") throw new Error("Expected a WhatsApp challenge");
  return { ...context, guest, code: request.code, id: invitation.id };
});

it.effect("binds one browser approval to the exact invitation, job, owner and WhatsApp store", () =>
  Effect.gen(function* () {
    const { registry, guest, code, id, locator, access } = yield* invited;
    for (const wrong of [
      { ...job, threadId },
      { ...job, runId: RunId.make("another") },
      { ...job, self: "another-owner" },
      { ...job, storeId: "another-store" },
    ])
      expect(yield* registry.approve(wrong, code, id)).toBe(false);
    expect(yield* registry.approve(job, code, locator)).toBe(false);
    expect(yield* registry.approve(job, wrongCode(code), id)).toBe(false);
    expect(yield* guest("claim")).toEqual({ state: "approval", code });
    expect(yield* registry.approve(job, code, id)).toBe(true);
    expect(yield* registry.approve(job, code, id)).toBe(false);
    expect(yield* guest("claim", otherBrowser)).toEqual({ state: "busy" });
    const claim = yield* guest("claim");
    if (claim.state !== "claimed") throw new Error("Expected an authorized browser");
    expect(yield* registry.approve(job, code, id)).toBe(false);
    expect((yield* access("claim")).state).toBe("busy");
    expect(yield* guest("release", otherBrowser)).toEqual({ state: "busy" });
    expect(yield* registry.guestView(threadId, tabId, browserKey)).toBeUndefined();
    expect(yield* registry.guestView(job.threadId, tabId, claim.viewerKey)).toBeUndefined();
    const live = yield* registry.guestView(threadId, tabId, claim.viewerKey);
    expect(live?.signal.aborted).toBe(false);
    expect(yield* guest("claim")).toEqual(claim);
    const replacement = yield* registry.guestView(threadId, tabId, claim.viewerKey);
    expect(live?.signal.aborted).toBe(true);
    live?.close();
    expect(replacement?.signal.aborted).toBe(false);
    replacement?.close();
    const resumed = yield* registry.guestView(threadId, tabId, claim.viewerKey);
    expect(resumed?.signal.aborted).toBe(false);
    yield* guest("release");
    expect(resumed?.signal.aborted).toBe(true);
    expect(yield* guest("claim")).toEqual({ state: "unavailable" });
    expect(yield* registry.guestView(threadId, tabId, claim.viewerKey)).toBeUndefined();
  }),
);

it.effect(
  "keeps trusted viewer proofs off the guest route and invalidates an outstanding code",
  () =>
    Effect.gen(function* () {
      const { registry, access, guest, code, id } = yield* invited;
      const trusted = yield* access("claim");
      if (trusted.state !== "claimed") throw new Error("Expected a trusted claim");
      expect(yield* registry.approve(job, code, id)).toBe(false);
      expect(yield* registry.guestView(threadId, tabId, trusted.viewerKey)).toBeUndefined();
      expect(yield* guest("claim")).toEqual({ state: "busy" });
      yield* access("release");
      expect(yield* registry.approve(job, code, id)).toBe(false);
      expect((yield* guest("claim")).state).toBe("approval");
    }),
);

it.effect.each(["relink", "revoked", "expired", "replacement"] as const)(
  "rejects guest reconnect after %s",
  (event) =>
    Effect.gen(function* () {
      const { registry, guest, code, id, attempt, revoke } = yield* invited;
      expect(yield* registry.approve(job, code, id)).toBe(true);
      const claim = yield* guest("claim");
      if (claim.state !== "claimed") throw new Error("Expected a guest claim");
      const live = yield* registry.guestView(threadId, tabId, claim.viewerKey);
      expect(live?.signal.aborted).toBe(false);
      if (event === "relink") registry.jobs([{ ...job, storeId: "replacement" }]);
      if (event === "revoked") revoke();
      if (event === "expired") yield* TestClock.adjust("30 seconds");
      if (event === "replacement") attempt.show("next", "new.example.org", 60_000);
      expect(yield* guest("claim")).toEqual({ state: "unavailable" });
      expect(live?.signal.aborted).toBe(true);
      expect(yield* registry.guestView(threadId, tabId, claim.viewerKey)).toBeUndefined();
      expect(yield* registry.approve(job, code, id)).toBe(false);
    }),
);

it.effect("never applies a delayed approval to a replacement challenge in the same tab", () =>
  Effect.gen(function* () {
    const { registry, attempt, id, code } = yield* invited;
    const delayed = registry.approve(job, code, id);
    attempt.show("replacement", "other.example.org", 30_000);
    const [next] = yield* registry.invitations(job);
    if (!next) throw new Error("Expected a replacement invitation");
    const guest = browser(registry, new URL(next.url).hash.slice(1));
    const request = yield* guest("claim");
    if (request.state !== "approval") throw new Error("Expected a new browser challenge");
    // Delayed deliveries should never exhaust the replacement's code attempts.
    for (let i = 0; i < 5; i++) expect(yield* delayed).toBe(false);
    expect(yield* registry.approve(job, request.code, next.id)).toBe(true);
    expect((yield* guest("claim")).state).toBe("claimed");
  }),
);

const saved = { state: "saved", profileId: "new-profile", name: "Publisher" } as const;
const freshLink = (save: Effect.Effect<typeof saved | undefined>) =>
  Effect.gen(function* () {
    const registry = configured();
    const actions: string[] = [];
    let allowed = true;
    const link = yield* registry.startFresh({
      tabId,
      threadId,
      profileName: "Temporary",
      site: "example.org",
      permitted: Effect.sync(() => allowed),
      fresh: {
        save: Effect.sync(() => actions.push("save")).pipe(Effect.andThen(save)),
        discard: () => {
          actions.push("discard");
        },
      },
    });
    if (link.state !== "ready") throw new Error("Expected a fresh profile link");
    const locator = new URL(link.url).hash.slice(1);
    return {
      registry,
      actions,
      locator,
      guest: browser(registry, locator),
      id: link.handoffId,
      revoke: () => {
        allowed = false;
      },
    };
  });

it.effect(
  "waits for explicit Finish, consumes the fresh claim once and returns a concurrent saved status",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const save = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as(saved),
      );
      const { registry, actions, locator, guest, id } = yield* freshLink(save);
      expect(yield* guest("inspect")).toMatchObject({ state: "pending", kind: "new" });
      expect(yield* registry.access({ locator, action: "claim" }, phone)).toEqual({
        state: "unavailable",
      });
      expect(yield* guest("finish")).toEqual({ state: "unavailable" });
      const claim = yield* guest("claim");
      if (claim.state !== "claimed") throw new Error("Expected an isolated profile");
      const live = yield* registry.guestView(threadId, tabId, claim.viewerKey);
      expect(live?.signal.aborted).toBe(false);
      expect(yield* guest("finish", otherBrowser)).toEqual({ state: "busy" });
      expect(actions).toEqual([]);
      const finish = yield* guest("finish").pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const checking = yield* registry.status(id).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      const earlyStatus = checking.pollUnsafe();
      const disconnected = live?.signal.aborted;
      const stillProtected = registry.protected(tabId);
      const duplicate = yield* guest("finish");
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(finish)).toEqual({ state: "finished" });
      expect(disconnected).toBe(true);
      expect(stillProtected).toBe(true);
      expect(registry.protected(tabId)).toBe(false);
      expect(earlyStatus).toBeUndefined();
      expect(yield* Fiber.join(checking)).toEqual(saved);
      expect(yield* registry.status(id)).toEqual(saved);
      expect(duplicate).toEqual({ state: "unavailable" });
      expect(yield* guest("claim")).toEqual({ state: "unavailable" });
      expect(yield* registry.guestView(threadId, tabId, claim.viewerKey)).toBeUndefined();
      expect(actions).toEqual(["save", "discard"]);
    }),
);

it.effect.each(["cancel", "release", "revoked", "expired", "failed save"] as const)(
  "discards a fresh session once after %s and never reports a saved profile",
  (event) =>
    Effect.gen(function* () {
      const { registry, actions, guest, id, revoke } = yield* freshLink(Effect.undefined);
      const claim = yield* guest("claim");
      if (claim.state !== "claimed") throw new Error("Expected a fresh claim");
      const live = yield* registry.guestView(threadId, tabId, claim.viewerKey);
      expect(live?.signal.aborted).toBe(false);
      if (event === "cancel") expect(registry.cancel(id)).toBe(true);
      if (event === "release") yield* guest("release");
      if (event === "revoked") revoke();
      if (event === "expired") yield* TestClock.adjust("3 minutes");
      expect(yield* guest("finish")).toEqual({ state: "unavailable" });
      expect(live?.signal.aborted).toBe(true);
      expect(yield* registry.status(id)).toEqual({ state: "unavailable" });
      expect(registry.cancel(id)).toBe(false);
      expect(actions).toEqual(event === "failed save" ? ["save", "discard"] : ["discard"]);
    }),
);

it.effect("returns the saved profile if Finish overtakes a status poll resolving the host", () =>
  Effect.gen(function* () {
    const { registry, guest, id, actions } = yield* freshLink(Effect.succeed(saved));
    expect((yield* guest("claim")).state).toBe("claimed");
    const resolving = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    registry.configure(
      Deferred.succeed(resolving, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
        Effect.as("host.example.org"),
      ),
      "Lab Mac",
    );
    const poll = yield* registry.status(id).pipe(Effect.forkChild);
    yield* Deferred.await(resolving);
    expect(yield* guest("finish")).toEqual({ state: "finished" });
    yield* Deferred.succeed(release, undefined);
    expect(yield* Fiber.join(poll)).toEqual(saved);
    expect(actions).toEqual(["save", "discard"]);
  }),
);
