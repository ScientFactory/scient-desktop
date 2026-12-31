import { render as _fixtureRender, type Screen, act } from "../../test/render";
import { RegistryContext } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
  type NetworkStatus,
  type PreparedConnection,
} from "@t3tools/client-runtime/connection";
import { Persistence } from "@t3tools/client-runtime/platform";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import { ShellSnapshotLoader } from "@t3tools/client-runtime/state/shell";
import {
  BoundedThreadSnapshotLoader,
  type ThreadSnapshotLoader,
} from "@t3tools/client-runtime/state/threads";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2ShellSnapshot,
  OrchestrationV2ShellStreamItem,
  OrchestrationV2ThreadBoundedSnapshot,
  OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import { useId, type PropsWithChildren } from "react";

import { makeMethods } from "@effect/vitest";
import { describe, expect, it as browserIt, vi } from "vite-plus/test";
import { clearComposerDraftsEnvironment, useComposerDraftStore } from "../composerDraftStore";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import {
  resolveThreadDetailRef,
  useThreadProjection,
  useThreadShell,
  useThreadStatus,
} from "../state/entities";
import { environmentThreadDetails } from "../state/threads";
import { makeThreadProjectionFixture } from "../test-fixtures";
import { makeThreadShellFixture } from "../scient/testing/threadShellFixture";
import { ThreadRouteView } from "./ThreadRouteView";

const it = makeMethods(browserIt);

type ConnectionLayer = Layer.Layer<
  | EnvironmentRegistry.EnvironmentRegistry
  | Persistence.EnvironmentCacheStore
  | ThreadSnapshotLoader
  | ShellSnapshotLoader.ShellSnapshotLoader
  | HttpClient.HttpClient
>;
const controls = vi.hoisted(
  (): {
    layer?: ConnectionLayer;
    navigate: ReturnType<typeof vi.fn<(options: unknown) => void>>;
  } => ({
    navigate: vi.fn<(options: unknown) => void>(),
  }),
);

// The route and its real web/shared atoms stay mounted; only the heavy chat
// presentation and the external connection transport are replaced. As in the app's runtime,
// the shared client state (thread details, shells, servers) runs over that transport.
vi.mock("../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const Layer = await import("effect/Layer");
  const ClientState = await import("@t3tools/client-runtime/state/client-state");
  const SecureRandom = await import("effect/crypto/SecureRandom");
  return {
    connectionAtomRuntime: Atom.runtime(
      Layer.suspend(() => {
        if (!controls.layer) throw new Error("Route transport was not initialized");
        return ClientState.layer({}).pipe(
          Layer.provideMerge(controls.layer),
          Layer.provideMerge(SecureRandom.layerWebCrypto),
        );
      }),
    ),
  };
});
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => controls.navigate,
  // No navigation is under way while the route is mounted alone.
  useRouterState: ({ select }: { select: (state: { isLoading: boolean }) => unknown }) =>
    select({ isLoading: false }),
  // A promoted draft redirects by rendering <Navigate>; record it like a navigate call.
  Navigate: (props: Record<string, unknown>) => {
    controls.navigate(props);
    return null;
  },
}));
vi.mock("./ui/sidebar", () => ({
  SidebarInset: ({ children }: PropsWithChildren) => <div>{children}</div>,
}));
vi.mock("./ChatView", () => ({
  default: function DetailConsumer({
    environmentId,
    threadId,
  }: {
    environmentId: EnvironmentId;
    threadId: ThreadId;
  }) {
    const instanceId = useId();
    const ref = { environmentId, threadId };
    const shell = useThreadShell(ref);
    const reserved = useComposerDraftStore((state) => state.getDraftSessionByRef(ref));
    const detailRef = resolveThreadDetailRef(ref, {
      shellExists: shell !== null,
      waitForShell: reserved !== null,
    });
    const detail = useThreadProjection(detailRef);
    const status = useThreadStatus(detailRef);
    return (
      <div data-chat-thread={threadId} data-detail-status={status} data-instance={instanceId}>
        {detail?.projection.thread.title ?? "Waiting for detail"}
      </div>
    );
  },
}));

