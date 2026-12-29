// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- This opt-in test validates native release assets at the reviewed network boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

import * as ServerConfig from "../../config.ts";
import * as ProcessRunner from "../../processRunner.ts";
import { buildLatexInvocation, latexEngineEnvironment } from "./latexCommand.ts";
import {
  LatexToolchain,
  latexDriverBinDirectory,
  make as makeLatexToolchain,
} from "./LatexToolchain.ts";
import { LatexArchiveUnpacker, make as makeLatexArchiveUnpacker } from "./LatexArchiveUnpacker.ts";
import { resolveTinyTexAsset, type TinyTexAsset } from "./tinytexManifest.ts";
import {
  LatexTexDirectory,
  isTexSafePath,
  latexTexDirectory,
  make as makeLatexTexDirectory,
} from "./latexTexDirectory.ts";
import {
  encodeManagedLatexInstallRecord,
  managedLatexInstallRoot,
  managedLatexPaths,
} from "./managedLatexInstall.ts";
import { parseSyncTexForwardLocation, parseSyncTexInverseLocations } from "./syncTexOutput.ts";
import {
  compilesNestedRootFromFragment,
  followsInputsInAnotherProject,
  popplerHas,
  rebuildsEditedSource,
} from "./latexRealEngine.testkit.ts";

const RUN_ASSET_SMOKE = process.env.SCIENT_TINYTEX_ASSET_SMOKE === "1";
const SYNCTEX_RUNTIME = process.env.SCIENT_SYNCTEX_RUNTIME;
// Set on one leg: the build service's nested-root and edit/rebuild scenarios against the payload
// just verified, which no other lane has.
const RUN_REAL_ENGINE = process.env.SCIENT_LATEX_REAL_ENGINE_QUALIFICATION === "1";
const SYSTEM_ROOT = process.env.SystemRoot ?? "C:\\Windows";
const PROGRAM_DATA = process.env.ProgramData ?? "C:\\ProgramData";
const SMOKE_TIMEOUT_MS = 15 * 60 * 1_000;
// oxlint-disable-next-line t3code/no-global-process-runtime -- native runner selection happens at collection time, before an Effect runtime exists.
const HOST_PLATFORM = NodeOS.platform();
// oxlint-disable-next-line t3code/no-global-process-runtime -- native runner selection happens at collection time, before an Effect runtime exists.
const HOST_ARCHITECTURE = NodeOS.arch();

interface DownloadedAsset {
  readonly archivePath: string;
  readonly asset: TinyTexAsset;
}

interface NativeAsset {
  readonly executable: string;
  readonly binDirectory: string;
  readonly workspace: string;
}

/**
 * The real toolchain probe over exactly the environment given, with an empty
 * state directory so no managed install can answer instead.
 */
