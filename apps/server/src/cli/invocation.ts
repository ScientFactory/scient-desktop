import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import type { ServerInstallation } from "@t3tools/contracts/environment";
import * as HostProcess from "@t3tools/shared/HostProcess";

import packageJson from "../../package.json" with { type: "json" };
import {
  findPosixLauncher,
  readPosixLauncherTarget,
  resolveLauncherPath,
} from "../cloud/pinnedRuntime.ts";

const PINNED_RUNTIME_ENTRY = /^(.*)\/runtime\/versions\/[^/]+\/t3$/;
const MAX_SYMLINK_HOPS = 40;

/** Follows a chain of links to the one that points into a runtime/versions dir, like the kernel would. */
export const followLauncherSymlinks = Effect.fn("invocation.followLauncherSymlinks")(function* (
  launchedAs: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let current = launchedAs;
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop++) {
    const link = yield* fs.readLink(current).pipe(Effect.option);
    if (Option.isNone(link)) return undefined;
    // A relative target resolves from the link's real directory, not the spelling that reached it.
    const realDir = yield* fs.realPath(path.dirname(current)).pipe(Effect.option);
    if (Option.isNone(realDir)) return undefined;
    const target = path.resolve(realDir.value, link.value);
    if (PINNED_RUNTIME_ENTRY.test(target)) {
      return { launcher: path.join(realDir.value, path.basename(current)), target };
    }
    current = target;
  }
  return undefined;
});

/** A launcher script execs the runtime itself, so look for the script that runs it. */
const findLauncherScript = Effect.fn("invocation.findLauncherScript")(function* (
  launchedAs: string,
  versionsDir: string,
) {
  const launcher = yield* findPosixLauncher({ launchedAs, versionsDir });
  // None for a runtime started directly, as SSH launches do, or through a copy.
  if (launcher === undefined) return undefined;
  const target = yield* readPosixLauncherTarget(launcher);
  return target === undefined ? undefined : { launcher, target };
});

type CliRunner = "npx" | "pnpm dlx" | "bunx";

/** Detection is best-effort; callers must fail closed to a plain `t3` command. */
export function detectCliRunner(entryPath: string): CliRunner | null {
  const path = entryPath.replaceAll("\\", "/");
  if (path.includes("/_npx/")) {
    return "npx";
  }
  if (
    path.includes("/pnpm/dlx/") ||
    path.includes("/.pnpm/dlx/") ||
    path.includes("/pnpm-cache/dlx/")
  ) {
    return "pnpm dlx";
  }
  if (path.includes("/.bun/install/cache/") || path.includes("/bunx-")) {
    return "bunx";
  }
  return null;
}

const InstallManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  bin: Schema.optionalKey(Schema.Struct({ t3: Schema.String })),
});
const decodeInstallManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(InstallManifest));

/**
 * `T3CODE_NPM_LAUNCHER_PATH` is inherited by child shells, so accept it only for this package
 * version to avoid claiming another `t3` invocation is the npm install.
 */
export const resolveEntryPath = Effect.gen(function* () {
  const npmLauncher = (yield* HostProcess.Environment).T3CODE_NPM_LAUNCHER_PATH?.trim();
  if (npmLauncher) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifest = yield* fs
      .readFileString(path.join(path.dirname(npmLauncher), "../package.json"))
      .pipe(Effect.flatMap(decodeInstallManifest), Effect.option);
    if (
      Option.isSome(manifest) &&
      manifest.value.name === "t3" &&
      manifest.value.version === packageJson.version
    ) {
      return npmLauncher;
    }
  }
  if (yield* HostProcess.IsExecutable) return yield* HostProcess.ExecutablePath;
  return (yield* HostProcess.Arguments)[1] ?? "";
});

