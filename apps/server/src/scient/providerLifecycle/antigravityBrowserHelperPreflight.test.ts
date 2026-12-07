import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { verifyAntigravityBrowserHelperOnce } from "./antigravityBrowserHelperPreflight.ts";

const timedOut = { _tag: "TimedOut" } as const;
const once = (spawner: object, helperExecutable: string, environment: NodeJS.ProcessEnv = {}) =>
  verifyAntigravityBrowserHelperOnce({
    spawner,
    helperExecutable,
    environment,
    timeout: "5 seconds",
    onTimeout: () => timedOut,
  });

it.effect("keeps a successful verification per helper and spawner", () =>
  Effect.gen(function* () {
    const spawner = {};
    let runs = 0;
    const verify = Effect.sync(() => {
      runs += 1;
    });
    yield* verify.pipe(once(spawner, "/helper/a"));
    yield* verify.pipe(once(spawner, "/helper/a"));
    expect(runs).toBe(1);
    yield* verify.pipe(once(spawner, "/helper/b"));
    yield* verify.pipe(once({}, "/helper/a"));
    expect(runs).toBe(3);
  }),
);

it.effect("checks again when the helper's Node or Electron startup settings change", () =>
  Effect.gen(function* () {
    const spawner = {};
    let runs = 0;
    const verify = Effect.sync(() => {
      runs += 1;
    });
    const launch = { ELECTRON_RUN_AS_NODE: "1", PATH: "/bin" };
    yield* verify.pipe(once(spawner, "/helper", launch));
    yield* verify.pipe(once(spawner, "/helper", { ...launch, PATH: "/usr/bin" }));
    expect(runs).toBe(1);
    yield* verify.pipe(once(spawner, "/helper", { ...launch, node_options: "--inspect" }));
    yield* verify.pipe(once(spawner, "/helper", { PATH: "/bin" }));
    expect(runs).toBe(3);
  }),
);

it.effect("checks again after a failure", () =>
  Effect.gen(function* () {
    const spawner = {};
    let runs = 0;
    const failing = Effect.suspend(() => {
      runs += 1;
      return Effect.fail("helper failed" as const);
    });
    expect(yield* failing.pipe(once(spawner, "/helper"), Effect.flip)).toBe("helper failed");
    expect(yield* failing.pipe(once(spawner, "/helper"), Effect.flip)).toBe("helper failed");
    expect(runs).toBe(2);
  }),
);
