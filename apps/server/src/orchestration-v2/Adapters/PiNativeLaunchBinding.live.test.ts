import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { makeScientPiAdapterV2 } from "./ScientPiAdapter.testkit.ts";
import { makePiRpcConnection, type PiRpcRecord } from "@t3tools/provider-pi/testing";
import { binary, ensure, fixture, layer } from "./PiNativeTestHarness.ts";

// Real Pi, opt-in with SCIENT_PI_TEST_BINARY (docs/internals/scripts.md, `alignment:checks --native`).
it.layer(layer, { excludeTestServices: true })("native Pi launch binding", (it) => {
  for (const target of ["launched", "different"] as const) {
    it.effect.skipIf(!binary)(
      `resumes the ${target} session file, and switches files only to reach another`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const h = yield* fixture(`launch-binding-${target}`);
            yield* h.models("http://127.0.0.1:9/v1");
            const originalScope = yield* Scope.make();
            yield* Effect.addFinalizer(() => Scope.close(originalScope, Exit.void));
            const original = yield* h.open().pipe(Scope.provide(originalScope));
            const first = yield* ensure(h, original);
            const launchedFile = first.nativeThreadRef?.nativeId;
            if (launchedFile == null) return yield* Effect.die("Missing native launch file");
            const elsewhere = yield* ensure(h, yield* h.open().pipe(Scope.provide(originalScope)));
            const expected = target === "launched" ? first : elsewhere;
            const expectedFile = expected.nativeThreadRef?.nativeId;
            if (expectedFile == null) return yield* Effect.die("Missing native target file");
            assert.notEqual(elsewhere.nativeThreadRef?.nativeId, launchedFile);
            assert.isTrue(yield* h.fs.exists(expectedFile));
            yield* Scope.close(originalScope, Exit.void);
            const requests: PiRpcRecord[] = [];
            const adapter = yield* makeScientPiAdapterV2({
              ...h.adapterOptions,
              makeConnection: (input) =>
                makePiRpcConnection(input).pipe(
                  Effect.map((connection) => ({
                    ...connection,
                    request: (record, timeout) =>
                      Effect.sync(() => requests.push(record)).pipe(
                        Effect.andThen(connection.request(record, timeout)),
                      ),
                  })),
                ),
            });
            const runtime = yield* adapter.openSession({
              threadId: h.threadId,
              providerSessionId: original.providerSessionId,
              modelSelection: h.modelSelection,
              runtimePolicy: h.policy,
              initialNativeThreadId: launchedFile,
            });
            const restored = yield* runtime.resumeThread({ providerThread: expected });
            assert.equal(restored.id, expected.id);
            assert.equal(restored.nativeThreadRef?.nativeId, expectedFile);
            assert.isTrue(requests.some((record) => record.type === "get_state"));
            const switches = () =>
              requests.flatMap((r) => (r.type === "switch_session" ? [r.sessionPath] : []));
            // Pi was launched on its own file, so only another file needs a switch.
            const bound = target === "launched" ? [] : [expectedFile];
            assert.deepEqual(switches(), bound);
            // Pi reports the file it is on, so resuming that file again sends no second switch.
            const reads = requests.filter((record) => record.type === "get_state").length;
            const later = yield* runtime.resumeThread({ providerThread: restored });
            assert.equal(later.nativeThreadRef?.nativeId, expectedFile);
            assert.isAbove(requests.filter((record) => record.type === "get_state").length, reads);
            assert.deepEqual(switches(), bound);
            // A second resume of another file switches to exactly that file, and is on it after.
            const other = target === "launched" ? elsewhere : first;
            const otherFile = other.nativeThreadRef?.nativeId;
            const moved = yield* runtime.resumeThread({ providerThread: other });
            assert.equal(moved.nativeThreadRef?.nativeId, otherFile);
            assert.deepEqual(switches(), [...bound, otherFile]);
            assert.isFalse(requests.some((record) => record.type === "new_session"));
            assert.isTrue(yield* h.fs.exists(launchedFile));
            assert.isTrue(yield* h.fs.exists(expectedFile));
          }),
        ),
      30000,
    );
  }
});
