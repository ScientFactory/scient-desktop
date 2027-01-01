import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as CliError from "effect/cli/CliError";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import { cliReleaseChannelOf, releaseAssetUrl } from "@t3tools/shared/cliRelease";
import {
  SCIENT_SERVER_ALLOWED_INSTALL_SCRIPTS,
  SCIENT_SERVER_PACKAGE_NAME,
  scientServerAssetName,
  scientServerPackageSpec,
} from "@t3tools/shared/scientRelease";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import {
  compareExactServiceVersions,
  isExactServiceVersion,
  parseServiceState,
  SERVICE_LAUNCHER_CONTEXT_ENV,
  SERVICE_STATE_FILE,
} from "./serviceProtocol.ts";

const encodeUnknownJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

/** npm-install exact Scient assets into runtime/versions/<version> for boot and update.
 * Avoid ephemeral package-runner caches and network-dependent startup. */

const PINNED_RUNTIME_DIR = "runtime";
const PINNED_RUNTIME_INSTALL_TIMEOUT = Duration.minutes(10);
// Separate layers share one install lock across this process.
const pinnedRuntimeInstallLock = Semaphore.makeUnsafe(1);

export interface PinnedRuntimePaths {
  readonly versionDir: string;
  readonly entryPath: string;
  readonly sentinelPath: string;
}

export const pinnedRuntimeVersionsDir = (path: Path.Path, baseDir: string): string =>
  path.join(baseDir, PINNED_RUNTIME_DIR, "versions");

/** Scient release assets contain a Node entry point and native dependencies. */
export const pinnedRuntimeCommand = (paths: PinnedRuntimePaths, nodePath: string) => ({
  command: nodePath,
  args: [paths.entryPath],
});

export type PinnedRuntimeProgress = {
  readonly stage: "prepare" | "install" | "validate" | "cached";
};

export function pinnedRuntimePaths(
  path: Path.Path,
  baseDir: string,
  version: string,
): PinnedRuntimePaths {
  const versionDir = path.join(pinnedRuntimeVersionsDir(path, baseDir), version);
  return {
    versionDir,
    entryPath: path.join(versionDir, "node_modules", SCIENT_SERVER_PACKAGE_NAME, "dist", "bin.mjs"),
    sentinelPath: path.join(versionDir, ".install-complete"),
  };
}

export class PinnedRuntimeInstallError extends Schema.TaggedError<PinnedRuntimeInstallError>()(
  "PinnedRuntimeInstallError",
  {
    step: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    stdoutLength: Schema.optional(Schema.Number),
    stderrLength: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.exitCode === undefined
      ? `Pinned runtime install failed while ${this.step}.`
      : `Pinned runtime install failed while ${this.step} (exit code ${this.exitCode}).`;
  }
}

export class PinnedRuntimePreflightBlockedError extends Schema.TaggedError<PinnedRuntimePreflightBlockedError>()(
  "PinnedRuntimePreflightBlockedError",
  {
    version: Schema.String,
    reason: Schema.String,
    untilRestart: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    return this.reason;
  }

  override get [CliError.userMessage]() {
    return this.message;
  }
}

/** npm writes entry files before native builds; only a successful install gets a sentinel. */
interface PinnedRuntimeInstallInput {
  readonly onProgress?: (progress: PinnedRuntimeProgress) => void;
  readonly baseDir: string;
  readonly version: string;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly validate: (
    paths: PinnedRuntimePaths,
  ) => Effect.Effect<void, PinnedRuntimeInstallError | PinnedRuntimePreflightBlockedError>;
  /** A managed policy's update mirror, laid out as a release: `v<version>/scient-server-<version>.tgz`. */
  readonly releaseBaseUrl?: string | undefined;
}

const PACKAGE_INSTALL_STEP = "installing the pinned Scient runtime (this can take a few minutes)";

const isPinnedRuntimeInstallError = Schema.is(PinnedRuntimeInstallError);

/** Whether npm could not install the server package, as when a mirror does not publish it. */
export const isPackageInstallFailure = (error: unknown): error is PinnedRuntimeInstallError =>
  isPinnedRuntimeInstallError(error) && error.step === PACKAGE_INSTALL_STEP;

/** The server package npm installs: Scient's GitHub release, or the policy mirror's copy of it. */
const pinnedRuntimePackageSpec = (version: string, releaseBaseUrl?: string): string =>
  releaseBaseUrl === undefined
    ? scientServerPackageSpec(version)
    : releaseAssetUrl(releaseBaseUrl, `v${version}`, scientServerAssetName(version));

