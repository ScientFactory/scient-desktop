import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HostProcess from "@t3tools/shared/HostProcess";

import {
  ComputeRuntimeError,
  type ComputeLaunchRequest,
  type ComputeRuntimeProfile,
} from "@scientfactory/compute";

import {
  buildLaunchPlan,
  checkReadiness,
  computeFingerprint,
  makePythonRuntimeAdapter,
  pythonCandidates,
  parseProbeOutput,
  OBSERVED_PYTHON_PACKAGES,
  PYTHON_LANGUAGE_ID,
} from "./PythonRuntimeAdapter.ts";
import { computeRuntimeProblem, markComputeFailure } from "../../telemetry/ComputeFailures.ts";
import { RuntimeDiscoveryHostReference } from "./RuntimeDiscovery.ts";
import { chooseRuntime } from "./RuntimeSelection.ts";
import { fakeDiscoveryHost } from "./RuntimeDiscoveryTestHost.ts";

const validProbeOutput = JSON.stringify({
  executable: "/usr/bin/python3",
  executableRealpath: "/Library/Python/3.12/bin/python3.12",
  executableMtimeNs: "1724112000000000000",
  implementation: "CPython",
  version: "3.12.0",
  architecture: "arm64",
  prefix: "/usr",
  base_prefix: "/usr",
  platform: "darwin",
  packages: {
    jupyter_client: "8.6.1",
    ipykernel: "6.29.0",
    matplotlib: "3.9.0",
    nbformat: "5.10.4",
    numpy: "1.26.0",
    pandas: "2.2.0",
    plotly: "6.3.0",
    scipy: null,
  },
});

const profile: ComputeRuntimeProfile = {
  languageId: PYTHON_LANGUAGE_ID,
  source: "path",
  executable: "/usr/bin/python3",
  languageVersion: "3.12.0",
  architecture: "arm64",
  displayName: "Python 3.12.0 (path)",
};

const onHost =
  (host: ReturnType<typeof fakeDiscoveryHost>, environment: Record<string, string> = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(RuntimeDiscoveryHostReference, host),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, { HOME: "/home/ada", ...environment }),
    );

describe("why no Python can be used, for telemetry", () => {
  it.effect("tells a computer with only the Store's shortcuts from one with nothing", () =>
    Effect.gen(function* () {
      const local = "C:\\Users\\ada\\AppData\\Local";
      const windowsApps = `${local}\\Microsoft\\WindowsApps`;
      const adapter = makePythonRuntimeAdapter(() => Effect.never, "C:\\bridge.py");
      const discover = (files: ReadonlyArray<string>) =>
        adapter.discover({ projectRoot: null, configuredExecutable: null, refresh: true }).pipe(
          Effect.provideService(
            RuntimeDiscoveryHostReference,
            fakeDiscoveryHost({ separator: "\\", files }),
          ),
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(HostProcess.Environment, {
            Path: windowsApps,
            LOCALAPPDATA: local,
          }),
        );
      const shortcuts = yield* discover([`${windowsApps}\\python.exe`]);
      expect(shortcuts).toEqual([]);
      expect(computeRuntimeProblem(shortcuts)).toBe("store-alias");
      const nothing = yield* discover([]);
      expect(nothing).toEqual([]);
      expect(computeRuntimeProblem(nothing)).toBeUndefined();
    }),
  );

  it.effect("keeps why a check failed when it answers instead of failing", () =>
    Effect.gen(function* () {
      const check = (probe: Parameters<typeof makePythonRuntimeAdapter>[0]) =>
        makePythonRuntimeAdapter(probe, "/bridge.py").verify({
          profile,
          cwd: "/project",
          environment: {},
        });
      const exited = yield* check(() =>
        Effect.fail(
          markComputeFailure(
            new ComputeRuntimeError({ operation: "discover", message: "exited with code 1." }),
            { problem: "probe-exit" },
          ),
        ),
      );
      expect(exited.readiness).toBe("unusable");
      expect(computeRuntimeProblem(exited)).toBe("probe-exit");
      expect(computeRuntimeProblem(yield* check(() => Effect.succeed("not json")))).toBe(
        "probe-output",
      );
    }),
  );
});