const environmentId = EnvironmentId.make("route-environment");
const projection = makeThreadProjectionFixture();
const ref = { environmentId, threadId: projection.thread.id };
const target = { kind: "server" as const, threadRef: ref };
const encodeShell = Schema.encodeSync(OrchestrationV2ShellSnapshot);
const encodeBounded = Schema.encodeSync(OrchestrationV2ThreadBoundedSnapshot);
const encodeStreamItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ThreadStreamItem));
const encodeShellItem = Schema.encodeEffect(Schema.toCodecJson(OrchestrationV2ShellStreamItem));
const connectionTarget = new PrimaryConnectionTarget({
  environmentId,
  label: "Controlled route transport",
  httpBaseUrl: "https://route.example.test",
  wsBaseUrl: "wss://route.example.test/ws",
});
const serverConfig: ServerConfig = {
  environment: {
    environmentId,
    label: connectionTarget.label,
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.0.0-test",
    capabilities: { repositoryIdentity: true, connectionProbe: true },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie", "bearer-access-token"],
    sessionCookieName: "t3_session",
  },
  cwd: "/synthetic/route",
  keybindingsConfigPath: "/synthetic/route/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/synthetic/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
  shellResumeCompletionMarker: true,
  threadResumeCompletionMarker: true,
};

function makeTransport(input?: { active?: boolean }) {
  const httpStarted = Deferred.makeUnsafe<void>();
  const httpReply = Deferred.makeUnsafe<Response>();
  const socketStarted = Deferred.makeUnsafe<void>();
  const urls: string[] = [];
  let publishThread: ((item: OrchestrationV2ThreadStreamItem) => Effect.Effect<void>) | undefined;
  let publishShell: ((item: OrchestrationV2ShellStreamItem) => Effect.Effect<void>) | undefined;
  const archived = {
    ...projection,
    thread: { ...projection.thread, archivedAt: DateTime.makeUnsafe("2026-01-02T00:00:00Z") },
  };
  const other = {
    ...projection,
    thread: { ...projection.thread, id: ThreadId.make("other-thread") },
  };
  const shell: OrchestrationV2ShellSnapshot = {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [
      {
        id: projection.thread.projectId,
        title: "Synthetic project",
        workspaceRoot: "/synthetic/route",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    threads: [
      makeThreadShellFixture(other.thread),
      ...(input?.active ? [makeThreadShellFixture(projection.thread)] : []),
    ],
    archivedThreads: [],
  };
  const encodedShell = encodeShell(shell);
  const httpClient = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      urls.push(url.pathname);
      if (url.pathname === "/api/orchestration/shell") {
        return HttpClientResponse.fromWeb(request, Response.json(encodedShell));
      }
      expect(url.pathname).toBe(`/api/orchestration/threads/${ref.threadId}/bounded`);
      yield* Deferred.succeed(httpStarted, undefined);
      return HttpClientResponse.fromWeb(request, yield* Deferred.await(httpReply));
    }),
  );
  const registryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const protocol = yield* RpcClient.Protocol.make((write) =>
        Effect.succeed({
          supportsAck: false,
          supportsTransferables: false,
          codecFor: RpcSerialization.json.codecFor,
          send: (clientId, request) =>
            Effect.gen(function* () {
              if (request._tag !== "Request") return;
              if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread) {
                publishThread = (item) =>
                  Effect.gen(function* () {
                    const encoded = yield* encodeStreamItem(item);
                    yield* write(clientId, {
                      _tag: "Chunk",
                      requestId: request.id,
                      values: [encoded],
                    });
                  }).pipe(Effect.orDie);
                yield* Deferred.succeed(socketStarted, undefined);
                yield* publishThread({ kind: "synchronized" });
                return;
              }
              if (request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeShell) {
                publishShell = (item) =>
                  Effect.gen(function* () {
                    const encoded = yield* encodeShellItem(item);
                    yield* write(clientId, {
                      _tag: "Chunk",
                      requestId: request.id,
                      values: [encoded],
                    });
                  }).pipe(Effect.orDie);
                yield* publishShell({ kind: "synchronized" });
                return;
              }
              return yield* Effect.die(new Error(`Unexpected route RPC: ${request.tag}`));
            }),
        }),
      );
      const client = yield* RpcClient.make(WsRpcGroup).pipe(
        Effect.provideService(RpcClient.Protocol, protocol),
      );
      const session: RpcSession = {
        client,
        initialConfig: Effect.succeed(serverConfig),
        subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
        ready: Effect.void,
        probe: Effect.void,
        socketOpened: Effect.void,
        inboundFrames: Effect.succeed(0),
        awaitingReply: Effect.succeed(false),
        closed: Effect.never,
      };
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: connectionTarget,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make<Option.Option<RpcSession>>(Option.some(session)),
        prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
          Option.some({
            environmentId,
            label: connectionTarget.label,
            target: connectionTarget,
            httpBaseUrl: connectionTarget.httpBaseUrl,
            socketUrl: connectionTarget.wsBaseUrl,
            httpAuthorization: null,
          }),
        ),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const entry: ConnectionCatalogEntry = {
        target: connectionTarget,
        profile: Option.none(),
        enabled: true,
      };
      return EnvironmentRegistry.EnvironmentRegistry.of({
        entries: yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
          new Map([[environmentId, entry]]),
        ),
        networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
        start: Effect.void,
        register: () => Effect.die("Unexpected registration"),
        assertKnownAddress: () => Effect.die("Unexpected address check"),
        reconcilePlatform: () => Effect.die("Unexpected reconciliation"),
        remove: () => Effect.die("Unexpected removal"),
        removeRoute: () => Effect.die("Unexpected route removal"),
        reorderRoutes: () => Effect.die("Unexpected route reorder"),
        removeRelayEnvironments: () => Effect.die("Unexpected removal"),
        dropUnlisted: () => Effect.die("Unexpected removal"),
        unlisted: Effect.succeed([]),
        retryNow: () => Effect.void,
        setEnabled: () => Effect.die("Unexpected toggle"),
        setPinned: () => Effect.die("Unexpected environment pin"),
        followServerLabel: () => Effect.succeedNone,
        relayGeneration: Effect.succeed(0),
        setCompatibility: () => Effect.die("Unexpected compatibility update"),
        state: () => SubscriptionRef.get(supervisor.state),
        stateChanges: () => SubscriptionRef.changes(supervisor.state),
        run: (_id, effect) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        runStream: (_id, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_id, stream) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      });
    }),
  );
  const cacheLayer = Layer.succeed(
    Persistence.EnvironmentCacheStore,
    Persistence.EnvironmentCacheStore.of({
      loadShell: () => Effect.succeedNone,
      saveShell: () => Effect.void,
      loadThread: () => Effect.succeedNone,
      saveThread: () => Effect.void,
      saveThreadIfNewer: () => Effect.succeed(false),
      removeThread: () => Effect.void,
      loadServerConfig: () => Effect.succeedNone,
      saveServerConfig: () => Effect.void,
      loadVcsRefs: () => Effect.succeedNone,
      saveVcsRefs: () => Effect.void,
      removeVcsRefs: () => Effect.void,
      clearVcsRefs: () => Effect.void,
      clear: () => Effect.void,
    }),
  );
  return {
    layer: Layer.mergeAll(
      registryLayer,
      cacheLayer,
      BoundedThreadSnapshotLoader.layer,
      ShellSnapshotLoader.layer,
    ).pipe(Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, httpClient))),
    httpStarted,
    httpReply,
    socketStarted,
    urls,
    reply: (response: Response) => Deferred.succeed(httpReply, response),
    present: () =>
      Response.json(
        encodeBounded({
          snapshotSequence: 7,
          projection: archived,
          historyCursor: null,
          hasMoreHistory: false,
          latestLocalTurnOrdinal: null,
        }),
      ),
    publish: (item: OrchestrationV2ThreadStreamItem) => {
      if (!publishThread) throw new Error("Thread subscription has not started");
      return publishThread(item);
    },
    publishShell: (item: OrchestrationV2ShellStreamItem) => {
      if (!publishShell) throw new Error("Shell subscription has not started");
      return publishShell(item);
    },
    archived,
  };
}

