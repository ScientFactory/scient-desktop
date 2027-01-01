// oxlint-disable effecttsgo/node-builtin-import -- Worker delivery tests on a fake clock.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeWorkerThreads from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { AnalyticsBatch } from "./contract.ts";
import { normalizeInheritedEvent } from "./contract.ts";
import type {
  AnalyticsEventDraft,
  AnalyticsWorkerCommand,
  AnalyticsWorkerResponse,
} from "./workerProtocol.ts";
import { startAnalyticsWorker } from "./workerRuntime.ts";

type FetchStep = (init: RequestInit) => Promise<Response>;

const EPOCH = "2026-11-15T00:00:00.000Z";
const fixtures: string[] = [];
const ports: NodeWorkerThreads.MessagePort[] = [];
const closeWorkers: Array<() => Promise<number>> = [];

const accepted = (init: RequestInit) =>
  new Response(
    JSON.stringify({
      accepted: (JSON.parse(String(init.body)) as AnalyticsBatch).events.length,
    }),
    { status: 202 },
  );
const ok: FetchStep = async (init) => accepted(init);
const networkError: FetchStep = async () => {
  throw new TypeError("fetch failed");
};
const untilAborted: FetchStep = (init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });

function draft(name = "project.opened"): AnalyticsEventDraft {
  const normalized = normalizeInheritedEvent(
    name,
    {},
    { appVersion: "0.6.30", buildChannel: "stable" },
  );
  if (!normalized) throw new Error("Test requires a registered event");
  return {
    id: NodeCrypto.randomUUID(),
    name,
    session_id: `session:${NodeCrypto.randomUUID()}`,
    occurred_at: EPOCH,
    privacy_level: normalized.privacyLevel,
    consent_level: "diagnostic",
    properties: normalized.properties,
    priority: normalized.priority,
  };
}

async function startWorker(
  steps: ReadonlyArray<FetchStep>,
  fallback: FetchStep = ok,
  reuse?: string,
) {
  const root =
    reuse ?? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-analytics-worker-"));
  if (!reuse) fixtures.push(root);
  const bodies: AnalyticsBatch[] = [];
  const fetchMock = vi.fn((_url: URL | string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as AnalyticsBatch);
    return (steps[fetchMock.mock.calls.length - 1] ?? fallback)(init);
  });
  vi.stubGlobal("fetch", fetchMock);

  const channel = new NodeWorkerThreads.MessageChannel();
  ports.push(channel.port1, channel.port2);
  const responses: AnalyticsWorkerResponse[] = [];
  const waiters = new Set<() => void>();
  channel.port2.on("message", (response: AnalyticsWorkerResponse) => {
    responses.push(response);
    for (const waiter of waiters) waiter();
  });
  startAnalyticsWorker({
    port: channel.port1,
    outboxPath: NodePath.join(root, "outbox.sqlite"),
    endpoint: "http://127.0.0.1:1/v1/events",
  });

  const waitFor = <T extends AnalyticsWorkerResponse>(
    match: (response: AnalyticsWorkerResponse) => response is T,
  ): Promise<T> =>
    new Promise((resolve) => {
      const check = () => {
        const found = responses.find(match);
        if (!found) return;
        waiters.delete(check);
        resolve(found);
      };
      waiters.add(check);
      check();
    });
  const send = (command: AnalyticsWorkerCommand) => channel.port2.postMessage(command);
  let nextId = 1;
  const enqueue = async (events: ReadonlyArray<AnalyticsEventDraft>) => {
    const batchId = nextId++;
    send({ type: "enqueue", batchId, events });
    await waitFor(
      (response): response is Extract<AnalyticsWorkerResponse, { type: "persisted" }> =>
        response.type === "persisted" && response.batchId === batchId,
    );
  };
  const result = (requestId: number) =>
    waitFor(
      (response): response is Extract<AnalyticsWorkerResponse, { type: "result" }> =>
        response.type === "result" && response.requestId === requestId,
    ).then((response) => response.value);
  const command = (make: (requestId: number) => AnalyticsWorkerCommand) => {
    const requestId = nextId++;
    send(make(requestId));
    return result(requestId);
  };
  const flush = () => command((requestId) => ({ type: "flush", requestId }));
  const pendingCount = () => command((requestId) => ({ type: "pending-count", requestId }));
  let closing: Promise<number> | undefined;
  const close = () => (closing ??= command((requestId) => ({ type: "close", requestId })));

  await waitFor((response): response is { type: "ready" } => response.type === "ready");
  closeWorkers.push(close);
  return { root, fetchMock, bodies, enqueue, flush, pendingCount, close };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(Date.parse(EPOCH));
  // Jitter at its midpoint makes each backoff exactly its base value.
  vi.spyOn(Math, "random").mockReturnValue(0.5);
});

