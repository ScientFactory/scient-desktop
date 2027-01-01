import { StrictMode } from "react";
import { act, render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Option from "effect/Option";

const transport = vi.hoisted(() => ({
  status: vi.fn(async () => ({
    available: true,
    consent: "product",
    collectionContext: "context",
  })),
  record: vi.fn(async (_input: unknown) => undefined),
  connection: {},
  requestedEnvironment: null as unknown,
}));
vi.mock("../../lib/runtime", () => ({
  runtime: { runPromise: (operation: Promise<unknown>) => operation },
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => EnvironmentId.make("primary"),
}));
vi.mock("../../state/session", () => ({
  usePreparedConnection: (environment: unknown) => {
    transport.requestedEnvironment = environment;
    // The Option wrapper may change; the underlying connection is the identity.
    return Option.some(transport.connection);
  },
  readPreparedConnection: () => transport.connection,
}));
vi.mock("@t3tools/client-runtime/state/scient-analytics", () => ({
  getEnvironmentScientAnalyticsStatus: () => transport.status(),
  recordEnvironmentScientAnalyticsEvent: (input: unknown) => transport.record(input),
}));
import { useScientAnalyticsView } from "./client";
import { leaveThread, observeResponse, sent, useComposerReadiness } from "./responsiveness";

function View({
  visible,
  environment,
  viewKey,
  oncePerOpening,
}: {
  visible: boolean;
  oncePerOpening?: boolean;
  environment: string;
  viewKey?: string;
}) {
  useScientAnalyticsView(
    visible ? { name: "feature.viewed", properties: { feature: "latex-visual" } } : null,
    EnvironmentId.make(environment),
    viewKey,
    oncePerOpening,
  );
  return null;
}

function setup() {
  transport.connection = {};
  transport.requestedEnvironment = null;
  transport.record.mockClear();
  transport.status.mockReset().mockResolvedValue({
    available: true,
    consent: "product",
    collectionContext: "context",
  });
}

describe("analytics view hook lifecycle", () => {
  it("does not recount rerenders or hidden retained editors and routes to the explicit environment", async () => {
    setup();
    // The hook receives its environment directly and has no route dependency.
    await using screen = await render(null, { router: false });
    const show = (visible: boolean) =>
      screen.rerender(
        <StrictMode>
          <View visible={visible} environment="remote" />
        </StrictMode>,
      );
    await show(false);
    expect(transport.record).not.toHaveBeenCalled();
    await show(true);
    for (let i = 0; i < 100; i++) await show(true);
    expect(transport.record).toHaveBeenCalledOnce();
    expect(transport.requestedEnvironment).toBe("remote");
    expect(transport.record).toHaveBeenCalledWith({
      prepared: transport.connection,
      event: {
        name: "feature.viewed",
        properties: { feature: "latex-visual" },
        collectionContext: "context",
      },
    });
    await show(false);
    await show(true);
    expect(transport.record).toHaveBeenCalledTimes(2);
    transport.connection = {};
    await show(true);
    expect(transport.record).toHaveBeenCalledTimes(3);
    // Another tab of the same kind is a new view; its key is never sent.
    for (let i = 0; i < 2; i++)
      await screen.rerender(<View visible environment="remote" viewKey="tab:PRIVATE" />);
    expect(transport.record).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(transport.record.mock.calls)).not.toContain("PRIVATE");
  });

  it("only observes the current view after consent discovery and document visibility changes", async () => {
    setup();
    const status = Promise.withResolvers<{
      available: boolean;
      consent: string;
      collectionContext: string;
    }>();
    transport.status.mockReturnValueOnce(status.promise);
    // The hook receives its environment directly and has no route dependency.
    await using screen = await render(null, { router: false });
    let hidden = true;
    using _visibility = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => (hidden ? "hidden" : "visible"));
    await screen.rerender(<View visible environment="remote" />);
    await act(async () =>
      status.resolve({ available: true, consent: "product", collectionContext: "late" }),
    );
    expect(transport.record).not.toHaveBeenCalled();
    hidden = false;
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(transport.record).toHaveBeenCalledOnce();
  });
});

describe("visible response timing", () => {
  const env = EnvironmentId.make("remote");
  async function startRequest() {
    setup();
    // A real view primes the product gate on this connection.
    await using _view = await render(<View visible environment="remote" />, { router: false });
    expect(transport.record).toHaveBeenCalledOnce();
    transport.record.mockClear();
    return sent(env, "thread", "msg")!;
  }

  async function showResponse(expected = false) {
    await using _view = await render(
      <div data-message-role="assistant" data-message-id="reply">
        Reply
      </div>,
      { router: false },
    );
    using observe = vi.spyOn(IntersectionObserver.prototype, "observe");
    using disconnect = vi.spyOn(IntersectionObserver.prototype, "disconnect");
    observeResponse(
      env,
      [{ id: "run", userMessageId: "msg" }],
      [{ id: "reply", role: "assistant", runId: "run" }],
    );
    if (expected) {
      expect(observe).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(disconnect).toHaveBeenCalled());
    } else {
      expect(observe).not.toHaveBeenCalled();
    }
  }

  const steps = () =>
    transport.record.mock.calls.map(
      ([input]) => (input as { event: { properties: { step: string } } }).event.properties.step,
    );

  it("waits for admission even when the reply paints before the command returns", async () => {
    const ack = await startRequest();
    await showResponse(true);
    expect(steps()).toEqual([]);
    ack("accepted");
    await showResponse();
    expect(steps()).toEqual(["request_ack", "first_visible"]);
  });

  it.each(["queued", "away", "hidden"])(
    "keeps the ack but excludes the %s response",
    async (scenario) => {
      const ack = await startRequest();
      if (scenario === "away") leaveThread("thread");
      if (scenario === "hidden") {
        using _state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      }
      ack(scenario === "queued" ? "queued" : "accepted");
      await showResponse();
      expect(steps()).toEqual(["request_ack"]);
    },
  );

  it("keeps the first ready paint time while collection status is pending", async () => {
    setup();
    const status = Promise.withResolvers<Awaited<ReturnType<typeof transport.status>>>();
    transport.status.mockReturnValueOnce(status.promise);
    using time = vi.spyOn(performance, "now").mockReturnValue(87);
    function Composer() {
      useComposerReadiness(env, "thread", true);
      return null;
    }
    await using _view = await render(<Composer />, { router: false });
    await vi.waitFor(() => expect(transport.status).toHaveBeenCalledOnce());
    time.mockReturnValue(4000);
    await act(async () =>
      status.resolve({ available: true, consent: "product", collectionContext: "late" }),
    );
    expect(transport.record).toHaveBeenCalledWith(
      expect.objectContaining({
        event: expect.objectContaining({
          properties: expect.objectContaining({ step: "composer_ready", elapsedMs: 87 }),
        }),
      }),
    );
  });
});