describe("Python filesystem inventory", () => {
  it.effect("keeps a selected PATH installation's provenance and virtualenvs distinct", () =>
    Effect.gen(function* () {
      const adapter = makePythonRuntimeAdapter(() => Effect.never, "/bridge.py");
      for (const configuredExecutable of ["python3", "/system/python3"]) {
        const rows = yield* adapter.listInstallations!({
          projectRoot: null,
          configuredExecutable,
          refresh: true,
        });
        expect(rows).toEqual([
          {
            executable: "/system/python3",
            source: "path",
            configured: true,
            version: null,
            problem: null,
          },
        ]);
      }
      const rows = yield* adapter.listInstallations!({
        projectRoot: null,
        configuredExecutable: "/venv/bin/python",
        refresh: true,
      });
      expect(rows.map((row) => row.executable)).toEqual(["/venv/bin/python", "/system/python3"]);
    }).pipe(
      onHost(fakeDiscoveryHost({ files: ["/system/python3", "/venv/bin/python"] }), {
        PATH: "/system",
      }),
    ),
  );

  it.effect("reads versions from files, and never waits on a Python that hangs", () =>
    Effect.gen(function* () {
      const adapter = makePythonRuntimeAdapter(
        (executable) =>
          executable === "/opt/homebrew/bin/python3"
            ? Effect.succeed(validProbeOutput)
            : Effect.never,
        "/bridge.py",
      );
      const request = { projectRoot: null, configuredExecutable: null };
      const listed = yield* adapter.listInstallations!(request);
      expect(listed.map((row) => row.version)).toEqual(["3.12.0", null]);
    }).pipe(
      onHost(
        fakeDiscoveryHost({
          files: ["/opt/homebrew/bin/python3", "/usr/local/bin/python3"],
          text: {
            "/opt/homebrew/include/python3.12/patchlevel.h": '#define PY_VERSION "3.12.0"\n',
          },
        }),
        {
          PATH: "/opt/homebrew/bin:/usr/local/bin",
        },
      ),
    ),
  );

  it.effect("preserves managed selection and venv identity without spawning a probe", () =>
    Effect.gen(function* () {
      let available = true;
      const adapter = makePythonRuntimeAdapter(() => Effect.never, "/bridge.py", {
        managedRuntime: () =>
          Effect.succeed({
            executable: "/managed/venv/bin/python",
            selected: true,
            available,
            version: "3.12.13",
          }),
      });
      const request = {
        projectRoot: null,
        configuredExecutable: "/project/venv/bin/python",
        refresh: true,
      };
      const first = yield* adapter.listInstallations!(request);
      expect(first).toEqual([
        {
          executable: "/managed/venv/bin/python",
          source: "managed",
          version: "3.12.13",
          problem: null,
        },
        {
          executable: "/project/venv/bin/python",
          source: "configured",
          configured: true,
          version: null,
          problem: null,
        },
      ]);
      available = false;
      expect((yield* adapter.listInstallations!(request))[0]?.problem).toContain("repair");
    }).pipe(
      onHost(
        fakeDiscoveryHost({ files: ["/managed/venv/bin/python", "/project/venv/bin/python"] }),
      ),
    ),
  );

  it.effect("shows a missing explicit executable without silently selecting PATH Python", () =>
    Effect.gen(function* () {
      const adapter = makePythonRuntimeAdapter(() => Effect.never, "/bridge.py");
      expect(
        yield* adapter.listInstallations!({
          projectRoot: null,
          configuredExecutable: "/missing/python",
          refresh: true,
        }),
      ).toEqual([
        {
          executable: "/missing/python",
          source: "configured",
          configured: true,
          version: null,
          problem: expect.stringContaining("not found"),
        },
        {
          executable: "/usr/local/bin/python3",
          source: "path",
          version: null,
          problem: null,
        },
      ]);
    }).pipe(
      onHost(fakeDiscoveryHost({ files: ["/usr/local/bin/python3"] }), { PATH: "/usr/local/bin" }),
    ),
  );
});

