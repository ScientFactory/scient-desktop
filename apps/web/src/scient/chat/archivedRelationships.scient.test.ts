import { expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import type { ArchivedThreadSnapshotsState } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ORCHESTRATION_V2_WS_METHODS,
  OrchestrationV2GetShellSnapshotError,
  type OrchestrationV2GetArchivedShellSnapshotInput,
} from "@t3tools/contracts/orchestrationV2";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { makeThreadFixture } from "../../test-fixtures";
import type { RelationshipLinks } from "./archivedRelationshipQuery";
import { createArchivedRelationshipsAtomFamily } from "./archivedRelationships";

const environmentId = EnvironmentId.make("host");
const ref = { environmentId, threadId: ThreadId.make("current") };
const NO_LINKS: RelationshipLinks = { subagents: [], contextTransfers: [] };
const linkedTo = (...ids: string[]): RelationshipLinks => ({
  subagents: ids.map((id) => ({ childThreadId: ThreadId.make(id) })),
  contextTransfers: [],
});

/** The real session and query atoms over a host whose replies the test releases one by one. */
const makeHost = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Host",
      httpBaseUrl: "https://host.example.test",
      wsBaseUrl: "wss://host.example.test",
    }),
    state,
    session,
    prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
    checkHttpOrigin: Effect.void,
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const runtime = Atom.runtime(
    Layer.succeed(
      EnvironmentRegistry.EnvironmentRegistry,
      EnvironmentRegistry.EnvironmentRegistry.of({
        run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) =>
          Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        followStream: (_id: EnvironmentId, stream: Stream.Stream<unknown>) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
    ),
  );

  const shell = makeThreadFixture().source;
  const reads = yield* Queue.unbounded<{
    readonly input: OrchestrationV2GetArchivedShellSnapshotInput;
    readonly answer: (...ids: string[]) => Effect.Effect<boolean>;
    readonly fail: Effect.Effect<boolean>;
  }>();
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot]: Effect.fnUntraced(function* (
      input: OrchestrationV2GetArchivedShellSnapshotInput,
    ) {
      const reply = yield* Deferred.make<unknown, OrchestrationV2GetShellSnapshotError>();
      yield* Queue.offer(reads, {
        input,
        answer: (...ids) =>
          Deferred.succeed(reply, {
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads: ids.map((id) => ({
              ...shell,
              id: ThreadId.make(id),
              tags: id === "tagged" ? ["private"] : [],
            })),
          }),
        fail: Deferred.fail(
          reply,
          new OrchestrationV2GetShellSnapshotError({ message: "The archive could not be read." }),
        ),
      });
      return yield* Deferred.await(reply);
    }),
  };

  let generation = 0;
  const connect = Effect.fnUntraced(function* (archivedThreadRelationships?: true) {
    const config = {
      environment: { capabilities: {} },
      ...(archivedThreadRelationships ? { archivedThreadRelationships } : {}),
    };
    // The session before the state, as the supervisor sets them.
    yield* SubscriptionRef.set(
      session,
      Option.some({ client, initialConfig: Effect.succeed(config) } as unknown as RpcSession),
    );
    generation += 1;
    yield* SubscriptionRef.set(state, {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation,
    } satisfies SupervisorConnectionState);
  });
  const disconnect = Effect.gen(function* () {
    yield* SubscriptionRef.set(session, Option.none());
    yield* SubscriptionRef.set(state, {
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "offline",
      phase: "offline",
      generation,
    } satisfies SupervisorConnectionState);
  });

  const outlineAtom = Atom.family((_key: string) =>
    Atom.make({ projection: NO_LINKS }).pipe(Atom.keepAlive),
  );
  const hiddenTags = Atom.make<ReadonlyArray<string> | null>(null).pipe(Atom.keepAlive);
  const liveThreads = Atom.make<ReadonlyArray<ScopedThreadRef>>([]).pipe(Atom.keepAlive);
  const sessions = createEnvironmentSessionAtoms(runtime);
  const relationshipsAtom = createArchivedRelationshipsAtomFamily({
    initialConfigValueAtom: sessions.initialConfigValueAtom,
    threadOutlineAtom: (target) => outlineAtom(threadKey(target)),
    archivedShellSnapshotAtom: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "test:archived-shell-snapshot",
      tag: ORCHESTRATION_V2_WS_METHODS.getArchivedShellSnapshot,
    }),
    hiddenThreadTagsAtom: () => hiddenTags,
    hiddenThreadKeysAtom: Atom.make((): ReadonlySet<string> => new Set()),
    liveThreadRefsAtom: liveThreads,
    anyEnvironmentHidingAtom: Atom.make((get) => get(hiddenTags) !== null),
    labelPrefix: "test:archived-relationships",
  });
  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
    Effect.sync(() => value.dispose()),
  );

  const idsOf = (value: ArchivedThreadSnapshotsState) =>
    value.snapshots.flatMap(({ snapshot }) => snapshot.threads.map((thread) => thread.id));
  return {
    connect,
    disconnect,
    reads,
    config: sessions.initialConfigValueAtom(environmentId),
    registry,
    open: (target: ScopedThreadRef) => registry.mount(relationshipsAtom(target)),
    shown: (target: ScopedThreadRef = ref) => idsOf(registry.get(relationshipsAtom(target))),
    settled: (target: ScopedThreadRef = ref) =>
      AtomRegistry.toStream(registry, relationshipsAtom(target)).pipe(
        Stream.filter((value) => !value.isLoading),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
        Effect.map((value) => ({ ids: idsOf(value), error: value.error })),
      ),
    link: (links: RelationshipLinks) =>
      registry.set(outlineAtom(threadKey(ref)), { projection: links }),
    hideTags: (...tags: string[]) => registry.set(hiddenTags, tags),
    restore: (id: string) =>
      registry.set(liveThreads, [{ environmentId, threadId: ThreadId.make(id) }]),
  };
});