const probeRealToolchain = (
  environment: NodeJS.ProcessEnv,
  stateDirectory: string,
  config: Layer.Layer<
    ServerConfig.ServerConfig,
    PlatformError.PlatformError
  > = ServerConfig.layerTest(stateDirectory, stateDirectory).pipe(
    Layer.provide(NodeServices.layer),
  ),
) =>
  LatexToolchain.use((toolchain) => toolchain.probe(true)).pipe(
    Effect.provide(
      Layer.effect(LatexToolchain, makeLatexToolchain).pipe(
        Layer.provide(ProcessRunner.layer),
        Layer.provide(config),
        Layer.provide(Layer.succeed(HostProcess.Environment, environment)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

/**
 * This host's environment with PATH replaced and every default install
 * folder pointed somewhere empty, so a TeX the runner happens to have cannot
 * answer in place of the one under test.
 */
function isolatedEnvironment(pathFolders: ReadonlyArray<string>, empty: string): NodeJS.ProcessEnv {
  const kept = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !["PATH", "LOCALAPPDATA", "PROGRAMFILES", "SYSTEMDRIVE"].includes(key.toUpperCase()),
    ),
  );
  return {
    ...kept,
    [HOST_PLATFORM === "win32" ? "Path" : "PATH"]: pathFolders.join(NodePath.delimiter),
    LOCALAPPDATA: empty,
    ProgramFiles: empty,
  };
}

/**
 * Spawning by bare name on POSIX reads this process's own PATH, so a scenario
 * holds it for exactly as long as it runs.
 */
function replaceProcessPath(pathValue: string | undefined): string | undefined {
  const inherited = process.env.PATH;
  if (pathValue === undefined) delete process.env.PATH;
  else process.env.PATH = pathValue;
  return inherited;
}

const withProcessPath = <A, E, R>(pathValue: string, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => replaceProcessPath(pathValue)),
    () => effect,
    (inherited) =>
      Effect.sync(() => {
        replaceProcessPath(inherited);
      }),
  );

/**
 * A `latexmk` and a `pdflatex` that exist but fail, as MiKTeX's do without
 * Perl. On Windows a renamed `where.exe` rejects `-v` with a real executable's
 * own error; elsewhere a shell script says so.
 */
async function writeBrokenEngine(directory: string, name: string): Promise<string> {
  if (HOST_PLATFORM === "win32") {
    const target = NodePath.join(directory, `${name}.exe`);
    await NodeFSP.copyFile(NodePath.join(SYSTEM_ROOT, "System32", "where.exe"), target);
    return target;
  }
  const target = NodePath.join(directory, name);
  await NodeFSP.writeFile(target, `#!/bin/sh\necho "${name}: needs perl" >&2\nexit 1\n`);
  await NodeFSP.chmod(target, 0o755);
  return target;
}

/**
 * Downloads the exact manifest pin, expands it using the same host `tar` the
 * app uses, starts its real `latexmk`, and proves SyncTeX navigation over its
 * output. `null` where this host has nothing pinned.
 */
async function downloadPinnedAsset(temporaryRoot: string): Promise<DownloadedAsset | null> {
  const lookup = resolveTinyTexAsset(HOST_PLATFORM, HOST_ARCHITECTURE);
  expect(lookup.supported, `No asset is pinned for ${HOST_PLATFORM}-${HOST_ARCHITECTURE}`).toBe(
    true,
  );
  if (!lookup.supported) return null;
  expect(SYNCTEX_RUNTIME, "SCIENT_SYNCTEX_RUNTIME must name the bundled helper").toBeTruthy();
  if (!SYNCTEX_RUNTIME) return null;
  expect(NodeFS.existsSync(SYNCTEX_RUNTIME)).toBe(true);

  const archivePath = NodePath.join(temporaryRoot, lookup.asset.fileName);
  const response = await fetch(lookup.asset.url);
  expect(response.ok).toBe(true);
  expect(response.body).not.toBeNull();
  if (response.body === null) return null;

  const archive = await NodeFSP.open(archivePath, "wx");
  const digest = NodeCrypto.createHash("sha256");
  let bytes = 0;
  try {
    for await (const chunk of response.body) {
      const owned = Buffer.from(chunk);
      bytes += owned.byteLength;
      digest.update(owned);
      await archive.write(owned);
    }
  } finally {
    await archive.close();
  }
  expect(bytes).toBe(lookup.asset.sizeBytes);
  expect(digest.digest("hex")).toBe(lookup.asset.sha256);
  return { archivePath, asset: lookup.asset };
}

/**
 * Expands the download with the same host `tar` the app tries first, starts
 * its real `latexmk`, and proves SyncTeX navigation over its output.
 */
async function verifyNativeAsset(
  temporaryRoot: string,
  downloaded: DownloadedAsset,
): Promise<NativeAsset | null> {
  const { archivePath, asset } = downloaded;
  const syncTexRuntime = SYNCTEX_RUNTIME;
  if (!syncTexRuntime) return null;
  const payloadPath = NodePath.join(temporaryRoot, "payload");
  await NodeFSP.mkdir(payloadPath, { recursive: true });
  const tarCommand =
    HOST_PLATFORM === "win32" ? NodePath.join(SYSTEM_ROOT, "System32", "tar.exe") : "tar";
  const unpacked = NodeChildProcess.spawnSync(
    tarCommand,
    ["-x", "-f", archivePath, "-C", payloadPath],
    { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 10 * 60 * 1_000 },
  );
  expect(unpacked.error).toBeUndefined();
  expect(unpacked.status, unpacked.stderr || unpacked.stdout).toBe(0);

  const executable = NodePath.join(payloadPath, asset.executableRelativePath);
  expect(NodeFS.existsSync(executable)).toBe(true);
  if (HOST_PLATFORM !== "win32") await NodeFSP.chmod(executable, 0o755);
  const binDirectory = NodePath.dirname(executable);
  const engineEnvironment = {
    ...process.env,
    PATH: `${binDirectory}${NodePath.delimiter}${process.env.PATH ?? ""}`,
  };
  const started = NodeChildProcess.spawnSync(executable, ["-v"], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    timeout: 30_000,
    env: engineEnvironment,
  });
  expect(started.error).toBeUndefined();
  expect(started.status, started.stderr || started.stdout).toBe(0);
  expect(`${started.stdout}\n${started.stderr}`).toMatch(/latexmk/iu);

  // Prove the exact navigation arrangement used by LatexSyncTex: the
  // immutable PDF is not copied, while an existing same-stem marker lets
  // `synctex` discover the retained index through `-d`.
  const workspace = NodePath.join(temporaryRoot, "workspace");
  const outputDirectory = NodePath.join(temporaryRoot, "output");
  const navigationDirectory = NodePath.join(temporaryRoot, "navigation");
  await NodeFSP.mkdir(workspace, { recursive: true });
  await NodeFSP.mkdir(outputDirectory, { recursive: true });
  await NodeFSP.mkdir(navigationDirectory, { recursive: true });
  const sourcePath = NodePath.join(workspace, "main.tex");
  const chapterDirectory = NodePath.join(workspace, "chapters");
  const bodyPath = NodePath.join(chapterDirectory, "body.tex");
  await NodeFSP.mkdir(chapterDirectory, { recursive: true });
  await NodeFSP.writeFile(
    sourcePath,
    [
      "\\documentclass[letterpaper]{article}",
      "\\pagestyle{empty}",
      "\\setlength{\\parindent}{0pt}",
      "\\begin{document}",
      "Root marker for native inverse navigation.\\par",
      "\\input{chapters/body}\\par",
      "\\end{document}",
      "",
    ].join("\n"),
  );
  await NodeFSP.writeFile(
    bodyPath,
    "Chapter marker for native inverse navigation.\n\nHello Scient.\n",
  );
  const compiled = NodeChildProcess.spawnSync(
    executable,
    [
      "-pdf",
      "-synctex=1",
      "-interaction=nonstopmode",
      `-outdir=${outputDirectory}`,
      NodePath.basename(sourcePath),
    ],
    {
      cwd: workspace,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 2 * 60_000,
      env: engineEnvironment,
    },
  );
  expect(compiled.error).toBeUndefined();
  expect(compiled.status, compiled.stderr || compiled.stdout).toBe(0);
  const producedIndex = NodeFS.existsSync(NodePath.join(outputDirectory, "main.synctex.gz"))
    ? NodePath.join(outputDirectory, "main.synctex.gz")
    : NodePath.join(outputDirectory, "main.synctex");
  expect(NodeFS.existsSync(producedIndex)).toBe(true);
  const retainedIndex = NodePath.join(
    navigationDirectory,
    `main.synctex${producedIndex.endsWith(".gz") ? ".gz" : ""}`,
  );
  await NodeFSP.copyFile(producedIndex, retainedIndex);
  const outputMarker = NodePath.join(navigationDirectory, "main.pdf");
  await NodeFSP.writeFile(outputMarker, new Uint8Array());

  const forward = NodeChildProcess.spawnSync(
    syncTexRuntime,
    ["view", "-i", `3:0:${bodyPath}`, "-o", outputMarker, "-d", navigationDirectory],
    { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 30_000, env: engineEnvironment },
  );
  expect(forward.error).toBeUndefined();
  expect(forward.status, forward.stderr || forward.stdout).toBe(0);
  expect(forward.stdout).toMatch(/SyncTeX result begin/iu);
  const forwardLocation = parseSyncTexForwardLocation(forward.stdout);
  expect(forwardLocation).not.toBeNull();
  if (forwardLocation === null) return null;

  const inverseAt = (page: number, x: number, y: number) => {
    const inverse = NodeChildProcess.spawnSync(
      syncTexRuntime,
      ["edit", "-o", `${page}:${x}:${y}:${outputMarker}`, "-d", navigationDirectory],
      { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 30_000, env: engineEnvironment },
    );
    expect(inverse.error).toBeUndefined();
    expect(inverse.status, inverse.stderr || inverse.stdout).toBe(0);
    return parseSyncTexInverseLocations(inverse.stdout);
  };
  expect(
    inverseAt(forwardLocation.page, forwardLocation.x, forwardLocation.y).some(
      (location) => /chapters[\\/]body\.tex$/iu.test(location.input) && location.line >= 1,
    ),
  ).toBe(true);
  // Along the left edge near the boundary between the two paragraphs, a
  // hit can return both input nodes. The unpatched CLI repeats the first path.
  expect(
    [152, 150, 154, 142].some((y) => {
      const files = new Set(inverseAt(1, 135, y).map(({ input }) => input.split(/[\\/]/u).at(-1)));
      return files.has("main.tex") && files.has("body.tex");
    }),
  ).toBe(true);
  return { executable, binDirectory, workspace };
}