describe("python readiness check", () => {
  it("returns unsupported-version for non-CPython", () => {
    const { readiness } = checkReadiness({
      ...parseProbeOutput(validProbeOutput),
      implementation: "PyPy",
    });
    expect(readiness).toBe("unsupported-version");
  });

  it("returns missing-requirement for old Python", () => {
    const { readiness, missing } = checkReadiness({
      ...parseProbeOutput(validProbeOutput),
      version: "3.9.0",
    });
    expect(readiness).toBe("missing-requirement");
    expect(missing.some((m) => m.includes("Python"))).toBe(true);
  });

  it("returns missing-requirement for old ipykernel", () => {
    const { readiness, missing } = checkReadiness({
      ...parseProbeOutput(validProbeOutput),
      packages: { ...parseProbeOutput(validProbeOutput).packages, ipykernel: "6.28.0" },
    });
    expect(readiness).toBe("missing-requirement");
    expect(missing.some((m) => m.includes("ipykernel"))).toBe(true);
  });

  it("rejects malformed and minimum-version prerelease values", () => {
    for (const version of ["8.6rc1", "8.6.dev1", "not-a-version"]) {
      const { readiness } = checkReadiness({
        ...parseProbeOutput(validProbeOutput),
        packages: { ...parseProbeOutput(validProbeOutput).packages, jupyter_client: version },
      });
      expect(readiness).toBe("missing-requirement");
    }
  });

  it("accepts a post release at the minimum version", () => {
    const { readiness } = checkReadiness({
      ...parseProbeOutput(validProbeOutput),
      packages: { ...parseProbeOutput(validProbeOutput).packages, jupyter_client: "8.6.post1" },
    });
    expect(readiness).toBe("ready");
  });
});

describe("python launch plan", () => {
  const cwd = process.cwd();
  it("builds a launch plan with -I -u and the bridge path", () => {
    const request: ComputeLaunchRequest = {
      profile,
      cwd,
      environment: { HOME: "/home/user" },
    };
    const plan = buildLaunchPlan(request, "/app/bridge.py");
    expect(plan.executable).toBe("/usr/bin/python3");
    expect(plan.args).toEqual(["-I", "-u", "/app/bridge.py"]);
    expect(plan.cwd).toBe(cwd);
    expect(plan.environment.HOME).toBe("/home/user");
  });

  it("applies the environment policy so no caller can skip it", () => {
    const request: ComputeLaunchRequest = {
      profile,
      cwd,
      environment: {
        HOME: "/home/user",
        PYTHONPATH: "/attacker/lib",
        CLAUDE_CODE_OAUTH_TOKEN: "secret",
        SCIENT_INTERNAL: "secret",
      },
    };
    const plan = buildLaunchPlan(request, "/app/bridge.py");
    expect(plan.environment).toEqual({
      HOME: "/home/user",
      PYTHONUTF8: "1",
      PYTHONUNBUFFERED: "1",
    });
  });

  it("rejects a working directory that is not absolute and canonical", () => {
    const relative: ComputeLaunchRequest = { profile, cwd: "project", environment: {} };
    expect(() => buildLaunchPlan(relative, "/app/bridge.py")).toThrow("absolute");
    const traversal: ComputeLaunchRequest = { profile, cwd: "/a/../b", environment: {} };
    expect(() => buildLaunchPlan(traversal, "/app/bridge.py")).toThrow("canonical");
  });
});

describe("python fingerprint", () => {
  it("changes when the selected executable contents change at the same path", () => {
    const probe = parseProbeOutput(validProbeOutput);
    const first = computeFingerprint(profile, probe);
    const second = computeFingerprint(profile, {
      ...probe,
      executableMtimeNs: "1724112000000000001",
    });
    expect(second.hash).not.toBe(first.hash);
  });
});

