import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { AuthFilesystemReadScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type {
  FilesystemEntryMetadata,
  FilesystemGetMetadataInput,
} from "@t3tools/contracts/filesystem";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { AVAILABLE_CONNECTION_STATE, BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createFileMetadataAtoms } from "./fileMetadata.ts";

const ENVIRONMENT_ID = EnvironmentId.make("metadata-environment");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("metadata-other-environment");

const makeHarness = Effect.fnUntraced(function* () {
  const batches: string[][] = [];
  const values = new Map<string, FilesystemEntryMetadata | null>();
  const failure = { denied: false };
  const response = { wait: Effect.void as Effect.Effect<void> };
  const makeSession = () =>
    ({
      client: {
        [WS_METHODS.filesystemGetMetadata]: (input: FilesystemGetMetadataInput) =>
          Effect.gen(function* () {
            batches.push([...input.paths]);
            if (failure.denied)
              return yield* new EnvironmentAuthorizationError({
                requiredScope: AuthFilesystemReadScope,
                message: "File access is not granted.",
              });
            const entries = input.paths.map((path) => values.get(path) ?? null);
            yield* response.wait;
            return { entries };
          }),
      },
    }) as unknown as RpcSession;
  const session = yield* SubscriptionRef.make(Option.some(makeSession()));
  const state = yield* SubscriptionRef.make({
    ...AVAILABLE_CONNECTION_STATE,
    phase: "connected" as const,
  });
  const supervisor = {
    target: new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      connectionId: "test",
    }),
    session,
    state,
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const otherSupervisor = {
    ...supervisor,
    target: new BearerConnectionTarget({
      environmentId: OTHER_ENVIRONMENT_ID,
      label: "Test",
      connectionId: "test",
    }),
    session: yield* SubscriptionRef.make(Option.some(makeSession())),
  } as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const getSupervisor = (environmentId: EnvironmentId) =>
    environmentId === OTHER_ENVIRONMENT_ID ? otherSupervisor : supervisor;
  const environmentRegistry = {
    run: (environmentId, effect) =>
      Effect.provideService(
        effect,
        EnvironmentSupervisor.EnvironmentSupervisor,
        getSupervisor(environmentId),
      ),
    followStream: (environmentId, stream) =>
      Stream.provideService(
        stream,
        EnvironmentSupervisor.EnvironmentSupervisor,
        getSupervisor(environmentId),
      ),
  } as EnvironmentRegistry.EnvironmentRegistry["Service"];
  const clock = yield* Clock.Clock;
  const runtime = Atom.runtime(
    Layer.merge(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
      Layer.succeed(Clock.Clock, clock),
    ),
  );
  const atoms = createFileMetadataAtoms(runtime);
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const atom = (path: string, environmentId = ENVIRONMENT_ID, threadId?: ThreadId) =>
    atoms.metadata({ environmentId, input: { path, ...(threadId ? { threadId } : {}) } });
  const read = (path: string, environmentId = ENVIRONMENT_ID, threadId?: ThreadId) =>
    AtomRegistry.getResult(registry, atom(path, environmentId, threadId), {
      suspendOnWaiting: true,
    }).pipe(Effect.tap(() => Effect.yieldNow));
  const seed = (path: string, kind: "file" | "directory") =>
    atoms
      .rememberEntries("/workspace", [{ path, kind }])
      .pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor));
  return {
    batches,
    values,
    registry,
    atom,
    read,
    seed,
    session,
    makeSession,
    atoms,
    supervisor,
    failure,
    response,
  };
});

describe("file metadata", () => {
  it.effect(
    "keeps literal filename whitespace and POSIX backslashes distinct through invalidation",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const threadId = ThreadId.make("literal-path-thread");
        h.registry.mount(h.atoms.retainThread({ environmentId: ENVIRONMENT_ID, threadId }));
        const paths = ["/tmp/report", "/tmp/report ", "/tmp/report\\part", "/tmp/report/part"];
        for (const [index, path] of paths.entries())
          h.values.set(path, { kind: "file", byteLength: index + 1 });
        const read = () =>
          Effect.forEach(paths, (path) => h.read(path, ENVIRONMENT_ID, threadId), {
            concurrency: "unbounded",
          });
        expect(yield* read()).toEqual([
          { kind: "file", byteLength: 1 },
          { kind: "file", byteLength: 2 },
          { kind: "file", byteLength: 3 },
          { kind: "file", byteLength: 4 },
        ]);
        h.values.set("/tmp/report ", { kind: "directory" });
        yield* h.atoms
          .invalidate("/tmp/report ")
          .pipe(Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, h.supervisor));
        h.atoms.refreshPath(ENVIRONMENT_ID, "/tmp/report ", h.registry);
        expect(yield* read()).toEqual([
          { kind: "file", byteLength: 1 },
          { kind: "directory" },
          { kind: "file", byteLength: 3 },
          { kind: "file", byteLength: 4 },
        ]);
        expect(h.batches).toEqual([paths, ["/tmp/report "]]);
      }).pipe(Effect.scoped),
  );
});
