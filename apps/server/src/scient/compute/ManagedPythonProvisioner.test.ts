// oxlint-disable effecttsgo/node-builtin-import -- fixture paths verify source and packaged layout.
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";

import { it as effectIt } from "@effect/vitest";
import type { ExecutionProcessPort } from "@scientfactory/execution";
import {
  downloadManagedRuntime,
  makeRuntimeFilesystem,
  materializeManagedRuntimeArtifact,
  type ManagedRuntimeTarget,
} from "@scientfactory/provider-runtime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  MANAGED_PYTHON_UV_VERSION,
  MANAGED_PYTHON_VERSION,
  makeManagedPythonProvisioner,
  managedPythonProvisioningEnvironment,
  managedPythonSpecPathCandidates,
  managedPythonUvArtifactForTarget,
  resolveManagedPythonSpecPath,
  runOwnedProcess,
} from "./ManagedPythonProvisioner.ts";

vi.mock("@scientfactory/provider-runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("@scientfactory/provider-runtime")>();
  return {
    ...original,
    downloadManagedRuntime: vi.fn(),
    materializeManagedRuntimeArtifact: vi.fn(original.materializeManagedRuntimeArtifact),
  };
});

describe("ManagedPythonProvisioner", () => {
  let temporaryRoot: string;

  beforeEach(async () => {
    temporaryRoot = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-python-spec-"));
    vi.mocked(downloadManagedRuntime).mockReset().mockRejectedValue(new Error("Fixture offline"));
  });

  afterEach(async () => {
    await NodeFSP.rm(temporaryRoot, { recursive: true, force: true });
  });

  const cachedInstaller = async (
    processes: ExecutionProcessPort,
    specDirectory = NodePath.join(import.meta.dirname, "managed-python"),
  ) => {
    const computeDir = NodePath.join(temporaryRoot, "compute");
    const versionRoot = NodePath.join(computeDir, "tooling", "uv", MANAGED_PYTHON_UV_VERSION);
    const artifact = managedPythonUvArtifactForTarget({ platform: "darwin", arch: "arm64" });
    const executable = NodePath.join(versionRoot, "darwin-arm64", artifact.executablePath);
    const auxiliaryExecutable = NodePath.join(
      versionRoot,
      "darwin-arm64",
      artifact.auxiliaryExecutablePath,
    );
    const executableFixture = "cached-installer-fixture";
    const auxiliaryFixture = "cached-auxiliary-fixture";
    await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
    await NodeFSP.writeFile(executable, executableFixture);
    await NodeFSP.writeFile(auxiliaryExecutable, auxiliaryFixture);
    const provisioner = makeManagedPythonProvisioner({
      computeDir,
      specDirectory,
      processes,
      spawnProbe: () => Effect.die("The cancelled setup must not reach a Python probe."),
      environment: {},
      platform: "darwin",
      arch: "arm64",
      uvArtifact: {
        ...artifact,
        executableSha256: NodeCrypto.createHash("sha256").update(executableFixture).digest("hex"),
        auxiliaryExecutableSha256: NodeCrypto.createHash("sha256")
          .update(auxiliaryFixture)
          .digest("hex"),
      },
    });
    return {
      executable,
      versionRoot,
      provision: (
        signal: AbortSignal,
        generation = "generation",
        interpreter: {
          freshInterpreter?: boolean;
          interpreterRelativePath?: string | undefined;
        } = {},
      ) =>
        provisioner.provision({
          ...interpreter,
          specDirectory: NodePath.join(import.meta.dirname, "managed-python"),
          targetRoot: NodePath.join(temporaryRoot, generation),
          toolkitIds: [],
          toolkitRevision: "fixture",
          pythonVersion: MANAGED_PYTHON_VERSION,
          provisionerVersion: "fixture",
          signal,
        }),
    };
  };

  // regression: 908a782aac fix(compute): use physical paths for packaged runtimes
  it.each(["app.asar", "server.asar"])(
    "can start the installer when bundled recipes live inside %s",
    async (archiveName) => {
      const archive = NodePath.join(temporaryRoot, archiveName);
      await NodeFSP.writeFile(archive, "An archive is a file, not an OS working directory.");
      const recipeDirectory = NodePath.join(archive, "apps/server/dist/scient-managed-python");
      let checks = 0;
      const fixture = await cachedInstaller(
        {
          start: (input) =>
            Effect.sync(() => {
              if (input.args[0] !== "--version") throw new Error("Fixture reached package work");
              // Ask the OS to launch a harmless process with the production cwd.
              // A mocked spawn would accept an ASAR directory and miss this bug.
              const output = NodeChildProcess.execFileSync(
                process.execPath,
                ["-e", `process.stdout.write('uv ${MANAGED_PYTHON_UV_VERSION}')`],
                { cwd: input.cwd, encoding: "utf8", timeout: 10_000 },
              );
              checks += 1;
              return {
                output: Stream.make({ stream: "stdout" as const, text: output }),
                exitCode: Effect.succeed(0),
                cancel: Effect.void,
              };
            }),
        },
        recipeDirectory,
      );
      await NodeFSP.mkdir(NodePath.join(temporaryRoot, "generation"));
      await expect(fixture.provision(new AbortController().signal)).rejects.toThrow(
        "Fixture reached package work",
      );
      expect(checks).toBe(1);
      expect(downloadManagedRuntime).not.toHaveBeenCalled();
      expect(await NodeFSP.readFile(fixture.executable, "utf8")).toBe("cached-installer-fixture");
    },
  );

  // regression: 908a782aac fix(compute): use physical paths for packaged runtimes
  it.each(["app.asar", "server.asar"])(
    "can finish scientific verification when recipes live inside %s",
    async (archiveName) => {
      const archive = NodePath.join(temporaryRoot, archiveName);
      await NodeFSP.writeFile(archive, "archive");
      let scientificChecks = 0;
      const executable = process.execPath;
      const provisioner = makeManagedPythonProvisioner({
        computeDir: temporaryRoot,
        specDirectory: NodePath.join(archive, "scient-managed-python"),
        environment: {},
        platform: "darwin",
        arch: "arm64",
        spawnProbe: () =>
          Effect.succeed(
            JSON.stringify({
              executable,
              executableRealpath: executable,
              executableMtimeNs: "1",
              implementation: "CPython",
              version: MANAGED_PYTHON_VERSION,
              architecture: "arm64",
              prefix: temporaryRoot,
              base_prefix: temporaryRoot,
              platform: "darwin",
              packages: {
                jupyter_client: "8.6.3",
                ipykernel: "6.30.1",
                matplotlib: "3.10.6",
                nbformat: "5.10.4",
              },
            }),
          ),
        processes: {
          start: (input) =>
            Effect.sync(() => {
              expect(input.args).toEqual(["-I", "-c", expect.stringContaining("import numpy")]);
              NodeChildProcess.execFileSync(process.execPath, ["-e", ""], {
                cwd: input.cwd,
                timeout: 10_000,
              });
              scientificChecks += 1;
              return { output: Stream.empty, exitCode: Effect.succeed(0), cancel: Effect.void };
            }),
        },
      });
      await provisioner.verify({
        executable,
        toolkitIds: [],
        pythonVersion: MANAGED_PYTHON_VERSION,
        signal: new AbortController().signal,
      });
      expect(scientificChecks).toBe(1);
    },
  );

  it.each([0, 3 * 1024 ** 3])(
    "reuses only the private artifact cache and enforces retention at %s bytes",
    async (bytes) => {
      const commands: Parameters<ExecutionProcessPort["start"]>[0][] = [];
      const fixture = await cachedInstaller({
        start: (input) => {
          commands.push(input);
          if (input.args[0] === "python" && input.args[1] === "find")
            return Effect.promise(async () => {
              const interpreter = NodePath.join(
                input.environment!.UV_PYTHON_INSTALL_DIR!,
                "cpython-fixture",
                "bin",
                "python3.14",
              );
              await NodeFSP.mkdir(NodePath.dirname(interpreter), { recursive: true });
              await NodeFSP.writeFile(interpreter, "fixture");
              return {
                output: Stream.make({ stream: "stdout" as const, text: interpreter }),
                exitCode: Effect.succeed(0),
                cancel: Effect.void,
              };
            });
          if (input.args[0] === "sync")
            return Effect.promise(async () => {
              await NodeFSP.mkdir(input.environment!.UV_PROJECT_ENVIRONMENT!, { recursive: true });
              return { output: Stream.empty, exitCode: Effect.succeed(0), cancel: Effect.void };
            });
          const text =
            input.args[0] === "--version"
              ? `uv ${MANAGED_PYTHON_UV_VERSION}`
              : input.args[1] === "size"
                ? String(bytes)
                : "";
          return Effect.succeed({
            output: Stream.make(
              {
                stream: "stderr" as const,
                text: input.args[1] === "size" ? "fixture diagnostic\n" : "",
              },
              { stream: "stdout" as const, text },
            ),
            exitCode: Effect.succeed(0),
            cancel: Effect.void,
          });
        },
      });
      await NodeFSP.mkdir(NodePath.join(temporaryRoot, "generation"));
      await NodeFSP.mkdir(NodePath.join(temporaryRoot, "generation-two"));
      await fixture.provision(new AbortController().signal);
      await fixture.provision(new AbortController().signal, "generation-two");
      const syncs = commands.filter((command) => command.args[0] === "sync");
      expect(syncs).toHaveLength(2);
      const cache = NodePath.join(temporaryRoot, "compute", "cache", "python");
      expect(syncs.map((command) => command.environment?.UV_CACHE_DIR)).toEqual([cache, cache]);
      expect(syncs[0]?.environment?.UV_PROJECT_ENVIRONMENT).not.toEqual(
        syncs[1]?.environment?.UV_PROJECT_ENVIRONMENT,
      );
      expect(syncs[0]?.environment?.UV_PYTHON_INSTALL_DIR).toEqual(
        syncs[1]?.environment?.UV_PYTHON_INSTALL_DIR,
      );
      expect(syncs.every((command) => command.args.includes("clone"))).toBe(true);
      expect(commands.filter((command) => command.args[1] === "clean")).toHaveLength(
        bytes === 0 ? 0 : 4,
      );
      expect((await NodeFSP.stat(cache)).isDirectory()).toBe(true);
      await NodeFSP.mkdir(NodePath.join(temporaryRoot, "repair"));
      const repaired = await fixture.provision(new AbortController().signal, "repair", {
        freshInterpreter: true,
      });
      const repairedStore = commands.findLast((command) => command.args[0] === "sync")!.environment!
        .UV_PYTHON_INSTALL_DIR;
      expect(repairedStore).not.toBe(syncs[0]?.environment?.UV_PYTHON_INSTALL_DIR);
      await NodeFSP.mkdir(NodePath.join(temporaryRoot, "after-repair"));
      await fixture.provision(new AbortController().signal, "after-repair", {
        interpreterRelativePath: repaired.interpreterRelativePath,
      });
      expect(
        commands.findLast((command) => command.args[0] === "sync")!.environment!
          .UV_PYTHON_INSTALL_DIR,
      ).toBe(repairedStore);
    },
  );

  it("rejects a redirected artifact cache without touching its target", async () => {
    const fixture = await cachedInstaller({
      start: () =>
        Effect.succeed({
          output: Stream.make({
            stream: "stdout" as const,
            text: `uv ${MANAGED_PYTHON_UV_VERSION}`,
          }),
          exitCode: Effect.succeed(0),
          cancel: Effect.void,
        }),
    });
    const outside = NodePath.join(temporaryRoot, "user-cache");
    await NodeFSP.mkdir(outside);
    await NodeFSP.writeFile(NodePath.join(outside, "keep"), "user data");
    await NodeFSP.symlink(outside, NodePath.join(temporaryRoot, "compute", "cache"));
    await expect(fixture.provision(new AbortController().signal)).rejects.toThrow("not a link");
    expect(await NodeFSP.readFile(NodePath.join(outside, "keep"), "utf8")).toBe("user data");
  });

  it("rejects a redirected installer cache before inspecting or replacing its target", async () => {
    const computeDir = NodePath.join(temporaryRoot, "compute");
    const outside = NodePath.join(temporaryRoot, "user-tooling");
    await NodeFSP.mkdir(computeDir);
    await NodeFSP.mkdir(outside);
    await NodeFSP.writeFile(NodePath.join(outside, "keep"), "user data");
    await NodeFSP.symlink(outside, NodePath.join(computeDir, "tooling"));
    const provisioner = makeManagedPythonProvisioner({
      computeDir,
      specDirectory: NodePath.join(import.meta.dirname, "managed-python"),
      processes: {
        start: () => Effect.die("A redirected installer cache must fail before execution."),
      },
      spawnProbe: () => Effect.die("A redirected installer cache must fail before probing."),
      environment: {},
      platform: "darwin",
      arch: "arm64",
    });

    await expect(
      provisioner.provision({
        targetRoot: NodePath.join(temporaryRoot, "generation"),
        toolkitIds: [],
        toolkitRevision: "fixture",
        pythonVersion: MANAGED_PYTHON_VERSION,
        provisionerVersion: "fixture",
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("managed installer cache must be an app-owned directory, not a link");
    expect(await NodeFSP.readFile(NodePath.join(outside, "keep"), "utf8")).toBe("user data");
    expect(downloadManagedRuntime).not.toHaveBeenCalled();
  });

  it("keeps the cached installer when setup is already cancelled", async () => {
    const start = vi.fn(() => Effect.die("A cancelled setup must not start a process."));
    const fixture = await cachedInstaller({ start });
    const controller = new AbortController();
    controller.abort();

    await expect(fixture.provision(controller.signal)).rejects.toBeDefined();
    expect(await NodeFSP.readFile(fixture.executable, "utf8")).toBe("cached-installer-fixture");
    expect(await NodeFSP.readdir(fixture.versionRoot)).toEqual(["darwin-arm64"]);
    expect(start).not.toHaveBeenCalled();
    expect(downloadManagedRuntime).not.toHaveBeenCalled();
  });

  it("cancels an in-flight installer check without discarding its cache or retrying", async () => {
    const checking = Promise.withResolvers<void>();
    let cancellations = 0;
    const fixture = await cachedInstaller({
      start: () =>
        Effect.succeed({
          output: Stream.empty,
          exitCode: Effect.sync(() => checking.resolve()).pipe(Effect.andThen(Effect.never)),
          cancel: Effect.sync(() => {
            cancellations += 1;
          }),
        }),
    });
    const controller = new AbortController();
    const outcome = fixture.provision(controller.signal).then(
      () => "unexpected success",
      () => "cancelled",
    );
    await checking.promise;
    controller.abort();

    expect(await outcome).toBe("cancelled");
    expect(cancellations).toBe(1);
    expect(await NodeFSP.readFile(fixture.executable, "utf8")).toBe("cached-installer-fixture");
    expect(await NodeFSP.readdir(fixture.versionRoot)).toEqual(["darwin-arm64"]);
    expect(downloadManagedRuntime).not.toHaveBeenCalled();
  });

  it("still discards a mismatched installer and cleans staging when replacement is offline", async () => {
    const fixture = await cachedInstaller({
      start: () =>
        Effect.succeed({
          output: Stream.make({ stream: "stdout" as const, text: "uv 0.0.0" }),
          exitCode: Effect.succeed(0),
          cancel: Effect.void,
        }),
    });

    await expect(fixture.provision(new AbortController().signal)).rejects.toThrow(
      "Fixture offline",
    );
    await expect(NodeFSP.stat(fixture.executable)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await NodeFSP.readdir(fixture.versionRoot)).toEqual([]);
    expect(downloadManagedRuntime).toHaveBeenCalledTimes(1);
  });

  // Windows refuses to move a folder while a file in it is open, as antivirus keeps an installer
  // that just ran open for a moment.
  it("publishes a downloaded installer once Windows lets go of it", async () => {
    const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
    const artifact = managedPythonUvArtifactForTarget({ platform: "win32", arch: "x64" });
    vi.mocked(downloadManagedRuntime).mockImplementation(async ({ destination }) => {
      await NodeFSP.writeFile(destination, "archive");
      return undefined as never;
    });
    vi.mocked(materializeManagedRuntimeArtifact).mockImplementationOnce(async ({ destination }) => {
      const executable = NodePath.join(destination, artifact.executablePath);
      await NodeFSP.mkdir(NodePath.dirname(executable), { recursive: true });
      await NodeFSP.writeFile(executable, "uv");
      await NodeFSP.writeFile(NodePath.join(destination, artifact.auxiliaryExecutablePath), "uvx");
      return executable;
    });
    let refusals = 0;
    const provisioner = makeManagedPythonProvisioner({
      computeDir: NodePath.join(temporaryRoot, "compute"),
      specDirectory: temporaryRoot,
      processes: {
        start: () =>
          Effect.succeed({
            output: Stream.make({
              stream: "stdout" as const,
              text: `uv ${MANAGED_PYTHON_UV_VERSION}`,
            }),
            exitCode: Effect.succeed(0),
            cancel: Effect.void,
          }),
      },
      spawnProbe: () => Effect.die("Fetching the installer must not reach a Python probe."),
      environment: {},
      platform: "win32",
      arch: "x64",
      uvArtifact: {
        ...artifact,
        sha256: digest("archive"),
        executableSha256: digest("uv"),
        auxiliaryExecutableSha256: digest("uvx"),
      },
      filesystem: makeRuntimeFilesystem({
        platform: "win32",
        sleep: () => Promise.resolve(),
        rename: async (from, to) => {
          if (refusals++ === 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
          await NodeFSP.rename(from, to);
        },
      }),
    });

    const executable = await provisioner.ensureUv(new AbortController().signal);

    expect(await NodeFSP.readFile(executable, "utf8")).toBe("uv");
    expect(refusals).toBe(2);
  });

  it("discards a cached installer whose payload no longer matches its pinned checksum", async () => {
    const fixture = await cachedInstaller({
      start: () => Effect.die("A corrupt payload must be rejected before it can execute."),
    });
    await NodeFSP.writeFile(fixture.executable, "tampered-installer");

    await expect(fixture.provision(new AbortController().signal)).rejects.toThrow(
      "Fixture offline",
    );
    await expect(NodeFSP.stat(fixture.executable)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await NodeFSP.readdir(fixture.versionRoot)).toEqual([]);
    expect(downloadManagedRuntime).toHaveBeenCalledTimes(1);
  });

  effectIt.effect("reports both the error a failed setup printed first and its last lines", () =>
    Effect.gen(function* () {
      // Julia prints the reason, then a stack trace longer than the output Scient keeps.
      const reason = "ERROR: RequestError: Operation timed out while requesting pkg.julialang.org";
      const frames = Array.from(
        { length: 2_000 },
        (_, index) => `  [${String(index)}] download_registries(io::IOContext{IO}, regs::Vector)\n`,
      );
      const processes: ExecutionProcessPort = {
        start: () =>
          Effect.succeed({
            output: Stream.fromIterable(
              [`${reason}\nStacktrace:\n`, ...frames, "  [2000] exec_options(o)\n"].map((text) => ({
                stream: "stderr" as const,
                text,
              })),
            ),
            exitCode: Effect.succeed(1),
            cancel: Effect.void,
          }),
      };

      const error = yield* Effect.flip(
        runOwnedProcess(processes, {
          runId: "setup",
          executable: "julia",
          args: [],
          cwd: temporaryRoot,
          environment: {},
        }),
      );

      expect(error.message).toMatch(/^julia exited with code 1: ERROR: RequestError: /u);
      expect(error.message).toContain(reason);
      expect(error.message).toMatch(/\[2000\] exec_options\(o\)$/u);
      expect(error.message.length).toBeLessThan(3_700);
    }),
  );

  effectIt.effect("reports a short failed setup's whole output", () =>
    Effect.gen(function* () {
      const output =
        "error: No solution found when resolving dependencies:\n  numpy>=9 is unavailable\n";
      const processes: ExecutionProcessPort = {
        start: () =>
          Effect.succeed({
            output: Stream.make({ stream: "stderr" as const, text: output }),
            exitCode: Effect.succeed(2),
            cancel: Effect.void,
          }),
      };

      const error = yield* Effect.flip(
        runOwnedProcess(processes, {
          runId: "setup",
          executable: "uv",
          args: [],
          cwd: temporaryRoot,
          environment: {},
        }),
      );

      expect(error.message).toBe(`uv exited with code 2: ${output.trim()}`);
    }),
  );

  it("maps every reviewed platform target to a pinned bounded artifact", () => {
    const targets: ReadonlyArray<ManagedRuntimeTarget> = [
      { platform: "darwin", arch: "arm64" },
      { platform: "darwin", arch: "x64" },
      { platform: "linux", arch: "arm64", libc: "glibc" },
      { platform: "linux", arch: "x64", libc: "glibc" },
      { platform: "linux", arch: "arm64", libc: "musl" },
      { platform: "linux", arch: "x64", libc: "musl" },
      { platform: "win32", arch: "arm64" },
      { platform: "win32", arch: "x64" },
    ];

    for (const target of targets) {
      const artifact = managedPythonUvArtifactForTarget(target);
      expect(artifact.size).toBeGreaterThan(1_000_000);
      expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(artifact.executableSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(artifact.auxiliaryExecutableSha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(artifact.executablePath).toContain("uv");
      expect(artifact.auxiliaryExecutablePath).toContain("uvx");
    }
    for (const arch of ["arm64", "x64"] as const) {
      expect(managedPythonUvArtifactForTarget({ platform: "win32", arch })).toMatchObject({
        executablePath: "uv.exe",
        auxiliaryExecutablePath: "uvx.exe",
      });
    }
    expect(() => managedPythonUvArtifactForTarget({ platform: "linux", arch: "x64" })).toThrow(
      "Scientific Python is not available",
    );
  });

  it("strips ambient package-manager authority and scopes every uv path", () => {
    const environment = managedPythonProvisioningEnvironment(
      {
        PATH: "/usr/bin",
        HTTPS_PROXY: "https://proxy.example",
        UV_INDEX_URL: "https://unreviewed.example",
        PIP_CONFIG_FILE: "/tmp/pip.conf",
        POETRY_HOME: "/tmp/poetry",
        PYENV_ROOT: "/tmp/pyenv",
        CONDA_PREFIX: "/tmp/conda",
        VIRTUAL_ENV: "/tmp/venv",
      },
      { targetRoot: "/private/generation", projectRoot: "/private/generation/project" },
    );

    expect(environment).toMatchObject({
      PATH: "/usr/bin",
      HTTPS_PROXY: "https://proxy.example",
      UV_CACHE_DIR: NodePath.join("/private/generation", ".cache"),
      UV_PROJECT: "/private/generation/project",
      UV_PROJECT_ENVIRONMENT: NodePath.join("/private/generation", "environment"),
      UV_PYTHON_INSTALL_DIR: NodePath.join("/private/generation", "python"),
    });
    for (const key of [
      "UV_INDEX_URL",
      "PIP_CONFIG_FILE",
      "POETRY_HOME",
      "PYENV_ROOT",
      "CONDA_PREFIX",
      "VIRTUAL_ENV",
    ]) {
      expect(environment[key]).toBeUndefined();
    }
  });

  it("resolves source and packaged specifications without guessing another path", async () => {
    const [source, packaged] = managedPythonSpecPathCandidates(temporaryRoot);
    expect(source).toBe(NodePath.join(temporaryRoot, "managed-python"));
    expect(packaged).toBe(NodePath.join(temporaryRoot, "scient-managed-python"));
    if (source === undefined || packaged === undefined) throw new Error("Missing candidates.");

    await NodeFSP.mkdir(packaged, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(packaged, "pyproject.toml"), "project");
    await NodeFSP.writeFile(NodePath.join(packaged, "uv.lock"), "lock");
    expect(await resolveManagedPythonSpecPath(temporaryRoot)).toBe(packaged);

    await NodeFSP.mkdir(source, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(source, "pyproject.toml"), "project");
    await NodeFSP.writeFile(NodePath.join(source, "uv.lock"), "lock");
    expect(await resolveManagedPythonSpecPath(temporaryRoot)).toBe(source);
  });

  it("does not treat Scientific Python specs as the MATLAB connection helper", async () => {
    const [source, packaged] = managedPythonSpecPathCandidates(temporaryRoot);
    if (source === undefined || packaged === undefined) throw new Error("Missing candidates.");
    await NodeFSP.mkdir(packaged, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(packaged, "pyproject.toml"), "project");
    await NodeFSP.writeFile(NodePath.join(packaged, "uv.lock"), "lock");
    await expect(resolveManagedPythonSpecPath(temporaryRoot, "matlab-connection")).rejects.toThrow(
      /MATLAB connection helper specification/,
    );

    const helper = NodePath.join(packaged, "matlab-connection");
    await NodeFSP.mkdir(helper, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(helper, "pyproject.toml"), "helper-project");
    await NodeFSP.writeFile(NodePath.join(helper, "uv.lock"), "helper-lock");
    expect(await resolveManagedPythonSpecPath(temporaryRoot, "matlab-connection")).toBe(helper);
    expect(await resolveManagedPythonSpecPath(temporaryRoot)).toBe(packaged);
  });
});
