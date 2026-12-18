// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- This package owns Scient's local worker boundary.
import * as NodeCrypto from "node:crypto";
import * as NodeWorkerThreads from "node:worker_threads";

import {
  type AnalyticsPriority,
  exportedOccurredAtMs,
  type NormalizationContext,
  normalizeInheritedEvent,
} from "./contract.ts";
import {
  FLUSH_DEADLINE_MS,
  type AnalyticsEventDraft,
  type AnalyticsWorkerCommand,
  type AnalyticsWorkerInput,
  type AnalyticsWorkerResponse,
} from "./workerProtocol.ts";

const DEFAULT_ENDPOINT = "https://events.scientfactory.com/v1/events";
const MEMORY_QUEUE_LIMIT = 1_000;
const WORKER_BATCH_SIZE = 100;
const MAX_IN_FLIGHT_BATCHES = 2;
const WRITE_COALESCE_MS = 100;
const CONTROL_TIMEOUT_MS = 3_500;
const LOCAL_SHUTDOWN_BUDGET_MS = 300;
const RECORDED_EVENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const RECORDED_EVENT_MAX_AGE_MS = 30 * 86_400_000;
const RECORDED_EVENT_MAX_SKEW_MS = 86_400_000;

const PRIORITY_RANK: Readonly<Record<AnalyticsPriority, number>> = {
  critical: 0,
  core: 1,
  summary: 2,
};

export interface AnalyticsRuntimeOptions extends NormalizationContext {
  readonly enabled: boolean;
  readonly outboxPath: string;
  readonly endpoint?: string;
  readonly workerUrl?: URL;
  readonly now?: () => Date;
  readonly randomUUID?: () => string;
  /** How long a control request waits for the worker; tests shorten it. */
  readonly controlTimeoutMs?: number;
}

/** An event another Scient process recorded; it keeps its own id, time and release. */
export interface RecordedAnalyticsEvent extends NormalizationContext {
  readonly id: string;
  readonly name: string;
  readonly occurredAt: string;
  readonly properties: Readonly<Record<string, unknown>>;
}

export interface AnalyticsRuntime {
  readonly enabled: boolean;
  readonly record: (name: string, properties?: Readonly<Record<string, unknown>>) => boolean;
  /**
   * True once the outbox holds these events or none of them may be sent (shape, age);
   * false when that is unconfirmed, so the caller keeps them to offer again.
   */
  readonly ingest: (events: ReadonlyArray<RecordedAnalyticsEvent>) => Promise<boolean>;
  readonly flush: () => Promise<number>;
  readonly pendingCount: () => Promise<number>;
  readonly close: () => Promise<void>;
}

function disabledRuntime(): AnalyticsRuntime {
  return {
    enabled: false,
    record: () => false,
    ingest: async () => true,
    flush: async () => 0,
    pendingCount: async () => 0,
    close: async () => undefined,
  };
}

function waitForCondition(satisfied: () => boolean, deadline: number): Promise<void> {
  return new Promise((resolve) => {
    const poll = () => {
      if (satisfied() || Date.now() >= deadline) {
        resolve();
        return;
      }
      const timer = setTimeout(poll, 5);
      timer.unref();
    };
    poll();
  });
}

