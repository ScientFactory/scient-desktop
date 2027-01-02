import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { makePythonRuntimeAdapter } from "./PythonRuntimeAdapter.ts";
import { RuntimeDiscoveryHostReference } from "./RuntimeDiscovery.ts";
import { fakeDiscoveryHost } from "./RuntimeDiscoveryTestHost.ts";
import { chooseRuntime } from "./RuntimeSelection.ts";
import { makeSqlRuntimeBinding } from "./SqlComputeRuntime.ts";

const executable = "/study/.venv/bin/python";

const inspect = (hasDuckdb: boolean) =>
  Effect.gen(function* () {
    const managedPythonAdapter = makePythonRuntimeAdapter(
      () => Effect.die("unexpected probe"),
      "/bridge.py",
      {
        managedRuntime: () => Effect.succeed({ executable: "/scient/python", selected: true }),
        host: { executable: Effect.never, privateKernel: () => Effect.never },
      },
    );
    const { adapter } = makeSqlRuntimeBinding({
      managedPythonAdapter,
      bridgePath: "/bridge.py",
      transport: () => ({ open: () => Effect.never }),
      executable: () => Effect.never,
      mayHost: () => Effect.succeed(true),
    });
    const profiles = yield* adapter.discover({
      projectRoot: "/study",
      configuredExecutable: executable,
    });
    expect(profiles[0]?.executable).toBe(executable);
    return yield* chooseRuntime(
      profiles,
      executable,
      (profile) =>
        adapter.assess!(profile).pipe(
          Effect.orDie,
          Effect.map((verification) => ({ profile, verification })),
        ),
      { chosenForProject: true },
    );
  }).pipe(
    Effect.provideService(HostProcess.Platform, "linux"),
    Effect.provideService(HostProcess.Environment, { HOME: "/home/ada" }),
    Effect.provideService(
      RuntimeDiscoveryHostReference,
      fakeDiscoveryHost({
        files: [
          "/scient/python",
          executable,
          "/study/.venv/lib/python3.12/site-packages/pip-24.dist-info/METADATA",
          ...(hasDuckdb
            ? ["/study/.venv/lib/python3.12/site-packages/duckdb-1.3.dist-info/METADATA"]
            : []),
        ],
        text: { "/study/.venv/pyvenv.cfg": "version = 3.12.1\n" },
      }),
    ),
  );

it.effect("keeps the selected SQL environment when Scient supplies ipykernel", () =>
  Effect.gen(function* () {
    expect(yield* inspect(true)).toMatchObject({
      mode: "explicit",
      selected: { profile: { executable, source: "project" } },
      problem: null,
    });
  }),
);

it.effect("reports missing DuckDB in the selected environment instead of dropping it", () =>
  Effect.gen(function* () {
    expect(yield* inspect(false)).toMatchObject({
      selected: null,
      problem: "DuckDB is not installed in this Python.",
    });
  }),
);