/**
 * A broken `latexmk` and `pdflatex` first on PATH, the unpacked TinyTeX
 * second: the real probe must pass over the broken pair and name it when
 * nothing else is there, and a compile in the build's environment must reach
 * TinyTeX's `pdflatex`, not the broken one ahead of it on PATH.
 */
const brokenFirstOnPath = (temporaryRoot: string, native: NativeAsset) =>
  Effect.gen(function* () {
    const brokenDirectory = NodePath.join(temporaryRoot, "broken-first");
    const empty = NodePath.join(temporaryRoot, "no-default-installs");
    yield* Effect.promise(() => NodeFSP.mkdir(brokenDirectory, { recursive: true }));
    yield* Effect.promise(() => NodeFSP.mkdir(empty, { recursive: true }));
    const brokenLatexmk = yield* Effect.promise(() =>
      writeBrokenEngine(brokenDirectory, "latexmk"),
    );
    yield* Effect.promise(() => writeBrokenEngine(brokenDirectory, "pdflatex"));
    const systemFolders =
      HOST_PLATFORM === "win32"
        ? [NodePath.join(SYSTEM_ROOT, "System32"), SYSTEM_ROOT]
        : ["/usr/bin", "/bin"];

    const onlyBroken = [brokenDirectory];
    const unusable = yield* withProcessPath(
      onlyBroken.join(NodePath.delimiter),
      probeRealToolchain(
        isolatedEnvironment(onlyBroken, empty),
        NodePath.join(temporaryRoot, "state-a"),
      ),
    );
    expect(unusable.kind).toBeNull();
    expect(unusable.unusable?.[0]?.executable.toLowerCase()).toBe(brokenLatexmk.toLowerCase());
    expect(unusable.unusable?.[0]?.reason.length ?? 0).toBeGreaterThan(0);

    const brokenThenTinyTex = [brokenDirectory, native.binDirectory, ...systemFolders];
    const environment = isolatedEnvironment(brokenThenTinyTex, empty);
    const found = yield* withProcessPath(
      brokenThenTinyTex.join(NodePath.delimiter),
      probeRealToolchain(environment, NodePath.join(temporaryRoot, "state-b")),
    );
    expect(found.kind).toBe("latexmk");
    expect(found.source).toBe("system");
    expect(found.executable?.toLowerCase()).toBe(native.executable.toLowerCase());
    expect(found.compilers.find((entry) => entry.compiler === "pdflatex")?.available).toBe(true);

    const fallbackOutput = NodePath.join(temporaryRoot, "fallback-output");
    yield* Effect.promise(() => NodeFSP.mkdir(fallbackOutput, { recursive: true }));
    const compiled = NodeChildProcess.spawnSync(
      found.executable ?? native.executable,
      ["-pdf", "-interaction=nonstopmode", `-outdir=${fallbackOutput}`, "main.tex"],
      {
        cwd: native.workspace,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 2 * 60_000,
        env: {
          ...environment,
          ...latexEngineEnvironment({
            base: {},
            hostEnvironment: environment,
            binDirectory: latexDriverBinDirectory(found, NodePath),
            pathDelimiter: NodePath.delimiter,
          }),
        },
      },
    );
    expect(compiled.error).toBeUndefined();
    expect(compiled.status, compiled.stderr || compiled.stdout).toBe(0);
    expect(NodeFS.existsSync(NodePath.join(fallbackOutput, "main.pdf"))).toBe(true);
  });

