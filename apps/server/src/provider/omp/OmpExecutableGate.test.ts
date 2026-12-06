// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

import { canonicalOmpExecutablePath, makeOmpExecutableGate } from "./OmpExecutableGate.ts";
import { ompTarget } from "./OmpTarget.ts";

const IDENTITY = "/usr/local/bin/omp";

/** Acquire into a scope the test closes explicitly. */
const hold = <A, E>(acquire: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const value = yield* acquire.pipe(Effect.provideService(Scope.Scope, scope));
    return { value, release: Scope.close(scope, Exit.void) };
  });

describe("OmpExecutableGate", () => {
  it.effect("waits for one-shot leases to drain and blocks new leases meanwhile", () =>
    Effect.gen(function* () {
      const gate = yield* makeOmpExecutableGate();
      const oneShot = yield* hold(
        gate.acquireProcess(IDENTITY, { target: ompTarget, kind: "one-shot" }),
      );
      const activated = yield* Deferred.make<void>();
      const activating = yield* hold(
        gate
          .acquireActivation(IDENTITY, { target: ompTarget })
          .pipe(Effect.tap(() => Deferred.succeed(activated, undefined))),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(yield* Deferred.isDone(activated)).toBe(false);

      // A process that arrives while the activation drains waits behind it.
      const newcomer = yield* Deferred.make<void>();
      const late = yield* Effect.scoped(
        gate
          .acquireProcess(IDENTITY, { target: ompTarget, kind: "one-shot" })
          .pipe(Effect.andThen(Deferred.succeed(newcomer, undefined))),
      ).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(yield* Deferred.isDone(newcomer)).toBe(false);

      yield* oneShot.release;
      const activation = yield* Fiber.join(activating);
      expect(yield* Deferred.isDone(activated)).toBe(true);
      expect(yield* Deferred.isDone(newcomer)).toBe(false);
      yield* activation.release;
      yield* Fiber.join(late);
      expect(yield* Deferred.isDone(newcomer)).toBe(true);
    }),
  );

  it.effect("refuses an activation while a conversation still holds the executable", () =>
    Effect.gen(function* () {
      const gate = yield* makeOmpExecutableGate();
      const session = yield* hold(
        gate.acquireProcess(IDENTITY, { target: ompTarget, kind: "session" }),
      );
      const error = yield* Effect.scoped(
        gate.acquireActivation(IDENTITY, { target: ompTarget }),
      ).pipe(Effect.flip);
      expect(error._tag).toBe("OmpExecutableBusyError");
      expect(error.message).toContain("conversation");
      yield* session.release;
      yield* Effect.scoped(gate.acquireActivation(IDENTITY, { target: ompTarget }));
    }),
  );

  it.effect("reserves atomically under concurrency", () =>
    Effect.gen(function* () {
      const gate = yield* makeOmpExecutableGate();
      // Exactly one of many concurrent activations wins while it is held.
      const latch = yield* Deferred.make<void>();
      const refused = yield* Ref.make(0);
      // Every contender settles once: it holds the activation or is refused.
      const settled = yield* Ref.make(0);
      const allSettled = yield* Deferred.make<void>();
      const settle = Ref.updateAndGet(settled, (count) => count + 1).pipe(
        Effect.flatMap((count) =>
          count === 8 ? Deferred.succeed(allSettled, undefined) : Effect.void,
        ),
      );
      const contenders = yield* Effect.forEach(Array.from({ length: 8 }), () =>
        Effect.scoped(
          gate.acquireActivation(IDENTITY, { target: ompTarget }).pipe(
            Effect.tap(() => settle),
            Effect.andThen(Deferred.await(latch)),
          ),
        ).pipe(
          Effect.tapError(() =>
            Ref.update(refused, (count) => count + 1).pipe(Effect.andThen(settle)),
          ),
          Effect.exit,
          Effect.forkChild,
        ),
      );
      yield* Deferred.await(allSettled);
      expect(yield* Ref.get(refused)).toBe(7);
      yield* Deferred.succeed(latch, undefined);
      const activations = yield* Fiber.joinAll(contenders);
      expect(activations.filter(Exit.isSuccess)).toHaveLength(1);
      // An activation and many leases never overlap.
      let activeLeases = 0;
      let overlap = false;
      let activationHeld = false;
      const lease = Effect.scoped(
        Effect.gen(function* () {
          yield* gate.acquireProcess(IDENTITY, { target: ompTarget, kind: "one-shot" });
          activeLeases += 1;
          if (activationHeld) overlap = true;
          yield* Effect.yieldNow;
          activeLeases -= 1;
        }),
      );
      const activate = Effect.scoped(
        Effect.gen(function* () {
          yield* gate.acquireActivation(IDENTITY, { target: ompTarget });
          activationHeld = true;
          if (activeLeases > 0) overlap = true;
          yield* Effect.yieldNow;
          activationHeld = false;
        }),
      ).pipe(Effect.ignore);
      yield* Effect.all([...Array.from({ length: 32 }, () => lease), activate, activate], {
        concurrency: "unbounded",
      });
      expect(overlap).toBe(false);
    }),
  );

  it.effect("memoizes only a verified version", () =>
    Effect.gen(function* () {
      const gate = yield* makeOmpExecutableGate();
      let probes = 0;
      const failing = Effect.sync(() => (probes += 1)).pipe(Effect.andThen(Effect.fail("bad")));
      expect(yield* gate.verifiedVersion("key", failing).pipe(Effect.flip)).toBe("bad");
      expect(yield* gate.verifiedVersion("key", failing).pipe(Effect.flip)).toBe("bad");
      expect(probes).toBe(2);
      const ok = Effect.sync(() => {
        probes += 1;
        return "18.3.1";
      });
      expect(yield* gate.verifiedVersion("key", ok)).toBe("18.3.1");
      expect(yield* gate.verifiedVersion("key", ok)).toBe("18.3.1");
      expect(probes).toBe(3);
    }),
  );
});

describe("canonicalOmpExecutablePath", () => {
  it.effect("resolves symlinks and missing leaves through their nearest existing parent", () =>
    Effect.gen(function* () {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-omp-identity-"));
      try {
        const real = NodePath.join(root, "omp-real");
        NodeFS.writeFileSync(real, "binary");
        NodeFS.symlinkSync(real, NodePath.join(root, "omp"));
        const canonicalRoot = NodeFS.realpathSync(root);
        expect(yield* canonicalOmpExecutablePath(NodePath.join(root, "omp"))).toBe(
          NodePath.join(canonicalRoot, "omp-real"),
        );
        // A managed runtime that is not installed yet keeps a stable identity.
        expect(
          yield* canonicalOmpExecutablePath(NodePath.join(root, "versions", "18.3.1", "omp")),
        ).toBe(NodePath.join(canonicalRoot, "versions", "18.3.1", "omp"));
      } finally {
        NodeFS.rmSync(root, { recursive: true, force: true });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