function inAct<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    let settle: () => void = () => undefined;
    const completion = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const action = yield* Effect.forkScoped(
      effect.pipe(Effect.ensuring(Effect.sync(() => settle()))),
    );
    yield* Effect.promise(async () => await act(() => completion));
    return yield* Fiber.join(action);
  });
}
function waitForStatus(_fixture: _Fixture, status: string) {
  return AtomRegistry.toStream(_fixture.registry, environmentThreadDetails.statusAtom(ref)).pipe(
    Stream.filter((value) => value === status),
    Stream.runHead,
    Effect.timeout("3 seconds"),
  );
}
function waitForStarted(signal: Deferred.Deferred<void>) {
  return Deferred.await(signal).pipe(Effect.timeout("1 second"));
}
function renderRoute(_fixture: _Fixture) {
  return inAct(
    Effect.promise(
      async () =>
        await _fixture.root0.rerender(
          <RegistryContext.Provider value={_fixture.registry}>
            <ThreadRouteView target={target} />
          </RegistryContext.Provider>,
        ),
    ),
  );
}
async function _setupFixture0(_fixture: _Fixture) {
  controls.navigate.mockClear();
  clearComposerDraftsEnvironment(environmentId);
  useSidebarPendingFileDropStore.setState({ pending: [] });
  _fixture.transport = makeTransport();
  controls.layer = _fixture.transport.layer;
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.host, router: false }),
  );
}
async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  _fixture.registry.dispose();
  clearComposerDraftsEnvironment(environmentId);
  useSidebarPendingFileDropStore.setState({ pending: [] });
  vi.unstubAllGlobals();
}