afterEach(async () => {
  // The worker releases SQLite on close. Windows cannot delete the outbox while it is open.
  await Promise.all(closeWorkers.splice(0).map((close) => close()));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const port of ports.splice(0)) port.close();
  for (const root of fixtures.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

describe("analytics worker delivery", () => {
  it("scopes both ends of a fork to one installation before persisting and uploading", async () => {
    const a = "a".repeat(32);
    const b = "b".repeat(32);
    const send = async (reuse?: string) => {
      const worker = await startWorker([], ok, reuse);
      const admission = draft("provider.turn.sent");
      const fork = draft("thread.fork.completed");
      await worker.enqueue([
        { ...admission, properties: { ...admission.properties, conversationRef: a } },
        {
          ...fork,
          properties: { ...fork.properties, conversationRef: b, parentConversationRef: a },
        },
      ]);
      await worker.flush();
      await worker.close();
      const events = worker.bodies.flatMap((body) => body.events);
      const parent = events.find((event) => event.name === admission.name)?.properties
        .conversationRef;
      const child = events.find((event) => event.name === fork.name)?.properties;
      expect(parent).toMatch(/^[a-f0-9]{32}$/u);
      expect(child?.parentConversationRef).toEqual(parent);
      expect(child?.conversationRef).not.toEqual(parent);
      expect(JSON.stringify(events)).not.toContain(a);
      expect(JSON.stringify(events)).not.toContain(b);
      return { root: worker.root, parent, child: child?.conversationRef };
    };
    const first = await send();
    expect(await send(first.root)).toEqual(first);
    const other = await send();
    expect(other.parent).not.toEqual(first.parent);
    expect(other.child).not.toEqual(first.child);
  });

  it("keeps an unexpired event through 25 transport failures and delivers it", async () => {
    const steps = Array.from({ length: 25 }, (_, index) =>
      index % 2 === 0 ? untilAborted : networkError,
    );
    const worker = await startWorker(steps);
    const only = draft();
    await worker.enqueue([only]);
    for (let attempt = 0; attempt < 26; attempt += 1) {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    }
    expect(worker.fetchMock).toHaveBeenCalledTimes(26);
    expect(worker.bodies[25]?.events.map((event) => event.id)).toEqual([only.id]);
    expect(await worker.pendingCount()).toBe(0);
  });

  it("honours Retry-After on 429 beyond the endpoint's own backoff", async () => {
    const worker = await startWorker([
      async () => new Response("{}", { status: 429, headers: { "Retry-After": "120" } }),
    ]);
    await worker.enqueue([draft()]);
    expect(await worker.flush()).toBe(0);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(worker.fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(worker.fetchMock).toHaveBeenCalledTimes(2);
    expect(await worker.pendingCount()).toBe(0);
  });

  it("drains a backlog in one flush and stops between batches when closed", async () => {
    const drained = await startWorker([]);
    await drained.enqueue(Array.from({ length: 150 }, () => draft()));
    expect(await drained.flush()).toBe(150);
    expect(drained.fetchMock).toHaveBeenCalledTimes(3);

    const secondSend = Promise.withResolvers<void>();
    const interrupted = await startWorker([
      ok,
      (init) => {
        secondSend.resolve();
        return untilAborted(init);
      },
    ]);
    await interrupted.enqueue(Array.from({ length: 150 }, () => draft()));
    const flushed = interrupted.flush();
    await secondSend.promise;
    await interrupted.close();
    expect(await flushed).toBe(50);
    expect(interrupted.fetchMock).toHaveBeenCalledTimes(2);
  });
});
