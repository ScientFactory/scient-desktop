import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";

import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const OTHER_INSTANCE_ID = ProviderInstanceId.make("codex-work");

it.effect("holdIfIdle holds new work back until its scope closes", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const hold = yield* Scope.make();
    const log: Array<string> = [];

    assert.isTrue(
      yield* gate
        .holdIfIdle([INSTANCE_ID, OTHER_INSTANCE_ID])
        .pipe(Effect.provideService(Scope.Scope, hold)),
    );
    const later = yield* gate
      .execute(
        OTHER_INSTANCE_ID,
        Effect.sync(() => log.push("later work ran")),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    log.push("held");
    yield* Scope.close(hold, Exit.void);
    yield* Fiber.join(later);

    assert.deepStrictEqual(log, ["held", "later work ran"]);
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);

it.effect("holdIfIdle takes nothing while work is in flight", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const inFlightStarted = yield* Deferred.make<void>();
    const releaseInFlight = yield* Deferred.make<void>();
    const inFlight = yield* gate
      .execute(
        OTHER_INSTANCE_ID,
        Deferred.succeed(inFlightStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseInFlight)),
        ),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(inFlightStarted);

    // The idle instance sorts first, so its permits were taken and have to come back.
    assert.isFalse(yield* gate.holdIfIdle([INSTANCE_ID, OTHER_INSTANCE_ID]).pipe(Effect.scoped));
    let ran = false;
    yield* gate.execute(
      INSTANCE_ID,
      Effect.sync(() => {
        ran = true;
      }),
    );
    assert.isTrue(ran);

    yield* Deferred.succeed(releaseInFlight, undefined);
    yield* Fiber.join(inFlight);
    assert.isTrue(yield* gate.holdIfIdle([INSTANCE_ID, OTHER_INSTANCE_ID]).pipe(Effect.scoped));
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);