/** Why an install from a policy mirror failed, without the mirror URL, whose query can hold a token. */
export const mirrorInstallFailureReason = (organization: string, version: string): string =>
  `Could not install Scient server ${version} from ${organization}'s update mirror. Check that it publishes v${version}/${scientServerAssetName(version)}.`;

const installPinnedRuntime = Effect.fn("cloud.pinned_runtime.ensure_installed")(function* (
  input: PinnedRuntimeInstallInput,
) {
  const { fs, runner } = input;
  const paths = pinnedRuntimePaths(input.path, input.baseDir, input.version);
  const [versionDirExists, entryExists, sentinel] = yield* Effect.all([
    fs.exists(paths.versionDir),
    fs.exists(paths.entryPath),
    fs.readFileString(paths.sentinelPath).pipe(Effect.option),
  ]).pipe(
    Effect.mapError(
      (cause) => new PinnedRuntimeInstallError({ step: "checking the pinned runtime", cause }),
    ),
  );
  const alreadyPinned =
    entryExists && Option.isSome(sentinel) && sentinel.value.trim() === input.version;
  if (alreadyPinned) {
    input.onProgress?.({ stage: "cached" });
    yield* input.validate(paths);
    // A cached runtime can be older than the prune grace period. Renew it under the install
    // lock so a queued prune cannot remove it before the launcher records the handoff.
    const now = DateTime.toDateUtc(yield* DateTime.now);
    yield* fs
      .utimes(paths.sentinelPath, now, now)
      .pipe(
        Effect.mapError(
          (cause) => new PinnedRuntimeInstallError({ step: "reserving the cached runtime", cause }),
        ),
      );
    return paths;
  }
  input.onProgress?.({ stage: "prepare" });
  if (versionDirExists) {
    yield* fs.remove(paths.versionDir, { recursive: true, force: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "removing an incomplete pinned runtime",
            cause,
          }),
      ),
    );
  }

  const versionsDir = input.path.dirname(paths.versionDir);
  yield* fs.makeDirectory(versionsDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new PinnedRuntimeInstallError({
          step: "preparing the pinned runtime directory",
          cause,
        }),
    ),
  );
  const stagingDir = yield* fs
    .makeTempDirectory({
      directory: versionsDir,
      prefix: PINNED_RUNTIME_STAGING_PREFIX,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "preparing the pinned runtime directory",
            cause,
          }),
      ),
    );
  const stagingPaths: PinnedRuntimePaths = {
    versionDir: stagingDir,
    entryPath: input.path.join(
      stagingDir,
      "node_modules",
      SCIENT_SERVER_PACKAGE_NAME,
      "dist",
      "bin.mjs",
    ),
    sentinelPath: input.path.join(stagingDir, ".install-complete"),
  };

  return yield* Effect.gen(function* () {
    const installStep = PACKAGE_INSTALL_STEP;
    const packageJsonPath = input.path.join(stagingDir, "package.json");
    yield* fs
      .writeFileString(
        packageJsonPath,
        `${encodeUnknownJsonString({
          private: true,
          allowScripts: Object.fromEntries(
            SCIENT_SERVER_ALLOWED_INSTALL_SCRIPTS.map((dependency) => [dependency, true]),
          ),
        })}\n`,
      )
      .pipe(
        Effect.mapError(
          (cause) =>
            new PinnedRuntimeInstallError({
              step: "recording reviewed native install scripts",
              cause,
            }),
        ),
      );
    const installArgs = [
      "install",
      "--prefix",
      stagingDir,
      "--no-fund",
      "--no-audit",
      pinnedRuntimePackageSpec(input.version, input.releaseBaseUrl),
    ];
    input.onProgress?.({ stage: "install" });
    yield* runner
      .run({
        command: "npm",
        args: installArgs,
        // Native dependencies may compile from source on slower machines.
        timeout: PINNED_RUNTIME_INSTALL_TIMEOUT,
      })
      .pipe(
        Effect.catchTags({
          ProcessSpawnError: (error) =>
            error.cause instanceof PlatformError.PlatformError &&
            error.cause.reason._tag === "NotFound"
              ? // pnpm-managed Node installations do not include npm. Keep npm
                // installation semantics for the pinned runtime and native builds.
                runner.run({
                  command: "pnpm",
                  args: ["--package=npm@11", "dlx", "npm", ...installArgs],
                  timeout: PINNED_RUNTIME_INSTALL_TIMEOUT,
                })
              : Effect.fail(error),
        }),
        Effect.mapError((cause) => new PinnedRuntimeInstallError({ step: installStep, cause })),
        Effect.filterOrFail(
          (result) => result.code === 0,
          (result) =>
            new PinnedRuntimeInstallError({
              step: installStep,
              exitCode: Number(result.code),
              stdoutLength: result.stdout.length,
              stderrLength: result.stderr.length,
            }),
        ),
      );

    input.onProgress?.({ stage: "validate" });
    yield* input.validate(stagingPaths);
    yield* fs
      .writeFileString(stagingPaths.sentinelPath, `${input.version}\n`)
      .pipe(
        Effect.mapError(
          (cause) =>
            new PinnedRuntimeInstallError({ step: "recording the completed install", cause }),
        ),
      );
    const published = yield* fs.rename(stagingDir, paths.versionDir).pipe(
      Effect.as(true),
      Effect.catch((cause) =>
        Effect.all([
          fs.exists(paths.entryPath),
          fs.readFileString(paths.sentinelPath).pipe(Effect.option),
        ]).pipe(
          Effect.mapError(
            (checkCause) =>
              new PinnedRuntimeInstallError({
                step: "checking a concurrently published pinned runtime",
                cause: checkCause,
              }),
          ),
          Effect.flatMap(([publishedEntryExists, publishedSentinel]) =>
            publishedEntryExists &&
            Option.isSome(publishedSentinel) &&
            publishedSentinel.value.trim() === input.version
              ? Effect.succeed(false)
              : Effect.fail(
                  new PinnedRuntimeInstallError({
                    step: "publishing the pinned runtime",
                    cause,
                  }),
                ),
          ),
        ),
      ),
    );
    if (!published) yield* input.validate(paths);
    return paths;
  }).pipe(
    Effect.ensuring(fs.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

export const ensurePinnedRuntimeInstalled = (input: PinnedRuntimeInstallInput) =>
  pinnedRuntimeInstallLock.withPermit(installPinnedRuntime(input));

const PINNED_RUNTIME_STAGING_PREFIX = ".staging-";
const PINNED_RUNTIME_PRUNED_PREFIX = ".pruned-";
/**
 * Another process may have just published a runtime it has not yet pointed anything at: an
 * update, a downgrade, or the install script between unpacking and linking. The install lock only
 * covers this process, so recently completed runtimes are left for a later prune.
 */
const PINNED_RUNTIME_PRUNE_GRACE = Duration.hours(1);
/**
 * One `t3` launcher path per line, appended by the install scripts and by any prune that finds a
 * launcher on PATH. A service does not see the installer's `T3CODE_INSTALL_BIN_DIR` or the
 * interactive PATH, so this is how it finds a custom one, including installs that predate the file.
 */
const PINNED_RUNTIME_LAUNCHERS_FILE = "launchers";

/**
 * Starts on a fresh line whatever the file ends with when the append lands: another process's
 * append may have been cut short since this one read the file. Readers skip the blank lines.
 */
const launcherRecords = (launchers: ReadonlyArray<string>) =>
  `\n${launchers.map((launcher) => `${launcher}\n`).join("")}`;

export function launcherOwnsVersionsDir(
  path: Path.Path,
  versionsDir: string,
  candidate: string,
): boolean {
  const relative = path.relative(versionsDir, path.resolve(candidate));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * A launch agent's PATH names the runtime it was installed with, and a launcher started before an
 * update keeps passing that on. Point it at this runtime so agent shells run this `t3`.
 */
export const pointServicePathAtRuntime = Effect.fn("pinnedRuntime.pointServicePathAtRuntime")(
  function* (baseDir: string, version: string) {
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const environment = yield* HostProcess.Environment;
    const servicePath = environment.PATH;
    if (environment[SERVICE_LAUNCHER_CONTEXT_ENV] === undefined || servicePath === undefined)
      return;
    const versionsDir = pinnedRuntimeVersionsDir(path, baseDir);
    // SCIENT-FORK: Scient's runtime layout is the same on every platform.
    const { versionDir } = pinnedRuntimePaths(path, baseDir, version);
    const delimiter = platform === "win32" ? ";" : ":";
    environment.PATH = servicePath
      .split(delimiter)
      .map((directory) =>
        directory !== "" && launcherOwnsVersionsDir(path, versionsDir, directory)
          ? versionDir
          : directory,
      )
      .join(delimiter);
  },
);

/** Node preserves argv0's spelling; resolve bare names on PATH to find the launcher symlink. */
export const resolveLauncherPath = Effect.gen(function* () {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const invokedAs = yield* HostProcess.InvokedAs;
  const cwd = yield* HostProcess.WorkingDirectory;
  const environment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  if (invokedAs.includes("/") || invokedAs.includes("\\")) {
    return path.resolve(cwd, invokedAs);
  }
  const delimiter = platform === "win32" ? ";" : ":";
  const searchPath = environment["PATH"] ?? "";
  for (const directory of searchPath.split(delimiter)) {
    // POSIX shells search the working directory for an empty entry of a nonempty PATH.
    if (directory.length === 0 && (platform === "win32" || searchPath.length === 0)) continue;
    const candidate = path.resolve(cwd, directory || ".", invokedAs);
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    // Like the shell, pass over directories and non-executable files named the same.
    if (
      Option.isSome(info) &&
      info.value.type === "File" &&
      (platform === "win32" || (info.value.mode & 0o111) !== 0)
    ) {
      return candidate;
    }
  }
  return undefined;
});

/**
 * `t3 update` repoints the launcher it was started through, which may be on neither PATH nor the
 * default bin dir. Unrecorded, the next prune would remove the runtime it now points at.
 */
export const recordPinnedRuntimeLauncher = Effect.fn("cloud.pinned_runtime.record_launcher")(
  function* (input: { readonly baseDir: string; readonly launcher: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const launchersFile = path.join(
      input.baseDir,
      PINNED_RUNTIME_DIR,
      PINNED_RUNTIME_LAUNCHERS_FILE,
    );
    // Prune may run in another process, such as the service, whose working directory differs.
    const launcher = path.resolve(input.launcher);
    const recorded = yield* fs.readFileString(launchersFile).pipe(Effect.orElseSucceed(() => ""));
    if (recorded.split(/\r?\n/).includes(launcher)) return;
    yield* fs.writeFileString(launchersFile, launcherRecords([launcher]), { flag: "a" });
  },
);

/** Whether `candidate` is a version's own executable, `<versionsDir>/<version>/t3[.exe]`. */
export function isVersionExecutable(
  path: Path.Path,
  versionsDir: string,
  candidate: string,
): boolean {
  const relative = path.relative(versionsDir, path.resolve(candidate));
  // On another Windows drive, relative() returns the absolute path, like `D:\t3.exe`. Split on
  // the host separator only: on POSIX a backslash is part of a filename.
  const [version, executable, ...rest] = relative.split(path.sep);
  return (
    !path.isAbsolute(relative) &&
    rest.length === 0 &&
    !!version &&
    !version.startsWith("..") &&
    !version.includes("\\") &&
    executable !== undefined &&
    /^t3(?:\.exe)?$/i.test(executable)
  );
}

/** The executable a `t3.cmd` shim written by the install script or `t3 update` runs. */
// SCIENT-FORK:START — Node-backed shims name the runtime in their second argument.
export const windowsShimTarget = (contents: string) =>
  /^"[^"]+"\s+"([^"]+\.mjs)"(?:\s|$)/m.exec(contents)?.[1] ?? /^"([^"]+)"/m.exec(contents)?.[1];
// SCIENT-FORK:END

/** Like {@link windowsShimTarget}, but only for a shim exactly as written; never a user's wrapper. */
export const generatedWindowsShimTarget = (contents: string) =>
  /^@echo off\r?\n"([^"]+)" %\*\s*$/.exec(contents)?.[1] ??
  // SCIENT-FORK: the shim `t3 update` writes, which runs the entry through Scient's Node.
  /^@echo off\r?\nset "ELECTRON_RUN_AS_NODE=1"\r?\n"[^"]+" "([^"]+\.mjs)" %\*\s*$/.exec(
    contents,
  )?.[1];

/**
 * The `t3` script the install scripts and `t3 update` write on macOS and Linux. Exec by absolute
 * path: through a symlink, argv0 is the link, and the Cursor SDK looks for its helpers beside it.
 */
export const posixLauncherScript = (executable: string) =>
  `#!/bin/sh\nexec '${executable.replaceAll("'", "'\\''")}' "$@"\n`;

/** The executable a script exactly as {@link posixLauncherScript} writes it runs; never a user's wrapper. */
export const readPosixLauncherTarget = Effect.fn("cloud.pinned_runtime.read_posix_launcher")(
  function* (launcher: string) {
    const fs = yield* FileSystem.FileSystem;
    // Stat first so a runtime binary found the same way is never read whole.
    const info = yield* fs.stat(launcher).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File" || info.value.size > 4096n) {
      return undefined;
    }
    const contents = yield* fs.readFileString(launcher).pipe(Effect.option);
    if (Option.isNone(contents)) return undefined;
    const quoted = /^#!\/bin\/sh\nexec '((?:[^']|'\\'')*)' "\$@"\n$/.exec(contents.value)?.[1];
    return quoted?.replaceAll("'\\''", "'");
  },
);

/**
 * The `t3` launchers that may have started this executable on macOS or Linux: the legacy symlink
 * into this home's runtime/versions it was run through, if any, then, since a script execs the
 * executable and argv0 names it, every unedited {@link posixLauncherScript} that runs it, PATH first.
 */
export const findPosixLaunchers = Effect.fn("cloud.pinned_runtime.find_posix_launchers")(
  function* (input: { readonly launchedAs: string; readonly versionsDir: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const environment = yield* HostProcess.Environment;
    const launchers: Array<string> = [];
    const realPath = (file: string) =>
      fs.realPath(file).pipe(Effect.orElseSucceed(() => undefined));
    const realVersionsDir = yield* realPath(input.versionsDir);
    const linkTarget = yield* fs.readLink(input.launchedAs).pipe(Effect.option);
    if (Option.isSome(linkTarget)) {
      const resolved = path.resolve(path.dirname(input.launchedAs), linkTarget.value);
      // The link and the T3 home may name the same directory through different symlinks.
      const realDir = yield* realPath(path.dirname(resolved));
      const intoVersionsDir =
        isVersionExecutable(path, input.versionsDir, resolved) ||
        (realDir !== undefined &&
          realVersionsDir !== undefined &&
          isVersionExecutable(path, realVersionsDir, path.join(realDir, path.basename(resolved))));
      if (!intoVersionsDir) return launchers;
      launchers.push(input.launchedAs);
    }
    const executable = yield* realPath(input.launchedAs);
    if (
      executable === undefined ||
      realVersionsDir === undefined ||
      !isVersionExecutable(path, realVersionsDir, executable)
    ) {
      return launchers;
    }
    const recorded = yield* fs
      .readFileString(path.join(path.dirname(input.versionsDir), "launchers"))
      .pipe(Effect.orElseSucceed(() => ""));
    const cwd = yield* HostProcess.WorkingDirectory;
    const searchPath = environment["PATH"] ?? "";
    const candidates = [
      // PATH first, resolved like the shell does: it decides which t3 the user runs. An empty
      // entry of a nonempty PATH is the working directory; an empty PATH searches nothing.
      ...(searchPath.length === 0 ? [] : searchPath.split(":")).map((directory) =>
        path.resolve(cwd, directory || ".", "t3"),
      ),
      path.join(
        environment["T3CODE_INSTALL_BIN_DIR"] ||
          path.join(yield* HostProcess.HomeDirectory, ".local", "bin"),
        "t3",
      ),
      ...recorded.split(/\r?\n/),
    ].filter((candidate) => path.isAbsolute(candidate));
    for (const candidate of candidates) {
      // The script itself, so an alias that links to it keeps working.
      const script = yield* realPath(candidate);
      if (script === undefined || launchers.includes(script)) continue;
      // Like the shell, pass over a script nobody can execute.
      const info = yield* fs.stat(script).pipe(Effect.option);
      if (Option.isNone(info) || (info.value.mode & 0o111) === 0) continue;
      const target = yield* readPosixLauncherTarget(script);
      if (target !== undefined && (yield* realPath(target)) === executable) launchers.push(script);
    }
    return launchers;
  },
);

/** The first of {@link findPosixLaunchers}: the launcher a user most likely ran. */
export const findPosixLauncher = (input: {
  readonly launchedAs: string;
  readonly versionsDir: string;
}) => findPosixLaunchers(input).pipe(Effect.map((launchers) => launchers[0]));

/** Writes {@link posixLauncherScript} at `launcher` in one rename, replacing a legacy symlink rather than writing through it. */
export const writePosixLauncher = Effect.fn("cloud.pinned_runtime.write_posix_launcher")(
  function* (input: {
    readonly launcher: string;
    readonly executable: string;
    /** Fail instead of replacing a file that is there, even one created after the caller looked. */
    readonly exclusive: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const staging = yield* fs.makeTempFileScoped({
      directory: path.dirname(input.launcher),
      prefix: ".t3-",
    });
    yield* fs.writeFileString(staging, posixLauncherScript(input.executable));
    yield* fs.chmod(staging, 0o755);
    yield* input.exclusive ? fs.link(staging, input.launcher) : fs.rename(staging, input.launcher);
  },
  Effect.scoped,
);

/** Where the `t3` launchers written by the install scripts and `t3 update` point. */
const shellLauncherTargets = Effect.fn("cloud.pinned_runtime.shell_launcher_targets")(function* (
  baseDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const launcherName = platform === "win32" ? "t3.cmd" : "t3";
  const launchersFile = path.join(baseDir, PINNED_RUNTIME_DIR, PINNED_RUNTIME_LAUNCHERS_FILE);
  const recorded = (yield* fs.readFileString(launchersFile).pipe(Effect.orElseSucceed(() => "")))
    .split(/\r?\n/)
    .filter((launcher) => launcher.trim().length > 0);
  const found = [
    environment["T3CODE_INSTALL_BIN_DIR"] || path.join(home, ".local", "bin"),
    ...(environment["PATH"] ?? environment["Path"] ?? "").split(platform === "win32" ? ";" : ":"),
  ]
    .filter((directory) => path.isAbsolute(directory))
    .map((directory) => path.join(directory, launcherName));
  const versionsDir = pinnedRuntimeVersionsDir(path, baseDir);
  const realVersionsDir = yield* fs
    .realPath(versionsDir)
    .pipe(Effect.orElseSucceed(() => versionsDir));
  const inVersionsDir = (candidate: string) =>
    launcherOwnsVersionsDir(path, versionsDir, candidate) ||
    launcherOwnsVersionsDir(path, realVersionsDir, candidate);
  const unrecorded: Array<string> = [];
  const targets: Array<string> = [];
  for (const launcher of [...recorded, ...found]) {
    const resolved =
      platform === "win32"
        ? yield* fs.readFileString(launcher).pipe(
            Effect.map(windowsShimTarget),
            // The shim may name the T3 home through a junction; process lists name the real path.
            Effect.flatMap((shimTarget) =>
              shimTarget === undefined
                ? Effect.undefined
                : fs.realPath(shimTarget).pipe(Effect.orElseSucceed(() => shimTarget)),
            ),
            Effect.orElseSucceed(() => undefined),
          )
        : // Fully resolved, through chained links and a symlinked T3 home alike.
          yield* fs.realPath(launcher).pipe(Effect.orElseSucceed(() => undefined));
    if (resolved === undefined) continue;
    const scriptTarget =
      platform === "win32" ? undefined : yield* readPosixLauncherTarget(resolved);
    const target =
      scriptTarget === undefined
        ? resolved
        : yield* fs.realPath(scriptTarget).pipe(Effect.orElseSucceed(() => scriptTarget));
    // A runtime's own entry, on the macOS service PATH or recorded by an earlier prune, is no launcher.
    // It is named as `versions/<version>/t3`, and neither it nor its directory is a link.
    const entryDir = path.dirname(path.resolve(launcher));
    const parent = path.dirname(entryDir);
    if (
      platform !== "win32" &&
      scriptTarget === undefined &&
      (parent === versionsDir || parent === realVersionsDir) &&
      target === path.join(realVersionsDir, path.basename(entryDir), path.basename(launcher))
    ) {
      continue;
    }
    targets.push(target);
    if (inVersionsDir(target) && !recorded.includes(launcher) && !unrecorded.includes(launcher)) {
      unrecorded.push(launcher);
    }
  }
  if (unrecorded.length > 0) {
    yield* fs
      .writeFileString(launchersFile, launcherRecords(unrecorded), { flag: "a" })
      .pipe(Effect.ignore);
  }
  return targets;
});

// SCIENT-FORK:START — an unresolvable Node invocation cannot prove a runtime is unused.
const hasRelativeNodeScript = (processes: string) =>
  processes.split(/\r?\n/).some((line) => {
    const invocation = /(?:^|[/\\])(?:node|nodejs|Electron)(?:\.exe)?["']?\s+(.+)/i.exec(
      line.trim(),
    );
    if (invocation === null) return false;
    const argument = invocation[1]!.replace(/^["']/, "");
    // Flags can hide an entry argument too. Leave all versions until a later unambiguous prune.
    return !argument.startsWith("/") && !/^[A-Za-z]:[/\\]/.test(argument);
  });
// SCIENT-FORK:END
// SCIENT-FORK:START — one pass over /proc, retried by runningExecutables.
const LINUX_PROCESS_SCAN_PASSES = 5;

/**
 * One pass over /proc: adds each readable process's executable and resolved arguments to
 * `executables` and its id to `known`, and returns the ids it could not read (undefined without
 * a /proc). A `known` process must read in full while listed: its threads can outlive its exe.
 */
const scanLinuxProcesses = Effect.fn("cloud.pinned_runtime.scan_linux_processes")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path | undefined,
  executables: Set<string>,
  known: Set<string>,
) {
  const pids = yield* fs.readDirectory("/proc").pipe(Effect.option);
  if (Option.isNone(pids)) return undefined;
  const unreadable: Array<string> = [];
  for (const pid of pids.value) {
    if (!/^\d+$/.test(pid)) continue;
    // Unreadable ones belong to other users or are this user's non-dumpable daemons (systemd
    // --user, ssh-agent). Neither runs a t3 runtime, and bailing on them would never prune.
    const executable = yield* fs.readLink(`/proc/${pid}/exe`).pipe(Effect.option);
    if (Option.isNone(executable)) {
      if (known.has(pid)) unreadable.push(pid);
      continue;
    }
    if (path === undefined) {
      executables.add(executable.value);
      continue;
    }
    known.add(pid);
    // Node's executable path alone does not identify its package runtime.
    const argumentsText = yield* fs.readFileString(`/proc/${pid}/cmdline`).pipe(Effect.option);
    const cwd = yield* fs.readLink(`/proc/${pid}/cwd`).pipe(Effect.option);
    if (Option.isNone(argumentsText) || Option.isNone(cwd)) {
      unreadable.push(pid);
      continue;
    }
    executables.add(executable.value);
    for (const argument of argumentsText.value.split("\0")) {
      if (argument) executables.add(path.resolve(cwd.value, argument));
    }
  }
  return unreadable;
});
// SCIENT-FORK:END

// SCIENT-FORK:START — include script paths only for Scient server runtimes.
/**
 * Native agents need the resolved executable. Scient servers share a Node executable,
 * so their process arguments identify which runtime directories are still in use.
 */
export const runningExecutables = Effect.fn("cloud.pinned_runtime.executables")(function* ({
  includeNodeScripts = false,
}: { readonly includeNodeScripts?: boolean } = {}) {
  // SCIENT-FORK:END
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  if (platform === "linux") {
    // SCIENT-FORK:START — a process that exits mid-scan does not leave the list unknown.
    // A pass that met a process it could not read is retried: one that exited is gone from
    // the next pass. What any pass found stays in use. A process unreadable in two passes
    // leaves the list unknown.
    const path = includeNodeScripts ? yield* Path.Path : undefined;
    const executables = new Set<string>();
    const known = new Set<string>();
    const unreadable = new Set<string>();
    for (let pass = 0; pass < LINUX_PROCESS_SCAN_PASSES; pass += 1) {
      const failed = yield* scanLinuxProcesses(fs, path, executables, known);
      if (failed === undefined) return Option.none<string>();
      if (failed.length === 0) {
        return executables.size === 0
          ? Option.none<string>()
          : Option.some([...executables].join("\n"));
      }
      if (failed.some((pid) => unreadable.has(pid))) return Option.none<string>();
      for (const pid of failed) unreadable.add(pid);
    }
    return Option.none<string>();
    // SCIENT-FORK:END
  }
  const result = yield* runner
    .run({
      // SCIENT-FORK:START — lsof omits Node script arguments.
      ...(platform === "win32"
        ? {
            command: windowsPowerShellPath(yield* HostProcess.Environment),
            args: [
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine; $_.ExecutablePath }",
            ],
          }
        : includeNodeScripts
          ? { command: "ps", args: ["-ax", "-o", "command="] }
          : { command: "lsof", args: ["-nP", "-w", "-d", "txt", "-F", "n"] }),
      // SCIENT-FORK:END
      timeout: Duration.seconds(10),
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.option);
  // SCIENT-FORK:START — keep server runtimes on an ambiguous script path.
  return Option.isSome(result) &&
    result.value.code === 0 &&
    result.value.stdout.length > 0 &&
    (!includeNodeScripts || !hasRelativeNodeScript(result.value.stdout))
    ? Option.some(result.value.stdout)
    : Option.none<string>();
  // SCIENT-FORK:END
});

const selectUnusedRuntimes = Effect.fn("cloud.pinned_runtime.select_unused")(function* (input: {
  readonly baseDir: string;
  readonly keep: ReadonlyArray<string>;
  readonly preserveUpdateFor?: string;
  readonly references: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
  const entries = yield* fs.readDirectory(versionsDir).pipe(Effect.orElseSucceed(() => []));
  // An interrupted prune has already renamed its runtime out of the way.
  const pruned = new Set(
    entries
      .filter((entry) => entry.startsWith(PINNED_RUNTIME_PRUNED_PREFIX))
      .map((entry) => path.join(versionsDir, entry)),
  );

  const settledBefore =
    (yield* Clock.currentTimeMillis) - Duration.toMillis(PINNED_RUNTIME_PRUNE_GRACE);
  const completed: Array<string> = [];
  // A staged update has no launcher record until the user requests installation.
  let newest = input.preserveUpdateFor;
  for (const version of entries) {
    if (version.startsWith(PINNED_RUNTIME_STAGING_PREFIX)) {
      // A crashed or interrupted install leaves its staging directory behind.
      const stagingDir = path.join(versionsDir, version);
      const modifiedAt = yield* fs.stat(stagingDir).pipe(
        Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
        Effect.orElseSucceed(() => undefined),
      );
      if (modifiedAt !== undefined && modifiedAt < settledBefore) pruned.add(stagingDir);
      continue;
    }
    if (!isExactServiceVersion(version)) continue;
    const versionDir = path.join(versionsDir, version);
    const sentinelPath = path.join(versionDir, ".install-complete");
    const isLink = yield* fs.readLink(versionDir).pipe(Effect.isSuccess);
    const sentinel = yield* fs.readFileString(sentinelPath).pipe(Effect.option);
    const completedAt = yield* fs.stat(sentinelPath).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
      Effect.orElseSucceed(() => undefined),
    );
    if (
      !isLink &&
      Option.isSome(sentinel) &&
      sentinel.value.trim() === version &&
      completedAt !== undefined
    ) {
      if (completedAt < settledBefore) completed.push(version);
      if (
        newest !== undefined &&
        cliReleaseChannelOf(version) === cliReleaseChannelOf(newest) &&
        compareExactServiceVersions(version, newest) > 0
      ) {
        newest = version;
      }
    }
  }
  if (completed.length === 0) return pruned;

  const keep = new Set(input.keep);
  if (newest !== undefined) keep.add(newest);
  const stateText = yield* fs
    .readFileString(path.join(input.baseDir, PINNED_RUNTIME_DIR, SERVICE_STATE_FILE))
    .pipe(
      Effect.asSome,
      Effect.catch((error) =>
        Effect.succeed(error.reason._tag === "NotFound" ? Option.none<string>() : undefined),
      ),
    );
  // State this version cannot read may reference runtimes in ways it does not know.
  if (stateText === undefined) return pruned;
  if (Option.isSome(stateText)) {
    const state = parseServiceState(stateText.value);
    if (state === undefined) return pruned;
    keep.add(state.activeVersion);
    if (state.update !== undefined) {
      // A committed update never returns to the runtime it replaced.
      if (state.update.status !== "committed") keep.add(state.update.fromVersion);
      keep.add(state.update.targetVersion);
    }
  }
  // SCIENT-FORK:START — server releases are Node scripts.
  const executables = yield* runningExecutables({ includeNodeScripts: true });
  // SCIENT-FORK:END
  // Without a process list, a runtime in use would look unused.
  if (Option.isNone(executables)) return pruned;
  const platform = yield* HostProcess.Platform;
  // Windows paths are case-insensitive, and shims and process lists need not agree on case.
  const foldCase = (value: string) => (platform === "win32" ? value.toLowerCase() : value);
  const references = [
    executables.value,
    ...(yield* shellLauncherTargets(input.baseDir)),
    ...input.references,
  ].map(foldCase);
  // Process executables are resolved, so they name the real path of a symlinked T3 home.
  const realVersionsDir = yield* fs
    .realPath(versionsDir)
    .pipe(Effect.orElseSucceed(() => versionsDir));

  for (const version of completed) {
    const versionDir = path.join(versionsDir, version);
    const prefixes = [versionDir, path.join(realVersionsDir, version)].map((dir) =>
      foldCase(dir + path.sep),
    );
    if (
      keep.has(version) ||
      references.some((reference) => prefixes.some((prefix) => reference.includes(prefix)))
    ) {
      continue;
    }
    const target = path.join(versionsDir, `${PINNED_RUNTIME_PRUNED_PREFIX}${version}`);
    // Renaming first means an interrupted removal never leaves a partial tree that still carries
    // its sentinel and would pass for a complete install.
    yield* fs.remove(target, { recursive: true, force: true }).pipe(
      Effect.andThen(fs.rename(versionDir, target)),
      Effect.andThen(Effect.sync(() => pruned.add(target))),
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove an unused t3 runtime.", { version, cause }),
      ),
    );
  }
  return pruned;
});

/**
 * Keep runtimes named by callers, service state, running processes, launchers, or references,
 * and anything published within an hour. Only prune completed runtimes and staging directories
 * untouched for an hour; leave symlinks and unexpected entries untouched.
 */
export const prunePinnedRuntimes = Effect.fn("cloud.pinned_runtime.prune")(function* (input: {
  readonly baseDir: string;
  readonly keep: ReadonlyArray<string>;
  readonly preserveUpdateFor?: string;
  readonly references?: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Only selection and the renames race an install; deleting renamed trees can take a while.
  const pruned = yield* pinnedRuntimeInstallLock.withPermit(
    selectUnusedRuntimes({ ...input, references: input.references ?? [] }),
  );
  const removed: Array<string> = [];
  for (const target of pruned) {
    const name = path.basename(target);
    yield* fs.remove(target, { recursive: true, force: true }).pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (name.startsWith(PINNED_RUNTIME_PRUNED_PREFIX)) {
            removed.push(name.slice(PINNED_RUNTIME_PRUNED_PREFIX.length));
          }
        }),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("Could not remove an unused t3 runtime.", { target, cause }),
      ),
    );
  }
  return removed;
});