export const resolveServerInstallation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const entry = yield* fs.realPath(yield* resolveEntryPath);
  const runtime = PINNED_RUNTIME_ENTRY.exec(entry);
  if (runtime) {
    const launchedAs = yield* resolveLauncherPath;
    if (launchedAs === undefined) return null;
    const isLink = yield* fs.readLink(launchedAs).pipe(Effect.isSuccess);
    const found = isLink
      ? yield* followLauncherSymlinks(launchedAs)
      : yield* findLauncherScript(launchedAs, path.join(runtime[1] || "/", "runtime/versions"));
    if (found === undefined) return null;
    const { launcher, target } = found;
    // Keep the home as the launcher spells it; `t3 update` only repoints launchers into that spelling.
    const linked = PINNED_RUNTIME_ENTRY.exec(target);
    if (!linked || (yield* fs.realPath(linked[1] || "/")) !== (runtime[1] || "/")) return null;
    return {
      kind: "t3-launcher",
      launcher,
      baseDir: linked[1] || "/",
    } satisfies ServerInstallation;
  }
  const match = /^(.*)\/lib\/node_modules\/t3\/(?:dist\/bin\.mjs|bin\/t3\.mjs)$/.exec(entry);
  if (!match) {
    const runner = detectCliRunner(entry);
    return runner === null
      ? null
      : ({ kind: runner === "pnpm dlx" ? "pnpm-dlx" : runner } satisfies ServerInstallation);
  }
  if (platform === "win32") return null;
  const prefix = match[1] || "/";
  if (
    prefix.includes("/node_modules/") ||
    /\/(?:Cellar|Caskroom)\//i.test(prefix) ||
    /\/mise\/installs\/(?!node\/)[^/]+\//.test(prefix)
  )
    return null;

  const packageRoot = path.join(prefix, "lib/node_modules/t3");
  const manifest = yield* fs
    .readFileString(path.join(packageRoot, "package.json"))
    .pipe(Effect.flatMap(decodeInstallManifest));
  if (manifest.name !== "t3" || !manifest.bin) return null;
  const bin = yield* fs.realPath(path.join(packageRoot, manifest.bin.t3));
  const globalBin = yield* fs.realPath(path.join(prefix, "bin/t3"));
  if (globalBin !== bin || bin !== entry) return null;
  return { kind: "npm-global", prefix } satisfies ServerInstallation;
}).pipe(Effect.orElseSucceed(() => null));

/** Quotes `value` for a POSIX shell when it needs it. */
const shellWord = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * Quotes for the host's shell: PowerShell on Windows, where typographic single
 * quotes also end a string and double like `'`, and a POSIX shell elsewhere.
 */
export const hostShellWord = (platform: NodeJS.Platform, value: string) =>
  platform === "win32" ? `'${value.replace(/['‘’‚‛]/g, "$&$&")}'` : shellWord(value);

/**
 * Resolve this installation, never a package download or an unrelated PATH
 * command. Packaged launchers keep AppImage mount handling; script installs
 * retain the running runtime and entry, including private Node installations.
 */
export const resolveCliCommand = Effect.fn("invocation.resolveCliCommand")(function* (
  args: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  // Operational snippets use PowerShell on Windows; quoting a path alone
  // produces a string there, not an invocation.
  const quote = (value: string) => hostShellWord(platform, value);
  const invocationPrefix = platform === "win32" ? "& " : "";
  const shim = env.T3CODE_CLI_PATH?.trim();
  if (shim && path.isAbsolute(shim)) {
    const valid = yield* fs.stat(shim).pipe(
      Effect.map(
        (info) => info.type === "File" && (platform === "win32" || (info.mode & 0o111) !== 0),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (valid) return `${invocationPrefix}${[shim, ...args].map(quote).join(" ")}`;
  }

  const cwd = yield* HostProcess.WorkingDirectory;
  const executable = path.resolve(cwd, yield* HostProcess.ExecutablePath);
  if (yield* HostProcess.IsExecutable) {
    return `${invocationPrefix}${[executable, ...args].map(quote).join(" ")}`;
  }
  const entry = (yield* HostProcess.Arguments)[1];
  if (!entry) {
    return yield* Effect.die(new Error("The running CLI has no entry script."));
  }
  const command = `${invocationPrefix}${[executable, path.resolve(cwd, entry), ...args].map(quote).join(" ")}`;
  // Electron launches its GUI unless Node mode is restored after sudo strips
  // the environment. Do not replay watch/debug execArgv from the server.
  if (env.ELECTRON_RUN_AS_NODE !== "1") return command;
  return platform === "win32"
    ? `$env:ELECTRON_RUN_AS_NODE='1'; ${command}`
    : `env ELECTRON_RUN_AS_NODE=1 ${command}`;
});

/** An absolute invocation stays reachable after sudo resets PATH and HOME. */
export const resolveRootCliCommand = (args: ReadonlyArray<string>) =>
  Effect.map(resolveCliCommand(args), (command) => `sudo ${command}`);

// SCIENT-FORK:START — hints name this installation through resolveCliCommand.
/** A hint's command, run against the caller's `--base-dir` when one was given. */
export const resolveHostCliHint = (
  subcommand: string,
  baseDir: Option.Option<string>,
  args: ReadonlyArray<string> = [],
) =>
  resolveCliCommand([
    ...subcommand.split(" ").filter((word) => word.length > 0),
    ...Option.match(baseDir, { onNone: () => [], onSome: (dir) => ["--base-dir", dir] }),
    ...args,
  ]);
// SCIENT-FORK:END