/**
 * Windows 10's bsdtar cannot decode this bundle. With the system tar out of
 * reach, the real unpacker must hand the verified download to its own 7-Zip
 * extractor and still leave an engine that starts.
 */
const selfExtractWithoutSystemTar = (temporaryRoot: string, native: DownloadedAsset) =>
  Effect.gen(function* () {
    // A profile path can have spaces, which the extractor's argument must
    // survive. Not non-ASCII letters: TeX Live itself (runscript.dll, then
    // kpathsea) cannot start from such a folder, however it was unpacked.
    const destination = NodePath.join(temporaryRoot, "self extracted");
    yield* Effect.promise(() => NodeFSP.mkdir(destination, { recursive: true }));
    yield* LatexArchiveUnpacker.use((unpacker) =>
      unpacker.unpack({
        archivePath: native.archivePath,
        destination,
        archive: native.asset.archive,
      }),
    ).pipe(
      Effect.provide(
        Layer.effect(LatexArchiveUnpacker, makeLatexArchiveUnpacker).pipe(
          Layer.provide(ProcessRunner.layer),
          Layer.provide(
            Layer.succeed(HostProcess.Environment, {
              ...process.env,
              SystemRoot: NodePath.join(temporaryRoot, "no-system-tar"),
            }),
          ),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    const engine = NodePath.join(destination, native.asset.executableRelativePath);
    expect(NodeFS.existsSync(engine)).toBe(true);
    const environment = isolatedEnvironment(
      [NodePath.dirname(engine), NodePath.join(SYSTEM_ROOT, "System32")],
      NodePath.join(temporaryRoot, "no-default-installs"),
    );
    const started = NodeChildProcess.spawnSync(engine, ["-v"], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
      env: environment,
    });
    expect(started.error).toBeUndefined();
    expect(started.status, started.stderr || started.stdout).toBe(0);
  });

/**
 * Windows qualification needs a real private ASCII ProgramData TeX root and Hebrew document paths,
 * using production invocation. Merely discovering an installed binary cannot prove those paths
 * compile PDFs.
 */
const nonAsciiProfile = (temporaryRoot: string, downloaded: DownloadedAsset) =>
  Effect.gen(function* () {
    const profile = NodePath.join(temporaryRoot, "יעקב ü");
    const stateDirectory = NodePath.join(profile, "userdata");
    const relocated = Layer.effect(LatexTexDirectory, makeLatexTexDirectory).pipe(
      Layer.provideMerge(ServerConfig.layerTest(stateDirectory, stateDirectory)),
      Layer.provide(ProcessRunner.layer),
      Layer.provide(Layer.succeed(HostProcess.Environment, { ...process.env })),
      Layer.provide(NodeServices.layer),
    );
    const texDirectory = yield* latexTexDirectory.pipe(Effect.provide(relocated));
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => NodeFSP.rm(texDirectory, { recursive: true, force: true })),
    );
    expect(NodePath.dirname(texDirectory).toLowerCase()).toBe(PROGRAM_DATA.toLowerCase());
    expect(isTexSafePath(texDirectory)).toBe(true);
    const acl = NodeChildProcess.spawnSync(
      NodePath.join(SYSTEM_ROOT, "System32", "icacls.exe"),
      [texDirectory],
      { encoding: "utf8" },
    );
    expect(acl.status, acl.stderr).toBe(0);
    const grants = acl.stdout
      .replace(texDirectory, "")
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.includes(":("));
    expect(grants, acl.stdout).toHaveLength(3);
    expect(acl.stdout).toMatch(/NT AUTHORITY\\SYSTEM:\(OI\)\(CI\)\(F\)/u);
    expect(acl.stdout).toMatch(/BUILTIN\\Administrators:\(OI\)\(CI\)\(F\)/u);
    expect(acl.stdout).not.toMatch(/\b(Users|Everyone|Authenticated Users):/u);

    // Installed where the managed installer would place it, and recorded the
    // same way, so the probe below has to find it through the relocated state.
    const paths = managedLatexPaths({ latexDir: texDirectory, join: NodePath.join });
    const installRoot = managedLatexInstallRoot({
      managedRoot: paths.managedRoot,
      version: "smoke",
      unique: "0000",
      join: NodePath.join,
    });
    yield* Effect.promise(() => NodeFSP.mkdir(installRoot, { recursive: true }));
    yield* LatexArchiveUnpacker.use((unpacker) =>
      unpacker.unpack({
        archivePath: downloaded.archivePath,
        destination: installRoot,
        archive: downloaded.asset.archive,
      }),
    ).pipe(
      Effect.provide(
        Layer.effect(LatexArchiveUnpacker, makeLatexArchiveUnpacker).pipe(
          Layer.provide(ProcessRunner.layer),
          Layer.provide(Layer.succeed(HostProcess.Environment, { ...process.env })),
          Layer.provide(NodeServices.layer),
        ),
      ),
    );
    const record = yield* encodeManagedLatexInstallRecord({
      schemaVersion: 1,
      version: "smoke",
      installedAtEpochMs: 0,
      root: installRoot,
    });
    yield* Effect.promise(() => NodeFSP.writeFile(paths.statePath, record));

    const systemFolders = [NodePath.join(SYSTEM_ROOT, "System32"), SYSTEM_ROOT];
    const environment = isolatedEnvironment(
      systemFolders,
      NodePath.join(temporaryRoot, "no-default-installs"),
    );
    const found = yield* withProcessPath(
      systemFolders.join(NodePath.delimiter),
      probeRealToolchain(environment, stateDirectory, relocated),
    );
    expect(found.kind).toBe("latexmk");
    expect(found.source).toBe("scient-managed");
    expect(found.executable?.toLowerCase().startsWith(texDirectory.toLowerCase())).toBe(true);
    const executable = found.executable ?? "";

    for (const [folder, rootFileName] of [
      ["מאמר", "main.tex"],
      ["מאמר", "מאמר.tex"],
    ] as const) {
      const documentDirectory = NodePath.join(profile, "Documents", folder);
      yield* Effect.promise(() => NodeFSP.mkdir(documentDirectory, { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(documentDirectory, rootFileName),
          "\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}\n",
        ),
      );
      const workDirectory = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(texDirectory, "builds-")),
      );
      const invocation = buildLatexInvocation({
        toolchain: { kind: "latexmk", executable, version: found.version ?? "unknown" },
        engine: "pdflatex",
        rootFileName,
        workDirectory,
        windows: true,
        relativeWorkDirectory: NodePath.relative(documentDirectory, workDirectory) || ".",
        forceReprocess: true,
      });
      if (invocation.inputWrapper !== undefined) {
        yield* Effect.promise(() =>
          NodeFSP.writeFile(
            invocation.inputWrapper?.path ?? "",
            invocation.inputWrapper?.contents ?? "",
          ),
        );
      }
      const compiled = NodeChildProcess.spawnSync(invocation.command, invocation.args, {
        cwd: documentDirectory,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 2 * 60_000,
        env: {
          ...environment,
          ...latexEngineEnvironment({
            base: {},
            hostEnvironment: environment,
            binDirectory: NodePath.dirname(executable),
            pathDelimiter: NodePath.delimiter,
          }),
        },
      });
      expect(compiled.error).toBeUndefined();
      expect(compiled.status, compiled.stderr || compiled.stdout).toBe(0);
      expect(NodeFS.existsSync(invocation.pdfPath), rootFileName).toBe(true);
    }
  });

