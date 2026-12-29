import { PreviewTabId } from "@t3tools/contracts/preview";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  PreviewAutomationHost,
  PreviewAutomationRequest,
  PreviewAutomationStreamEvent,
} from "@t3tools/contracts/previewAutomation";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as PreviewAutomationBroker from "./PreviewAutomationBroker.ts";

const makeBroker = PreviewAutomationBroker.make.pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const scope = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
  providerSessionId: "provider-session-1",
  providerInstanceId: ProviderInstanceId.make("codex"),
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
};

const makeHost = (overrides: Partial<PreviewAutomationHost> = {}): PreviewAutomationHost => ({
  clientId: "client-1",
  environmentId: scope.environmentId,
  ...overrides,
});

type RoutedRequest = PreviewAutomationRequest & {
  readonly connectionId: PreviewAutomationStreamEvent["connectionId"];
};

const requestsFrom = (
  events: Stream.Stream<PreviewAutomationStreamEvent>,
): Stream.Stream<RoutedRequest> =>
  events.pipe(
    Stream.filterMap((event) =>
      event.type === "connected"
        ? Result.failVoid
        : Result.succeed({ ...event.request, connectionId: event.connectionId }),
    ),
  );

// regression: 1c487a80d16 status may finish recovering the server browser.
it.effect("allows status to finish starting the server browser", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const delivered = yield* Deferred.make<void>();
    const ready = yield* Deferred.make<void>();
    const requests = requestsFrom(yield* broker.connect(makeHost(), { preferred: true }));
    yield* Stream.runForEach(requests, (request) =>
      Effect.gen(function* () {
        yield* Deferred.succeed(delivered, undefined);
        yield* Deferred.await(ready);
        yield* broker.respond({
          clientId: "client-1",
          connectionId: request.connectionId,
          requestId: request.requestId,
          ok: true,
          result: { available: true },
        });
      }),
    ).pipe(Effect.forkScoped);
    const pending = yield* broker
      .invoke({ scope, operation: "status", input: {} })
      .pipe(Effect.forkScoped);
    yield* Deferred.await(delivered);
    yield* TestClock.adjust("20 seconds");
    yield* Deferred.succeed(ready, undefined);
    expect(yield* Fiber.join(pending)).toEqual({ available: true });
  }),
);

// Document builds go only to a host whose renderer can run them.
it.effect("routes internal document builds only to a host that advertises the renderer", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const legacyEvents = yield* broker.connect(makeHost({ clientId: "client-legacy" }));
    yield* Stream.runDrain(legacyEvents).pipe(Effect.forkScoped);
    const capableRequests = requestsFrom(
      yield* broker.connect(
        makeHost({
          clientId: "client-document-renderer",
          supportedOperations: ["documentPdfRender", "documentPdfPresent", "documentLatexPresent"],
        }),
      ),
    );
    yield* Stream.runForEach(capableRequests, (request) =>
      broker.respond({
        clientId: "client-document-renderer",
        connectionId: request.connectionId,
        requestId: request.requestId,
        ok: true,
        result: "controlled-renderer",
      }),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;

    expect(
      yield* broker.invoke<string>({
        scope,
        operation: "documentPdfRender",
        input: { assetRelativeUrl: "/api/assets/token/report.html" },
      }),
    ).toBe("controlled-renderer");
    expect(
      yield* broker.invoke<string>({
        scope,
        operation: "documentLatexPresent",
        input: { sourcePath: "sections/intro.tex", rootSourcePath: "main.tex" },
      }),
    ).toBe("controlled-renderer");
  }),
);

it.effect("keeps the original assignment until Accounts commits a verified status", () =>
  Effect.gen(function* () {
    const broker = yield* makeBroker;
    const before = PreviewTabId.make("before");
    const candidate = PreviewTabId.make("candidate");
    const requests = requestsFrom(yield* broker.connect(makeHost(), { preferred: true }));
    yield* Stream.runForEach(requests, (request) =>
      broker.respond({
        clientId: "client-1",
        connectionId: request.connectionId,
        requestId: request.requestId,
        ok: true,
        result: { available: true, tabId: request.tabId ?? before },
      }),
    ).pipe(Effect.forkScoped);
    yield* Effect.yieldNow;
    const status = { scope, operation: "status" as const, input: {} };
    yield* broker.invoke({ ...status, tabId: before });
    let commit: Effect.Effect<void> = Effect.void;
    yield* broker.invoke({
      ...status,
      tabId: candidate,
      deferTabSelection: (select) => {
        commit = select;
      },
    });
    const read = broker.invoke<{ tabId: string }>({ ...status, updateCurrentTab: false });
    expect((yield* read).tabId).toBe(before);
    yield* commit;
    expect((yield* read).tabId).toBe(candidate);
  }).pipe(Effect.scoped),
);