export function createAnalyticsRuntime(options: AnalyticsRuntimeOptions): AnalyticsRuntime {
  if (!options.enabled) return disabledRuntime();

  const now = options.now ?? (() => new Date());
  const controlTimeoutMs = options.controlTimeoutMs ?? CONTROL_TIMEOUT_MS;
  const randomUUID = options.randomUUID ?? NodeCrypto.randomUUID;
  const sessionId = `session:${randomUUID()}`;
  const worker = new NodeWorkerThreads.Worker(
    options.workerUrl ?? new URL("./worker-entry.ts", import.meta.url),
    {
      workerData: {
        outboxPath: options.outboxPath,
        endpoint: options.endpoint ?? DEFAULT_ENDPOINT,
      } satisfies AnalyticsWorkerInput,
    },
  );
  worker.unref();

  let ready = false;
  let available = true;
  let closed = false;
  let writeTimer: ReturnType<typeof setTimeout> | null = null;
  let nextBatchId = 1;
  let nextRequestId = 1;
  const queue: AnalyticsEventDraft[] = [];
  const inFlight = new Map<number, ReadonlyArray<AnalyticsEventDraft>>();
  const startupWaiters = new Set<() => void>();
  const ingestions = new Map<number, (persisted: boolean) => void>();
  const requests = new Map<
    number,
    {
      readonly resolve: (value: number | null) => void;
      readonly timer: ReturnType<typeof setTimeout>;
    }
  >();

  const bufferedCount = () =>
    queue.length + [...inFlight.values()].reduce((count, batch) => count + batch.length, 0);

  const wakeStartupWaiters = () => {
    for (const wake of startupWaiters) wake();
  };

  /** Waits, at most `controlTimeoutMs`, until the worker is ready or analytics stops. */
  const waitForStartup = (): Promise<void> => {
    if (ready || !available) return Promise.resolve();
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        startupWaiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, controlTimeoutMs);
      timer.unref();
      startupWaiters.add(wake);
    });
  };

  const settleRequests = () => {
    for (const request of requests.values()) {
      clearTimeout(request.timer);
      request.resolve(null);
    }
    requests.clear();
  };

  const disable = () => {
    if (!available) return;
    available = false;
    ready = false;
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    queue.length = 0;
    inFlight.clear();
    for (const settle of ingestions.values()) settle(false);
    ingestions.clear();
    settleRequests();
    wakeStartupWaiters();
  };

  const post = (command: AnalyticsWorkerCommand): boolean => {
    if (!available) return false;
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node Worker postMessage has no targetOrigin parameter.
      worker.postMessage(command);
      return true;
    } catch {
      disable();
      return false;
    }
  };

  const drain = () => {
    if (!ready || !available || closed) return;
    if (writeTimer !== null) {
      clearTimeout(writeTimer);
      writeTimer = null;
    }
    while (queue.length > 0 && inFlight.size < MAX_IN_FLIGHT_BATCHES) {
      const batch = queue.splice(0, WORKER_BATCH_SIZE);
      const batchId = nextBatchId++;
      inFlight.set(batchId, batch);
      if (!post({ type: "enqueue", batchId, events: batch })) {
        inFlight.delete(batchId);
        return;
      }
    }
  };

  const scheduleDrain = () => {
    if (!ready || writeTimer !== null || closed) return;
    writeTimer = setTimeout(drain, WRITE_COALESCE_MS);
    writeTimer.unref();
  };

  const request = (
    command: (requestId: number) => AnalyticsWorkerCommand,
    timeoutMs = controlTimeoutMs,
  ): Promise<number | null> => {
    if (!available) return Promise.resolve(null);
    const requestId = nextRequestId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        requests.delete(requestId);
        resolve(null);
      }, timeoutMs);
      timer.unref();
      requests.set(requestId, { resolve, timer });
      if (!post(command(requestId))) {
        clearTimeout(timer);
        requests.delete(requestId);
        resolve(null);
      }
    });
  };

  worker.on("message", (response: AnalyticsWorkerResponse) => {
    switch (response.type) {
      case "ready":
        ready = true;
        drain();
        wakeStartupWaiters();
        return;
      case "diagnostics":
        record("app.diagnostics", {
          queuedCount: response.queuedCount,
          droppedCount: response.droppedCount,
          retryCount: response.retryCount,
          oldestEventAgeMs: response.oldestEventAgeMs,
          deliveryClass: response.deliveryClass,
        });
        return;
      case "persisted":
        inFlight.delete(response.batchId);
        ingestions.get(response.batchId)?.(true);
        ingestions.delete(response.batchId);
        drain();
        return;
      case "result": {
        const pending = requests.get(response.requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        requests.delete(response.requestId);
        pending.resolve(response.value);
        return;
      }
      case "fatal":
        disable();
        return;
    }
  });
  worker.on("error", disable);
  worker.on("exit", () => {
    if (!closed) disable();
  });

  const admit = (event: AnalyticsEventDraft): boolean => {
    if (queue.length < MEMORY_QUEUE_LIMIT) {
      queue.push(event);
      return true;
    }
    const incomingRank = PRIORITY_RANK[event.priority];
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const queued = queue[index];
      if (queued && PRIORITY_RANK[queued.priority] > incomingRank) {
        queue.splice(index, 1, event);
        return true;
      }
    }
    return false;
  };

  const record: AnalyticsRuntime["record"] = (name, properties) => {
    if (closed || !available) return false;
    const normalized = normalizeInheritedEvent(name, properties, options);
    if (!normalized) return false;
    const accepted = admit({
      id: randomUUID(),
      name: normalized.name,
      session_id: sessionId,
      occurred_at: new Date(exportedOccurredAtMs(normalized.name, now().valueOf())).toISOString(),
      privacy_level: normalized.privacyLevel,
      // The gateway still reads a consent level; analytics is always on at the full level.
      consent_level: "diagnostic",
      properties: {
        appVersion: options.appVersion,
        buildChannel: options.buildChannel,
        ...normalized.properties,
      },
      priority: normalized.priority,
    });
    if (accepted) scheduleDrain();
    return accepted;
  };

  const recordedDraft = (event: RecordedAnalyticsEvent): AnalyticsEventDraft | null => {
    const occurredAt = Date.parse(event.occurredAt);
    const nowMs = now().valueOf();
    if (
      !RECORDED_EVENT_ID.test(event.id) ||
      !Number.isFinite(occurredAt) ||
      occurredAt > nowMs + RECORDED_EVENT_MAX_SKEW_MS ||
      occurredAt < nowMs - RECORDED_EVENT_MAX_AGE_MS
    ) {
      return null;
    }
    const normalized = normalizeInheritedEvent(event.name, event.properties, {
      appVersion: event.appVersion,
      buildChannel: event.buildChannel,
    });
    if (!normalized) return null;
    return {
      id: event.id,
      name: normalized.name,
      session_id: sessionId,
      occurred_at: new Date(exportedOccurredAtMs(normalized.name, occurredAt)).toISOString(),
      privacy_level: normalized.privacyLevel,
      // Same constant `record` sends: the gateway still reads a consent level.
      consent_level: "diagnostic",
      properties: normalized.properties,
      priority: normalized.priority,
    };
  };

  const ingest: AnalyticsRuntime["ingest"] = async (events) => {
    if (closed || !available) return false;
    const drafts = events.flatMap((event) => recordedDraft(event) ?? []);
    if (drafts.length === 0) return true;
    await waitForStartup();
    if (!ready || !available || closed) return false;
    const batchId = nextBatchId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        ingestions.delete(batchId);
        resolve(false);
      }, controlTimeoutMs);
      timer.unref();
      ingestions.set(batchId, (persisted) => {
        clearTimeout(timer);
        resolve(persisted);
      });
      inFlight.set(batchId, drafts);
      if (!post({ type: "enqueue", batchId, events: drafts })) {
        inFlight.delete(batchId);
        ingestions.delete(batchId);
        clearTimeout(timer);
        resolve(false);
      }
    });
  };

  return {
    get enabled() {
      return available && !closed;
    },
    record,
    ingest,
    flush: async () => {
      if (closed || !available) return 0;
      await waitForStartup();
      if (!ready || !available) return 0;
      drain();
      return (
        (await request(
          (requestId) => ({ type: "flush", requestId }),
          FLUSH_DEADLINE_MS + controlTimeoutMs,
        )) ?? 0
      );
    },
    pendingCount: async () => {
      if (closed || !available) return bufferedCount();
      await waitForStartup();
      if (!ready || !available) return bufferedCount();
      drain();
      return (
        queue.length + ((await request((requestId) => ({ type: "pending-count", requestId }))) ?? 0)
      );
    },
    close: async () => {
      if (closed) return;
      if (writeTimer !== null) {
        clearTimeout(writeTimer);
        writeTimer = null;
      }
      drain();
      const deadline = Date.now() + LOCAL_SHUTDOWN_BUDGET_MS;
      await waitForCondition(() => queue.length === 0 && inFlight.size === 0, deadline);
      closed = true;
      if (available) {
        await request(
          (requestId) => ({ type: "close", requestId }),
          Math.max(1, deadline - Date.now()),
        );
      }
      disable();
      await worker.terminate().catch(() => undefined);
    },
  };
}