describe("ThreadRouteView canonical detail admission", () => {
  it.live("cleans only the missing target after authoritative HTTP absence", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const _fixture = yield* Effect.acquireRelease(Effect.sync(_createFixture), (fixture) =>
          Effect.promise(async () => {
            await using _owner = fixture;
          }),
        );
        _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
        yield* Effect.promise(() => _setupFixture0(_fixture));
        const store = useSidebarPendingFileDropStore.getState();
        store.queuePendingFileDrop({ target: ref, files: [new File(["target"], "target.txt")] });
        const otherDrop = store.queuePendingFileDrop({
          target: { environmentId, threadId: ThreadId.make("other-thread") },
          files: [new File(["other"], "other.txt")],
        });
        yield* renderRoute(_fixture);
        yield* waitForStarted(_fixture.transport.httpStarted);
        yield* inAct(
          Effect.gen(function* () {
            yield* _fixture.transport.reply(
              Response.json(
                {
                  _tag: "EnvironmentResourceNotFoundError",
                  code: "not_found",
                  reason: "thread_not_found",
                  traceId: "synthetic-missing",
                },
                { status: 404 },
              ),
            );
            yield* waitForStatus(_fixture, "deleted");
          }),
        );
        expect(_fixture.host.querySelector("[data-chat-thread]")).toBeNull();
        expect(controls.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/", replace: true });
        expect(useSidebarPendingFileDropStore.getState().pending.map((entry) => entry.id)).toEqual([
          otherDrop,
        ]);
      }),
    ),
  );
  it.live("keeps the route and files through a transient HTTP failure and real RPC fallback", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const _fixture = yield* Effect.acquireRelease(Effect.sync(_createFixture), (fixture) =>
          Effect.promise(async () => {
            await using _owner = fixture;
          }),
        );
        _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
        yield* Effect.promise(() => _setupFixture0(_fixture));
        const drop = useSidebarPendingFileDropStore
          .getState()
          .queuePendingFileDrop({ target: ref, files: [new File(["retained"], "draft.txt")] });
        yield* renderRoute(_fixture);
        yield* waitForStarted(_fixture.transport.httpStarted);
        yield* inAct(
          Effect.gen(function* () {
            yield* _fixture.transport.reply(new Response("unavailable", { status: 503 }));
            yield* waitForStarted(_fixture.transport.socketStarted);
          }),
        );
        expect(_fixture.host.querySelector("[data-chat-thread]")).not.toBeNull();
        expect(controls.navigate).not.toHaveBeenCalled();
        expect(useSidebarPendingFileDropStore.getState().pending.map((entry) => entry.id)).toEqual([
          drop,
        ]);
        yield* inAct(
          Effect.gen(function* () {
            yield* _fixture.transport.publish({
              kind: "snapshot",
              snapshotSequence: 7,
              projection: _fixture.transport.archived,
            });
            yield* waitForStatus(_fixture, "live");
          }),
        );
        expect(_fixture.host.textContent).toBe("Thread");
      }),
    ),
  );
  it.live("keeps a listed thread open when its detail answered 404 before the thread existed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const _fixture = yield* Effect.acquireRelease(Effect.sync(_createFixture), (fixture) =>
          Effect.promise(async () => {
            await using _owner = fixture;
          }),
        );
        _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
        yield* Effect.promise(() => _setupFixture0(_fixture));
        _fixture.transport = makeTransport({ active: true });
        controls.layer = _fixture.transport.layer;
        yield* renderRoute(_fixture);
        yield* waitForStarted(_fixture.transport.httpStarted);
        // A just-created thread can still answer 404 to a load that raced its creation. The
        // detail status reads "deleted" until the next retry; the shell listing the thread wins.
        yield* inAct(
          Effect.gen(function* () {
            yield* _fixture.transport.reply(
              Response.json(
                {
                  _tag: "EnvironmentResourceNotFoundError",
                  code: "not_found",
                  reason: "thread_not_found",
                  traceId: "synthetic-not-created-yet",
                },
                { status: 404 },
              ),
            );
            yield* waitForStatus(_fixture, "deleted");
          }),
        );
        expect(_fixture.host.querySelector(`[data-chat-thread="${ref.threadId}"]`)).not.toBeNull();
        expect(controls.navigate).not.toHaveBeenCalled();
      }),
    ),
  );
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
    host: document.createElement("div"),
    registry: AtomRegistry.make(),
    transport: makeTransport(),
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