/**
 * Unit tests cover failures and state transitions; this opt-in lane proves
 * each native release asset is executable on the operating system it claims
 * to support, and that discovery handles a broken driver ahead of it.
 */
describe.runIf(RUN_ASSET_SMOKE)("pinned TinyTeX native asset", () => {
  it.live(
    `downloads, verifies, unpacks, and starts on ${HOST_PLATFORM}-${HOST_ARCHITECTURE}`,
    () =>
      Effect.acquireUseRelease(
        Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-tinytex-asset-smoke-")),
        ),
        (temporaryRoot) =>
          Effect.gen(function* () {
            const downloaded = yield* Effect.promise(() => downloadPinnedAsset(temporaryRoot));
            if (downloaded === null && RUN_REAL_ENGINE)
              return yield* Effect.die("The real-engine scenarios need a TinyTeX asset here");
            if (downloaded === null) return;
            // First, and on its own: it is the path a Windows 10 tar cannot take.
            if (HOST_PLATFORM === "win32") {
              yield* selfExtractWithoutSystemTar(temporaryRoot, downloaded);
              yield* Effect.scoped(nonAsciiProfile(temporaryRoot, downloaded));
            }
            const native = yield* Effect.promise(() =>
              verifyNativeAsset(temporaryRoot, downloaded),
            );
            if (native === null && RUN_REAL_ENGINE)
              return yield* Effect.die("The real-engine scenarios need SCIENT_SYNCTEX_RUNTIME");
            if (native === null) return;
            yield* brokenFirstOnPath(temporaryRoot, native);
            if (RUN_REAL_ENGINE) {
              expect(popplerHas("pdftotext"), "the round trip reads PDFs with pdftotext").toBe(
                true,
              );
              const engine = {
                engineBinDirectory: native.binDirectory,
                syncTexNavigatorPath: SYNCTEX_RUNTIME!,
              };
              yield* compilesNestedRootFromFragment(engine);
              yield* followsInputsInAnotherProject(engine);
              yield* rebuildsEditedSource(engine);
            }
          }),
        (temporaryRoot) =>
          Effect.promise(() => NodeFSP.rm(temporaryRoot, { recursive: true, force: true })),
      ),
    SMOKE_TIMEOUT_MS,
  );
});
