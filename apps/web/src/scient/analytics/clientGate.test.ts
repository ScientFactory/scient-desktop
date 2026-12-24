import { describe, expect, it, vi } from "vite-plus/test";
import type {
  ScientAnalyticsStatus,
  ScientAnalyticsUiEvent,
} from "@t3tools/contracts/scientAnalytics";
import { createAnalyticsClientGate } from "./clientGate";

const event: ScientAnalyticsUiEvent = {
  name: "surface.opened",
  properties: { surface: "settings" },
};
const tick = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

describe("UI analytics gate", () => {
  it("keeps long work's context through a routine status refresh, not across a consent change", async () => {
    let now = 0;
    let consent: ScientAnalyticsStatus["consent"] = "product";
    let context = "context-a";
    const record = vi.fn(async (_connection: object, _event: ScientAnalyticsUiEvent) => undefined);
    const gate = createAnalyticsClientGate({
      record,
      now: () => now,
      status: async (): Promise<ScientAnalyticsStatus> => ({
        available: true,
        consent,
        collectionContext: context,
      }),
    });
    const connection = {};
    await gate.readStatus(connection);
    const began = gate.productContext(connection)!;
    // A sign-in window open for minutes: the status is due for refresh when it closes.
    now = 60_001;
    expect(gate.productContext(connection)).toBe("context-a");
    gate.recordInContext(connection, began, event);
    await tick();
    expect(record.mock.calls.map((call) => call[1])).toEqual([
      { ...event, collectionContext: "context-a" },
    ]);
    // Consent turned off and on elsewhere meanwhile: a new context, so the old work records nothing.
    consent = "essential";
    now = 120_002;
    gate.productContext(connection);
    await tick();
    expect(gate.productContext(connection)).toBeUndefined();
    consent = "product";
    context = "context-b";
    now = 180_003;
    gate.productContext(connection);
    await tick();
    gate.recordInContext(connection, began, event);
    await tick();
    expect(record).toHaveBeenCalledOnce();
  });

  it("does not replay voice work from before consent, a reset context, or an older server", async () => {
    let next: ScientAnalyticsStatus = { available: true, consent: "off" };
    const record = vi.fn(async (_connection: object, _event: ScientAnalyticsUiEvent) => undefined);
    const gate = createAnalyticsClientGate({ record, status: async () => next });
    const connection = {};
    await gate.readStatus(connection);
    const old = gate.beginVoiceOperation(connection);
    next = {
      available: true,
      consent: "product",
      collectionContext: "first",
      voiceLifecycleVersion: 2,
    };
    await gate.readStatus(connection);
    old({ name: "voice.transcription.completed", properties: {} });
    const admitted = gate.beginVoiceOperation(connection);
    admitted({ name: "voice.transcription.started", properties: {} });
    await tick();
    next = { ...next, collectionContext: "after-delete" };
    await gate.readStatus(connection);
    admitted({ name: "voice.transcription.completed", properties: {} });
    next = { available: true, consent: "product", collectionContext: "older-server" };
    await gate.readStatus(connection);
    const legacy = gate.beginVoiceOperation(connection);
    legacy({ name: "voice.transcription.started", properties: {} });
    legacy({ name: "voice.transcription.completed", properties: {} });
    await tick();
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]?.[1].name).toBe("voice.transcription.started");
  });

  it("observes only the current visible view after discovery, with no historic replay", async () => {
    let resolve!: (status: ScientAnalyticsStatus) => void;
    let next: ScientAnalyticsStatus | null = null;
    const record = vi.fn(async () => undefined);
    const gate = createAnalyticsClientGate({
      status: () =>
        next === null
          ? new Promise<ScientAnalyticsStatus>((done) => {
              resolve = done;
            })
          : Promise.resolve(next),
      record,
    });
    const connection = {};
    let visible = true;
    const view = gate.observeView(connection, () =>
      visible ? { name: "panel.viewed", properties: { category: "browser" } } : null,
    );
    await tick();
    visible = false;
    resolve({ available: true, consent: "product", collectionContext: "first" });
    await tick();
    expect(record).not.toHaveBeenCalled();
    visible = true;
    view.refresh();
    view.refresh();
    await tick();
    expect(record).toHaveBeenCalledOnce();
    next = { available: true, consent: "off" };
    await gate.readStatus(connection);
    next = { available: true, consent: "product", collectionContext: "second" };
    await gate.readStatus(connection);
    await tick();
    expect(record).toHaveBeenCalledTimes(2);
    expect(record.mock.calls[1]).toEqual([
      connection,
      { name: "panel.viewed", properties: { category: "browser" }, collectionContext: "second" },
    ]);
    view.dispose();
  });
  it("does no event work for Off or Essential views and bounds observers", async () => {
    for (const consent of ["off", "essential"] as const) {
      const record = vi.fn(async () => undefined);
      const gate = createAnalyticsClientGate({
        status: async () => ({ available: true, consent, collectionContext: "current" }),
        record,
      });
      const connection = {};
      const views = Array.from({ length: 100 }, () =>
        gate.observeView(connection, () => ({
          name: "settings.viewed",
          properties: { section: "general" },
        })),
      );
      await tick();
      expect(record).not.toHaveBeenCalled();
      for (const view of views) view.dispose();
    }
  });
});

describe("UI operation outcomes", () => {
  it("never reconstructs operations begun before consent discovery or on an old server", async () => {
    const record = vi.fn(async () => undefined);
    let current: ScientAnalyticsStatus = { available: true, consent: "product" };
    const status = vi.fn(async () => current);
    const gate = createAnalyticsClientGate({ status, record });
    const connection = {};
    const unknown = gate.beginOperation(connection, "pdf-export");
    await tick();
    unknown("completed");
    gate.beginOperation(connection, "pdf-export")("failed");
    current = { available: true, consent: "off" };
    await gate.readStatus(connection);
    const off = gate.beginOperation(connection, "pdf-export");
    current = { available: true, consent: "product", collectionContext: "enabled" };
    await gate.readStatus(connection);
    off("completed");
    await tick();
    expect(record).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledTimes(3);
  });

  it("retains only failures at Essential and never labels unconfirmed downloads successful", async () => {
    const record = vi.fn<(connection: object, event: ScientAnalyticsUiEvent) => Promise<void>>(
      async () => undefined,
    );
    const gate = createAnalyticsClientGate({
      status: async () => ({
        available: true,
        consent: "essential",
        collectionContext: "context-1",
      }),
      record,
    });
    const connection = {};
    await gate.readStatus(connection);
    for (const outcome of ["completed", "cancelled", null, "failed"] as const)
      gate.beginOperation(connection, "document-export")(outcome);
    await tick();
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0]?.[1].name).toBe("scient.operation.failed");
  });
});