it.effect("keeps archived relationships while disconnected, then follows an older host", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    const close = host.open(ref);
    expect(host.registry.get(host.config)).toBeNull();
    expect(yield* Queue.size(host.reads)).toBe(0);

    yield* host.connect(true);
    const first = yield* Queue.take(host.reads);
    expect(first.input).toEqual({
      relationships: { threadId: ref.threadId, linkedThreadIds: [] },
    });
    yield* first.answer("fork");
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    yield* host.disconnect;
    yield* AtomRegistry.toStream(host.registry, host.config).pipe(
      Stream.filter((config) => config === null),
      Stream.runHead,
    );
    expect(host.shown()).toEqual(["fork"]);
    // Leaving the thread and coming back while offline finds the same rows.
    close();
    yield* Effect.yieldNow;
    host.open(ref);
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    // So does a change of links the host cannot answer yet.
    host.link(linkedTo("agent"));
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    // The socket and its config arrive separately, so a scoped read may still go out first.
    yield* host.connect();
    let read = yield* Queue.take(host.reads);
    while (read.input.relationships !== undefined) read = yield* Queue.take(host.reads);
    expect(host.shown()).toEqual(["fork"]);
    yield* read.answer("fork", "archived-elsewhere");
    expect((yield* host.settled()).ids).toEqual(["fork", "archived-elsewhere"]);
  }).pipe(Effect.scoped),
);

it.effect("keeps this thread's rows, still filtered, while its changed links load", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork", "tagged", "restored");
    expect((yield* host.settled()).ids).toEqual(["fork", "tagged", "restored"]);

    host.link(linkedTo("agent"));
    const changed = yield* Queue.take(host.reads);
    expect(changed.input.relationships?.linkedThreadIds).toEqual(["agent"]);
    expect(host.shown()).toEqual(["fork", "tagged", "restored"]);
    host.hideTags("private");
    expect(host.shown()).toEqual(["fork", "restored"]);
    host.restore("restored");
    expect(host.shown()).toEqual(["fork"]);

    // Another change before the first answers keeps them too.
    host.link(linkedTo("agent", "second-agent"));
    const latest = yield* Queue.take(host.reads);
    expect(host.shown()).toEqual(["fork"]);
    yield* latest.answer("agent", "second-agent");
    expect((yield* host.settled()).ids).toEqual(["agent", "second-agent"]);
  }).pipe(Effect.scoped),
);

it.effect("drops the earlier rows once the changed links fail to load", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork");
    yield* host.settled();

    host.link(linkedTo("agent"));
    yield* (yield* Queue.take(host.reads)).fail;
    expect(yield* host.settled()).toEqual({
      ids: [],
      error: "Failed to load archived threads.",
    });
    // Neither a retry nor a later change of links brings them back.
    host.link(linkedTo("second-agent"));
    const retry = yield* Queue.take(host.reads);
    expect(host.shown()).toEqual([]);
    yield* retry.answer("second-agent");
    expect((yield* host.settled()).ids).toEqual(["second-agent"]);
  }).pipe(Effect.scoped),
);

it.effect("shows no other thread's or host's rows while one loads", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork");
    yield* host.settled();

    for (const other of [
      { environmentId, threadId: ThreadId.make("other") },
      { environmentId: EnvironmentId.make("other-host"), threadId: ref.threadId },
    ]) {
      host.open(other);
      const read = yield* Queue.take(host.reads);
      expect(host.shown(other)).toEqual([]);
      yield* read.answer("other-fork");
      expect((yield* host.settled(other)).ids).toEqual(["other-fork"]);
    }
    expect(host.shown()).toEqual(["fork"]);
  }).pipe(Effect.scoped),
);
