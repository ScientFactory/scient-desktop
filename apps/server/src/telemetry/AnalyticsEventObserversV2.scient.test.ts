import { describe, expect, it } from "@effect/vitest";
import { normalizeInheritedEvent } from "@scientfactory/analytics";
import { CommandId, EventId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ScientConversationFork } from "@t3tools/contracts/scientConversationFork";
import * as DateTime from "effect/DateTime";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import { createV2AnalyticsEventMapper } from "./AnalyticsEventObserversV2.ts";
import { analyticsRunRef, conversationDigest } from "./AnalyticsRunRef.ts";

const now = DateTime.makeUnsafe("2026-12-28T10:00:00Z");
const parent = ThreadId.make("private-parent");
const child = ThreadId.make("private-child");
const base = { id: EventId.make("private-event"), threadId: child, occurredAt: now };
const thread = makeThread(child, now, {
  historyOrigin: "scient_fork",
  forkLineage: { originThreadId: parent, baselineAssistantMessageId: null },
});
const created = { ...base, type: "thread.created" as const, payload: thread };
const update = { ...base, type: "thread.metadata-updated" as const, payload: thread };
const release = { appVersion: "0.6.46", buildChannel: "stable" as const };
const fork: ScientConversationFork = {
  commandId: CommandId.make("private-fork"),
  sourceThreadId: parent,
  workspaceMode: "local",
  status: "ready",
  cwd: "/private/checkout",
  checkpointRef: null,
  checkpointOid: null,
  attachmentCopies: [],
  error: null,
};
const refs = {
  conversationRef: conversationDigest(child),
  parentConversationRef: conversationDigest(parent),
};

describe("conversation references", () => {
  it("counts local and already ready worktree forks once without their private data", () => {
    for (const workspaceMode of ["local", "new-worktree"] as const) {
      const mapper = createV2AnalyticsEventMapper();
      const context = { conversationFork: { ...fork, workspaceMode }, refork: true };
      const result = mapper.event(created, context);
      expect(result).toMatchObject([
        { name: "thread.fork.completed", properties: { ...refs, refork: true, workspaceMode } },
      ]);
      expect(JSON.stringify(result)).not.toContain("private");
      expect(mapper.event(created, context)).toEqual([]);
      expect(mapper.event(update, context)).toEqual([]);
    }
  });
  it("waits through a failed setup, ignores ordinary threads and never reports an abandoned fork as ready", () => {
    const mapper = createV2AnalyticsEventMapper();
    const setup = (status: ScientConversationFork["status"]) => ({
      conversationFork: { ...fork, workspaceMode: "new-worktree" as const, status },
    });
    expect(mapper.event(created)).toEqual([]);
    expect(mapper.event(created, setup("abandoned"))).toEqual([]);
    expect(mapper.event(created, setup("pending"))).toEqual([]);
    expect(mapper.watchesFork(child)).toBe(true);
    expect(mapper.event(update, setup("failed"))).toMatchObject([
      { name: "thread.fork.failed", properties: refs },
    ]);
    expect(mapper.event(update, setup("failed"))).toEqual([]);
    expect(mapper.event(update, setup("ready"))).toMatchObject([
      { name: "thread.fork.completed", properties: refs },
    ]);
    expect(mapper.event(update, setup("ready"))).toEqual([]);
    expect(mapper.watchesFork(child)).toBe(false);
  });
  it("keeps the same conversation across runs, linking a fork to its immediate parent", () => {
    const mapper = createV2AnalyticsEventMapper();
    for (const status of ["failed", "completed", "interrupted"] as const) {
      const runId = RunId.make("private-" + status);
      const input = { ...base, driver: ProviderDriverKind.make("codex") };
      const payload = makeRun(child, runId, now, { status: "running" });
      const sent = mapper.event({ ...input, type: "run.created", payload }, { forkParent: parent });
      const outcome = mapper.event(
        { ...input, type: "run.updated", payload: { ...payload, status } },
        { forkParent: parent },
      );
      expect([...sent, ...outcome]).toHaveLength(2);
      for (const event of [...sent, ...outcome]) {
        const normalized = normalizeInheritedEvent(event.name, event.properties, release);
        expect(normalized?.properties).toMatchObject({ ...refs, runRef: analyticsRunRef(runId) });
        expect(JSON.stringify(normalized)).not.toContain("private");
      }
    }
  });
  it("drops malformed, unpaired and unrelated references instead of passing them through", () => {
    for (const name of ["provider.turn.sent", "provider.turn.failed", "thread.fork.completed"]) {
      for (const input of [
        { ...refs, conversationRef: "private-raw-id" },
        { parentConversationRef: refs.parentConversationRef },
      ]) {
        const result = normalizeInheritedEvent(name, input, release);
        expect(result?.properties).not.toHaveProperty("conversationRef");
        expect(result?.properties).not.toHaveProperty("parentConversationRef");
      }
      expect(
        normalizeInheritedEvent(name, { ...refs, parentConversationRef: "private" }, release)
          ?.properties,
      ).not.toHaveProperty("parentConversationRef");
    }
    expect(normalizeInheritedEvent("project.opened", refs, release)?.properties).not.toHaveProperty(
      "conversationRef",
    );
  });
});
