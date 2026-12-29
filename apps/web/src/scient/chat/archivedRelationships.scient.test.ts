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
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import { createEnvironmentSessionAtoms } from "@t3tools/client-runtime/state/session";
import {
  archivedRelationshipRevision,
  type ArchivedThreadSnapshotsState,
} from "@t3tools/client-runtime/state/threads";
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
import * as HttpClient from "effect/http/HttpClient";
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

/** Enough scheduler turns to sweep unmounted atoms and to send any request that is coming. */
const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 50 }), Effect.asVoid);

/** The real session and query atoms over a host whose replies the test releases one by one. */
const makeHost = Effect.gen(function* () {
  const state = yield* SubscriptionRef.make<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE);
  const session = yield* SubscriptionRef.make(Option.none<RpcSession>());
  const entries = yield* SubscriptionRef.make(new Map());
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
    Layer.merge(
      Layer.succeed(
        EnvironmentRegistry.EnvironmentRegistry,
        EnvironmentRegistry.EnvironmentRegistry.of({
          entries,
          run: (_id: EnvironmentId, effect: Effect.Effect<unknown>) =>
            Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
          followStream: (_id: EnvironmentId, stream: Stream.Stream<unknown>) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      ),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("The archive is not read over HTTP.")),
      ),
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
  const connect = Effect.fnUntraced(function* (
    archivedThreadRelationships?: true,
    configArrives: Effect.Effect<void> = Effect.void,
  ) {
    const config = {
      environment: { capabilities: {} },
      ...(archivedThreadRelationships ? { archivedThreadRelationships } : {}),
    };
    // The session before the state, as the supervisor sets them.
    yield* SubscriptionRef.set(
      session,
      Option.some({
        client,
        initialConfig: Effect.as(configArrives, config),
      } as unknown as RpcSession),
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
    yield* settle;
  });

  const outlineAtom = Atom.family((_key: string) =>
    Atom.make({ projection: NO_LINKS }).pipe(Atom.keepAlive),
  );
  const hiddenTags = Atom.make<ReadonlyArray<string> | null>(null).pipe(Atom.keepAlive);
  const liveThreads = Atom.make<ReadonlyArray<ScopedThreadRef>>([]).pipe(Atom.keepAlive);
  const shellState = Atom.make({ removedAt: new Map<ThreadId, number>() }).pipe(Atom.keepAlive);
  const sessions = createEnvironmentSessionAtoms(runtime);
  const relationshipsAtom = createArchivedRelationshipsAtomFamily({
    initialConfigValueAtom: sessions.initialConfigValueAtom,
    threadOutlineAtom: (target) => outlineAtom(threadKey(target)),
    archivedShellSnapshotAtom: createOrchestrationEnvironmentAtoms(runtime, {
      shellState: () => shellState,
    }).archivedShellSnapshot,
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
    changeArchive: () =>
      registry.update(archivedRelationshipRevision(environmentId), (revision) => revision + 1),
    removeFromShell: (id: string) =>
      registry.update(shellState, ({ removedAt }) => ({
        removedAt: new Map(removedAt).set(ThreadId.make(id), removedAt.size + 1),
      })),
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
      compactShell: true,
      compactIds: true,
      relationships: { threadId: ref.threadId, linkedThreadIds: [] },
    });
    yield* first.answer("fork");
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    yield* host.disconnect;
    expect(host.registry.get(host.config)).toBeNull();
    expect(host.shown()).toEqual(["fork"]);
    // Leaving the thread and coming back while offline finds the same rows.
    close();
    yield* Effect.yieldNow;
    host.open(ref);
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    // So does a change of links the host cannot answer yet.
    host.link(linkedTo("agent"));
    expect((yield* host.settled()).ids).toEqual(["fork"]);

    // The socket and its config arrive separately; the older host never gets a scoped read.
    yield* host.connect();
    const read = yield* Queue.take(host.reads);
    expect(read.input.relationships).toBeUndefined();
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

it.effect("sends a reconnected host nothing scoped until its own config allows it", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    let close = host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork");
    yield* host.settled();

    // The same host again: one scoped read, once its config arrives.
    yield* host.disconnect;
    const sameHost = yield* Deferred.make<void>();
    yield* host.connect(true, Deferred.await(sameHost));
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
    expect(host.shown()).toEqual(["fork"]);
    yield* Deferred.succeed(sameHost, undefined);
    const scoped = yield* Queue.take(host.reads);
    expect(scoped.input.relationships?.threadId).toBe(ref.threadId);
    yield* scoped.answer("fork", "later-fork");
    expect((yield* host.settled()).ids).toEqual(["fork", "later-fork"]);

    // Downgraded, with the panel open the whole time: only one full read.
    yield* host.disconnect;
    const olderHost = yield* Deferred.make<void>();
    yield* host.connect(undefined, Deferred.await(olderHost));
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
    // Leaving and returning meanwhile sends nothing either, and keeps the rows.
    close();
    yield* settle;
    close = host.open(ref);
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
    expect(host.shown()).toEqual(["fork", "later-fork"]);
    yield* Deferred.succeed(olderHost, undefined);
    const full = yield* Queue.take(host.reads);
    expect(full.input).toEqual({ compactShell: true, compactIds: true });
    expect(host.shown()).toEqual(["fork", "later-fork"]);
    yield* full.answer("fork", "archived-elsewhere");
    expect((yield* host.settled()).ids).toEqual(["fork", "archived-elsewhere"]);
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);

    // Still older after another reconnect: again one full read, before or after its config.
    yield* host.disconnect;
    const stillOlder = yield* Deferred.make<void>();
    yield* host.connect(undefined, Deferred.await(stillOlder));
    yield* settle;
    yield* Deferred.succeed(stillOlder, undefined);
    const again = yield* Queue.take(host.reads);
    expect(again.input.relationships).toBeUndefined();
    yield* again.answer("fork");
    expect((yield* host.settled()).ids).toEqual(["fork"]);
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("sends nothing scoped when a thread closed on a newer host reopens on an older one", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    const close = host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork");
    yield* host.settled();
    close();
    yield* settle;

    // The cached query and the last known support both outlive the closed panel.
    yield* host.disconnect;
    const config = yield* Deferred.make<void>();
    yield* host.connect(undefined, Deferred.await(config));
    host.open(ref);
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
    expect(host.shown()).toEqual(["fork"]);

    yield* Deferred.succeed(config, undefined);
    const full = yield* Queue.take(host.reads);
    expect(full.input.relationships).toBeUndefined();
    yield* full.answer("fork", "archived-elsewhere");
    expect((yield* host.settled()).ids).toEqual(["fork", "archived-elsewhere"]);
    yield* settle;
    expect(yield* Queue.size(host.reads)).toBe(0);
  }).pipe(Effect.scoped),
);

it.effect("reopens from the cache, reading once more only after an archive change", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    let close = host.open(ref);
    yield* host.connect(true);
    yield* (yield* Queue.take(host.reads)).answer("fork");
    yield* host.settled();

    const reopen = Effect.fnUntraced(function* (whileClosed: () => void) {
      close();
      yield* settle;
      whileClosed();
      yield* settle;
      expect(yield* Queue.size(host.reads)).toBe(0);
      close = host.open(ref);
      yield* settle;
      return yield* Queue.size(host.reads);
    });

    expect(yield* reopen(() => {})).toBe(0);
    expect(host.shown()).toEqual(["fork"]);
    for (const change of [host.changeArchive, () => host.removeFromShell("archived-elsewhere")]) {
      expect(yield* reopen(change)).toBe(1);
      yield* (yield* Queue.take(host.reads)).answer("fork");
      expect((yield* host.settled()).ids).toEqual(["fork"]);
      expect(yield* reopen(() => {})).toBe(0);
    }
  }).pipe(Effect.scoped),
);