describe("python candidate order", () => {
  const found = [
    {
      executable: "/p/.venv/bin/python",
      source: "project" as const,
      origin: ".venv",
      problem: null,
    },
    { executable: "/usr/bin/python3", source: "path" as const, origin: null, problem: null },
  ];

  it("places a selected managed Python, then the configured one, before discovered runtimes", () => {
    expect(
      pythonCandidates(
        found,
        { executable: "/custom/python", source: "configured", origin: null, problem: null },
        {
          executable: "/managed/python",
          selected: true,
        },
      ).map((candidate) => [candidate.executable, candidate.source]),
    ).toEqual([
      ["/managed/python", "managed"],
      ["/custom/python", "configured"],
      ["/p/.venv/bin/python", "project"],
      ["/usr/bin/python3", "path"],
    ]);
  });

  it("keeps an unselected managed Python last and a configured duplicate under its choice", () => {
    expect(
      pythonCandidates(
        found,
        { executable: "/usr/bin/python3", source: "configured", origin: null, problem: null },
        {
          executable: "/managed/python",
          selected: false,
        },
      ).map((candidate) => [candidate.executable, candidate.source]),
    ).toEqual([
      ["/usr/bin/python3", "configured"],
      ["/p/.venv/bin/python", "project"],
      ["/managed/python", "managed"],
    ]);
  });
});

