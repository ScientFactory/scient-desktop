import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestConsole from "effect/testing/TestConsole";

import * as BootService from "../cloud/bootService.ts";
import * as ServerConfig from "../config.ts";
import { offerServiceDuringOnboarding } from "./service.ts";

const unreachableBootService = BootService.BootService.of({
  install: () => Effect.die("D4 service guard was bypassed"),
  uninstall: Effect.die("D4 service guard was bypassed"),
  restart: Effect.die("D4 service guard was bypassed"),
  withStopped: () => Effect.die("D4 service guard was bypassed"),
  status: Effect.die("D4 service guard was bypassed"),
});

it.effect("does not offer the inherited global service during Scient onboarding", () =>
  Effect.gen(function* () {
    const result = yield* offerServiceDuringOnboarding;
    const output = (yield* TestConsole.logLines).join("\n");
    assert.equal(result, "skipped");
    assert.include(output, "safety envelope is enabled");
    assert.notInclude(output, "distinct Scient service identity");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest("/tmp", { prefix: "scient-connect-test-" }).pipe(
          Layer.provideMerge(NodeServices.layer),
        ),
        TestConsole.layer,
        Layer.succeed(BootService.BootService, unreachableBootService),
      ),
    ),
  ),
);