// Discovery here sees only the configured or managed runtime each test names.
it.layer(Layer.succeed(RuntimeDiscoveryHostReference, fakeDiscoveryHost({})))(
  "python runtime adapter",
  (it) => {
    const fakeSpawnProbe = (stdout: string) => (_executable: string) => Effect.succeed(stdout);

    const fakeFailingProbe = (_executable: string) =>
      Effect.fail(new ComputeRuntimeError({ operation: "discover", message: "Probe failed." }));

    it.effect("keeps a broken project environment first instead of falling through to PATH", () =>
      Effect.gen(function* () {
        const probed: string[] = [];
        const adapter = makePythonRuntimeAdapter((executable) => {
          probed.push(executable);
          return Effect.succeed(
            JSON.stringify({ ...parseProbeOutput(validProbeOutput), executable }),
          );
        }, "/app/bridge.py");
        const profiles = yield* adapter.discover({ projectRoot: "/p", configuredExecutable: null });
        expect(profiles.map((candidate) => [candidate.source, candidate.languageVersion])).toEqual([
          ["project", "unknown"],
          ["path", "unknown"],
        ]);
        expect(probed).toEqual([]);
        const verification = yield* adapter.verify({
          profile: profiles[0]!,
          cwd: "/p",
          environment: {},
        });
        expect(verification.message).toBe(
          "The project environment cannot run. Its Python is missing. Recreate the environment.",
        );
      }).pipe(
        onHost(
          fakeDiscoveryHost({
            files: ["/usr/local/bin/python3"],
            links: { "/p/.venv/bin/python": "/gone/python3" },
          }),
          { PATH: "/usr/local/bin" },
        ),
      ),
    );

    it.effect("keeps checkout provenance and blockers when the user picks a Python", () =>
      Effect.gen(function* () {
        const adapter = makePythonRuntimeAdapter(
          () => Effect.die("unexpected probe"),
          "/bridge.py",
        );
        const inspect = (configuredExecutable: string) =>
          Effect.gen(function* () {
            const profiles = yield* adapter.discover({ projectRoot: "/p", configuredExecutable });
            return yield* chooseRuntime(
              profiles,
              configuredExecutable,
              (profile) =>
                adapter.assess!(profile).pipe(
                  Effect.orDie,
                  Effect.map((verification) => ({ profile, verification })),
                ),
              { chosenForProject: true },
            );
          });
        expect(yield* inspect("/p/.venv/bin/python")).toMatchObject({
          mode: "explicit",
          selected: { profile: { source: "project", origin: ".venv" } },
          problem: null,
        });
        expect(yield* inspect("/p/.conda/bin/python")).toMatchObject({
          mode: "explicit",
          selected: { profile: { source: "project", origin: ".conda" } },
        });
        expect(yield* inspect("/p/worktree/.venv/bin/python")).toMatchObject({
          mode: "explicit",
          selected: { profile: { source: "configured" } },
        });
        expect(yield* inspect("/p/deleted/bin/python")).toMatchObject({
          mode: "explicit",
          selected: null,
          problem: expect.stringContaining("not found"),
        });
        expect(yield* inspect("python")).toMatchObject({
          mode: "explicit",
          selected: { profile: { executable: "/p/.venv/bin/python", source: "project" } },
        });
        expect(yield* inspect("/p/.venv/bin/python3")).toMatchObject({
          mode: "explicit",
          selected: { profile: { source: "project", origin: ".venv" } },
        });
        expect(yield* inspect("python3")).toMatchObject({
          mode: "explicit",
          selected: { profile: { executable: "/p/.venv/bin/python3" } },
        });
      }).pipe(
        onHost(
          fakeDiscoveryHost({
            files: [
              "/system/python3",
              "/p/.venv/bin/python",
              "/p/.conda/bin/python",
              "/p/.conda/conda-meta/history",
              "/p/worktree/.venv/bin/python",
            ],
            text: { "/p/.venv/pyvenv.cfg": "version = 3.12.1\n" },
            links: { "/p/.venv/bin/python3": "/p/.venv/bin/python" },
          }),
          { PATH: "/p/.venv/bin:/system" },
        ),
      ),
    );

    it.effect("retains a selected Windows environment's missing base even with a PATH Python", () =>
      Effect.gen(function* () {
        const adapter = makePythonRuntimeAdapter(
          () => Effect.die("unexpected probe"),
          "/bridge.py",
        );
        const request = {
          projectRoot: "C:\\Study",
          configuredExecutable: "c:\\study\\.venv\\Scripts\\python.exe",
        };
        const profiles = yield* adapter.discover(request);
        expect(profiles[0]).toMatchObject({ source: "project", origin: ".venv" });
        expect(yield* adapter.assess!(profiles[0]!)).toMatchObject({
          readiness: "unusable",
          message: expect.stringContaining("base Python"),
        });
        expect((yield* adapter.listInstallations!(request))[0]).toMatchObject({
          configured: true,
          problem: expect.stringContaining("base Python"),
        });
        const windows = yield* adapter.discover({
          projectRoot: null,
          configuredExecutable: "python",
        });
        expect(windows[0]?.executable).toBe("C:\\Tools\\python.exe");
      }).pipe(
        Effect.provideService(
          RuntimeDiscoveryHostReference,
          fakeDiscoveryHost({
            separator: "\\",
            files: [
              "C:\\Study\\.venv\\Scripts\\python.exe",
              "C:\\Tools\\python.exe",
              "C:\\Tools\\python",
            ],
            text: { "C:\\Study\\.venv\\pyvenv.cfg": "home = C:\\gone\n" },
          }),
        ),
        Effect.provideService(HostProcess.Platform, "win32"),
        Effect.provideService(HostProcess.Environment, { Path: "C:\\Tools" }),
      ),
    );

    it.effect("starts nothing in discovery, and shares one probe for a Run's checks", () =>
      Effect.gen(function* () {
        let calls = 0;
        const adapter = makePythonRuntimeAdapter(
          () =>
            Effect.sync(() => {
              calls += 1;
              return validProbeOutput;
            }),
          "/app/bridge.py",
        );
        const profiles = yield* adapter.discover({
          projectRoot: "/nonexistent",
          configuredExecutable: "/usr/bin/python3",
        });
        const selected = profiles[0]!;
        expect(calls).toBe(0);
        yield* adapter.verify({ profile: selected, cwd: "/project", environment: {} });
        yield* adapter.fingerprintEnvironment(selected);
        expect(calls).toBe(1);
      }).pipe(onHost(fakeDiscoveryHost({ files: ["/usr/bin/python3"] }))),
    );

    it.effect("returns a configured-but-invalid profile without replacing it", () =>
      Effect.gen(function* () {
        const adapter = makePythonRuntimeAdapter(fakeFailingProbe, "/app/bridge.py");
        const profiles = yield* adapter.discover({
          projectRoot: "/nonexistent",
          configuredExecutable: "/bad/python",
        });
        expect(profiles).toHaveLength(1);
        expect(profiles[0]!.source).toBe("configured");
        expect(profiles[0]!.languageVersion).toBe("unknown");
        expect(
          (yield* adapter.verify({ profile: profiles[0]!, cwd: "/project", environment: {} }))
            .message,
        ).toContain("Probe failed.");
      }).pipe(onHost(fakeDiscoveryHost({ files: ["/bad/python"] }))),
    );

    it.effect(
      "keeps an unavailable managed choice first while allowing an explicit existing choice",
      () =>
        Effect.gen(function* () {
          const probed: string[] = [];
          const adapter = makePythonRuntimeAdapter(
            (executable) => {
              probed.push(executable);
              return executable === "/custom/python"
                ? Effect.succeed(
                    JSON.stringify({ ...parseProbeOutput(validProbeOutput), executable }),
                  )
                : fakeFailingProbe(executable);
            },
            "/app/bridge.py",
            {
              managedRuntime: () =>
                Effect.succeed({ executable: "/managed/python", selected: true, available: false }),
            },
          );
          const profiles = yield* adapter.discover({
            projectRoot: null,
            configuredExecutable: "/custom/python",
            refresh: true,
          });
          expect(profiles[0]).toMatchObject({ source: "managed", languageVersion: "unknown" });
          expect(profiles[1]).toMatchObject({ source: "configured", executable: "/custom/python" });
          expect(
            (yield* adapter.verify({ profile: profiles[0]!, cwd: "/project", environment: {} }))
              .readiness,
          ).toBe("unusable");
          expect(probed).not.toContain("/managed/python");
        }),
    );

    it.effect("does not silently choose system Python when managed-state inspection fails", () =>
      Effect.gen(function* () {
        let probed = false;
        const failure = new ComputeRuntimeError({
          operation: "discover",
          message: "Managed root is unsafe.",
        });
        const adapter = makePythonRuntimeAdapter(
          () => {
            probed = true;
            return Effect.succeed(validProbeOutput);
          },
          "/app/bridge.py",
          { managedRuntime: () => Effect.fail(failure) },
        );
        const result = yield* Effect.result(
          adapter.discover({ projectRoot: null, configuredExecutable: null }),
        );
        expect(result).toMatchObject({ _tag: "Failure", failure });
        expect(probed).toBe(false);
      }),
    );

    it.effect("verifies a ready environment", () =>
      Effect.gen(function* () {
        const adapter = makePythonRuntimeAdapter(
          fakeSpawnProbe(validProbeOutput),
          "/app/bridge.py",
        );
        const verification = yield* adapter.verify({
          profile,
          cwd: "/project",
          environment: {},
        });
        expect(verification.readiness).toBe("ready");
        expect(verification.connection).toBe("detected");
        expect(verification.message).toBeNull();
        const reported = JSON.parse(validProbeOutput).packages as Record<string, string | null>;
        expect(verification.packages).toEqual(
          OBSERVED_PYTHON_PACKAGES.map((name) => ({ name, version: reported[name] ?? null })),
        );
      }),
    );

    it.effect("verifies a missing-requirement environment", () =>
      Effect.gen(function* () {
        const adapter = makePythonRuntimeAdapter(
          fakeSpawnProbe(
            JSON.stringify({
              ...JSON.parse(validProbeOutput),
              packages: {
                jupyter_client: null,
                ipykernel: null,
                matplotlib: null,
                numpy: null,
                pandas: null,
                plotly: null,
              },
            }),
          ),
          "/app/bridge.py",
        );
        const verification = yield* adapter.verify({
          profile,
          cwd: "/project",
          environment: {},
        });
        expect(verification.readiness).toBe("missing-requirement");
        expect(verification.connection).toBeUndefined();
        expect(verification.missingRequirements).toContain("jupyter_client");
        expect(verification.message).toBe(
          "Create or select a Python environment that satisfies: jupyter_client, ipykernel. " +
            "Project .venv environments are detected when that project is open. " +
            "Scient's isolated compute bridge does not load packages installed with pip --user.",
        );
      }),
    );

    it.effect("fails rather than dies when a probe cannot be parsed", () =>
      Effect.gen(function* () {
        // A wrapper script, a stray banner, a Python that prints nothing useful.
        // The coordinator starts a session without a fingerprint, but only if it
        // is told in the failure channel -- a defect would take the start down.
        const adapter = makePythonRuntimeAdapter(
          fakeSpawnProbe("not json at all"),
          "/app/bridge.py",
        );
        const error = yield* Effect.flip(adapter.fingerprintEnvironment(profile));
        expect(error.operation).toBe("fingerprint");
        expect(error.message).toContain("malformed");
      }),
    );
  },
);
