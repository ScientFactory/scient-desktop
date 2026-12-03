// @effect-diagnostics nodeBuiltinImport:off - the executed suite runs the generated install script through a real POSIX shell.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { afterAll, expect } from "vite-plus/test";
import * as NodeChildProcess from "node:child_process";

import { ManagedPolicyFileError } from "@t3tools/shared/managedPolicyFile";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import {
  DesktopWslEnvironment,
  layer as layerDesktopWslEnvironment,
  buildWslRuntimeInstallScript,
  makeIsAvailable,
  buildWslRuntimeInvalidateScript,
  buildWslRuntimePruneScript,
  parseResolvedPath,
  parseWslRuntimeRoot,
  windowsToWslPathImpl,
} from "./DesktopWslEnvironment.ts";

// Executed cache tests need real bash/flock: use Linux bash or a Windows WSL distro, not Git Bash.
// SCIENT-FORK:START scient-wsl-runtime-cache
// Other hosts skip execution; sanitization alone does not establish cache behavior.
// SCIENT-FORK:END scient-wsl-runtime-cache
const REQUIRED_SHELL_TOOLS = ["flock", "sha256sum", "tar", "mktemp"] as const;

const posixShellRunner = (() => {
  const candidates = [
    { file: "bash", args: [] as ReadonlyArray<string> },
    { file: "wsl.exe", args: ["-e", "bash"] as ReadonlyArray<string> },
  ];
  const probe = [
    "[ -d /proc/1 ] || exit 1",
    ...REQUIRED_SHELL_TOOLS.map((tool) => `command -v ${tool} >/dev/null || exit 1`),
  ].join("\n");
  return (
    candidates.find((candidate) => {
      const result = NodeChildProcess.spawnSync(candidate.file, [...candidate.args, "-c", probe], {
        encoding: "utf8",
      });
      return result.status === 0;
    }) ?? null
  );
})();

const runShell = (script: string) => {
  if (posixShellRunner === null) throw new Error("no POSIX shell runner available");
  // Pass the script on stdin, as production does, to avoid matching its own /proc scan.
  const result = NodeChildProcess.spawnSync(
    posixShellRunner.file,
    [...posixShellRunner.args, "-s"],
    { input: script, encoding: "utf8" },
  );
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

const sh = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const awaitHolder = (condition: string) =>
  `i=0; until ${condition}; do i=$((i + 1)); [ "$i" -lt 500 ] || exit 1; sleep 0.01; done`;

// Use runtime-entry argv[0] for /proc detection; an open pipe keeps it alive only while this script runs.
const holdRuntimeBusy = (entry: string) =>
  [
    `exec 7> >(exec -a ${entry} cat >/dev/null 2>&1)`,
    awaitHolder(`grep -qF -- ${entry} /proc/[0-9]*/cmdline 2>/dev/null`),
  ].join("\n");

const holdInstallLock = (lock: string) =>
  [
    `exec 6> >(exec 9> ${lock}; flock -x 9; cat >/dev/null 2>&1)`,
    awaitHolder(`! flock -n ${lock} true`),
  ].join("\n");

const readField = (stdout: string, field: string) => {
  const line = stdout.split("\n").find((candidate) => candidate.startsWith(`${field}:`));
  if (line === undefined) throw new Error(`missing ${field} in fixture output: ${stdout}`);
  return line.slice(field.length + 1).trim();
};

// SCIENT-FORK:START scient-wsl-runtime-cache
const SERVER_ENTRY_SOURCE = 'console.log("t3code wsl runtime test server");';
// SCIENT-FORK:END scient-wsl-runtime-cache

describe("WSL runtime cache", () => {
  it.each([
    [
      "install",
      (id: string) => buildWslRuntimeInstallScript("/runtime.tar.gz", id, "b".repeat(64), null),
    ],
    ["prune", (id: string) => buildWslRuntimePruneScript(id, null)],
    ["invalidate", buildWslRuntimeInvalidateScript],
  ] as const)("sanitizes cache ids in the %s script", (_, buildScript) => {
    const runtimeId = "1.2.3/x64; touch /tmp/nope";
    const script = buildScript(runtimeId);
    expect(script).toContain("/1.2.3_x64__touch__tmp_nope");
    expect(script).not.toContain(runtimeId);
  });
});

describe.skipIf(posixShellRunner === null)("WSL runtime install script (executed)", () => {
  const fixtures: Array<string> = [];

  afterAll(() => {
    for (const work of fixtures) runShell(`set -eu\nrm -rf ${sh(work)}`);
    fixtures.length = 0;
  });

  // SCIENT-FORK:START scient-wsl-runtime-cache
  const createFixture = (includeCursorHelpers = false) => {
    const result = runShell(
      [
        "set -eu",
        "work=$(mktemp -d)",
        'stage="$work/stage"',
        'mkdir -p "$stage/apps/server/dist" "$stage/node_modules/node-pty/prebuilds/linux-x64" "$work/home"',
        `printf '%s' ${sh(SERVER_ENTRY_SOURCE)} > "$stage/apps/server/dist/bin.mjs"`,
        `printf '%s' '{"name":"node-pty","version":"0.0.0-test"}' > "$stage/node_modules/node-pty/package.json"`,
        `printf '%s' 'pty-native-payload' > "$stage/node_modules/node-pty/prebuilds/linux-x64/pty.node"`,
        `printf '%s' '{"arch":"x64"}' > "$stage/node_modules/node-pty/prebuilds/linux-x64/t3code-wsl-node-pty.json"`,
        ...(includeCursorHelpers
          ? [
              'mkdir -p "$stage/node_modules/@cursor/sdk-linux-x64/bin" "$stage/node_modules/@cursor/sdk-win32-x64/bin"',
              "for name in rg cursorsandbox; do",
              `  printf '#!/bin/sh\\nprintf "helper-ok\\\\n"\\n' > "$stage/node_modules/@cursor/sdk-linux-x64/bin/$name"`,
              '  chmod 644 "$stage/node_modules/@cursor/sdk-linux-x64/bin/$name"',
              "done",
              'cp "$stage/node_modules/@cursor/sdk-linux-x64/bin/rg" "$stage/node_modules/@cursor/sdk-win32-x64/bin/rg.exe"',
            ]
          : []),
        `tar -czf "$work/wsl-runtime.tar.gz" -C "$stage" apps/server/dist node_modules`,
        // SCIENT-FORK:END scient-wsl-runtime-cache
        `printf 'work:%s\\n' "$work"`,
        `printf 'archiveSha:%s\\n' "$(sha256sum "$work/wsl-runtime.tar.gz" | cut -d ' ' -f 1)"`,
      ].join("\n"),
    );
    expect(result.status, result.stderr).toBe(0);

    const work = readField(result.stdout, "work");
    fixtures.push(work);
    const archivePath = `${work}/wsl-runtime.tar.gz`;
    const archiveSha = readField(result.stdout, "archiveSha");
    const runtimeId = `sha256-${archiveSha}`;
    // WSL does not inherit HOME; embed the fixture's override in the script.
    const installScript = (archive = archivePath, sha = archiveSha) =>
      [
        `HOME=${sh(`${work}/home`)}`,
        "export HOME",
        buildWslRuntimeInstallScript(archive, runtimeId, sha, null),
      ].join("\n");
    return {
      work,
      archivePath,
      archiveSha,
      runtimeId,
      runtimeParent: `${work}/home/.t3/wsl-runtime`,
      runtimeRoot: `${work}/home/.t3/wsl-runtime/${runtimeId}`,
      // SCIENT-FORK:START scient-wsl-runtime-cache
      serverEntry: `${work}/home/.t3/wsl-runtime/${runtimeId}/apps/server/dist/bin.mjs`,
      installScript,
      install: (archive?: string, sha?: string) => runShell(installScript(archive, sha)),
    };
  };

  it.each(["pty.node", "t3code-wsl-node-pty.json"])(
    "repairs a warm runtime whose native payload %s disappeared",
    (file) => {
      const fixture = createFixture();
      expect(fixture.install().status).toBe(0);
      const payload = `${fixture.runtimeRoot}/node_modules/node-pty/prebuilds/linux-x64/${file}`;
      expect(runShell(`set -eu\nrm ${sh(payload)}`).status).toBe(0);

      const repaired = fixture.install();
      expect(repaired.status, `${repaired.stdout}\n${repaired.stderr}`).toBe(0);
      expect(runShell(`test -s ${sh(payload)}`).status).toBe(0);
    },
  );

  it("refuses to mark an archive without its native payload ready", () => {
    const fixture = createFixture();
    const malformed = runShell(
      [
        "set -eu",
        `work=${sh(fixture.work)}`,
        'rm "$work/stage/node_modules/node-pty/prebuilds/linux-x64/pty.node"',
        'tar -czf "$work/no-native.tar.gz" -C "$work/stage" apps/server/dist node_modules',
        `printf 'archiveSha:%s\\n' "$(sha256sum "$work/no-native.tar.gz" | cut -d ' ' -f 1)"`,
      ].join("\n"),
    );
    expect(malformed.status, malformed.stderr).toBe(0);
    const rejected = fixture.install(
      `${fixture.work}/no-native.tar.gz`,
      readField(malformed.stdout, "archiveSha"),
    );
    expect(rejected.status, `${rejected.stdout}\n${rejected.stderr}`).not.toBe(0);
    expect(
      runShell(`test ! -e ${sh(`${fixture.runtimeRoot}/.t3code-wsl-runtime-ready`)}`).status,
    ).toBe(0);
  });

  it("makes Windows-packed Cursor Linux helpers executable only in the installed cache", () => {
    const fixture = createFixture(true);
    expect(fixture.install().status).toBe(0);
    const checked = runShell(
      [
        "set -eu",
        ...["rg", "cursorsandbox"].map(
          (name) =>
            `test "$(${sh(`${fixture.runtimeRoot}/node_modules/@cursor/sdk-linux-x64/bin/${name}`)})" = helper-ok`,
        ),
        `test ! -x ${sh(`${fixture.work}/stage/node_modules/@cursor/sdk-linux-x64/bin/rg`)}`,
        `test ! -x ${sh(`${fixture.runtimeRoot}/node_modules/@cursor/sdk-win32-x64/bin/rg.exe`)}`,
      ].join("\n"),
    );
    expect(checked.status, checked.stderr).toBe(0);
    // SCIENT-FORK:END scient-wsl-runtime-cache
  });

  // SCIENT-FORK:START scient-wsl-runtime-cache
  // SCIENT-FORK: Standalone executable loader/--version tests do not apply to the Node server tree.
  // SCIENT-FORK:END scient-wsl-runtime-cache

  it("reuses a warm cache without touching the archive", () => {
    const fixture = createFixture();
    expect(fixture.install().status).toBe(0);
    expect(runShell(`set -eu\nrm ${sh(fixture.archivePath)}`).status).toBe(0);

    const warm = fixture.install();

    expect(warm.status, warm.stderr).toBe(0);
    expect(parseWslRuntimeRoot(warm.stdout)).toBe(fixture.runtimeRoot);
  });

  // SCIENT-FORK:START scient-wsl-runtime-cache
  it("reinstalls a cache whose server entry was truncated", () => {
    // SCIENT-FORK:END scient-wsl-runtime-cache
    const fixture = createFixture();
    expect(fixture.install().status).toBe(0);
    expect(runShell(`set -eu\n: > ${sh(fixture.serverEntry)}`).status).toBe(0);

    const repaired = fixture.install();

    expect(repaired.status, repaired.stderr).toBe(0);
    expect(parseWslRuntimeRoot(repaired.stdout)).toBe(fixture.runtimeRoot);
    const restored = runShell(`set -eu\ncat ${sh(fixture.serverEntry)}`);
    expect(restored.stdout).toBe(SERVER_ENTRY_SOURCE);
  });

  it("falls back instead of launching a corrupted cache it cannot reinstall", () => {
    const fixture = createFixture();
    expect(fixture.install().status).toBe(0);
    expect(runShell(`set -eu\n: > ${sh(fixture.serverEntry)}`).status).toBe(0);
    expect(runShell(`set -eu\nrm ${sh(fixture.archivePath)}`).status).toBe(0);

    const broken = fixture.install();

    expect(broken.status).not.toBe(0);
    expect(parseWslRuntimeRoot(broken.stdout)).toBeNull();
  });

  it("extracts once when two installs race for the same cache", () => {
    const fixture = createFixture();
    const raced = runShell(
      [
        "set -eu",
        `work=${sh(fixture.work)}`,
        'mkdir -p "$work/bin"',
        "real_tar=$(command -v tar)",
        `printf '#!/bin/sh\\nprintf x >> "%s/tar-calls"\\nsleep 1\\nexec %s "$@"\\n' "$work" "$real_tar" > "$work/bin/tar"`,
        'chmod +x "$work/bin/tar"',
        ': > "$work/tar-calls"',
        'PATH="$work/bin:$PATH"',
        "export PATH",
        `cat > "$work/install.sh" <<'T3CODE_INSTALL_SCRIPT'`,
        fixture.installScript(),
        "T3CODE_INSTALL_SCRIPT",
        // Keep runtime roots out of both racers' argv so their /proc scans cannot match themselves.
        'sh "$work/install.sh" > "$work/first.out" 2>&1 &',
        "first=$!",
        'sh "$work/install.sh" > "$work/second.out" 2>&1 &',
        "second=$!",
        "if wait $first; then first_status=0; else first_status=$?; fi",
        "if wait $second; then second_status=0; else second_status=$?; fi",
        `printf 'firstStatus:%s\\n' "$first_status"`,
        `printf 'secondStatus:%s\\n' "$second_status"`,
        `printf 'extractions:%s\\n' "$(wc -c < "$work/tar-calls" | tr -d ' ')"`,
        `printf 'firstRoot:%s\\n' "$(sed -n 's/^runtimeRoot://p' "$work/first.out")"`,
        `printf 'secondRoot:%s\\n' "$(sed -n 's/^runtimeRoot://p' "$work/second.out")"`,
      ].join("\n"),
    );

    expect(raced.status, raced.stderr).toBe(0);
    expect(readField(raced.stdout, "firstStatus")).toBe("0");
    expect(readField(raced.stdout, "secondStatus")).toBe("0");
    expect(readField(raced.stdout, "extractions")).toBe("1");
    expect(readField(raced.stdout, "firstRoot")).toBe(fixture.runtimeRoot);
    expect(readField(raced.stdout, "secondRoot")).toBe(fixture.runtimeRoot);
  });

  it("leaves no half-built cache when extraction fails", () => {
    const fixture = createFixture();
    const truncated = runShell(
      [
        "set -eu",
        `work=${sh(fixture.work)}`,
        'size=$(wc -c < "$work/wsl-runtime.tar.gz")',
        'head -c $((size / 2)) "$work/wsl-runtime.tar.gz" > "$work/truncated.tar.gz"',
        `printf 'sha:%s\\n' "$(sha256sum "$work/truncated.tar.gz" | cut -d ' ' -f 1)"`,
      ].join("\n"),
    );
    expect(truncated.status, truncated.stderr).toBe(0);

    const failed = fixture.install(
      `${fixture.work}/truncated.tar.gz`,
      readField(truncated.stdout, "sha"),
    );

    expect(failed.status).not.toBe(0);
    expect(parseWslRuntimeRoot(failed.stdout)).toBeNull();
    const leftovers = runShell(
      `set -eu\nfind ${sh(fixture.runtimeParent)} -mindepth 1 -maxdepth 1 -type d`,
    );
    expect(leftovers.stdout.trim()).toBe("");
  });

  it("refuses an archive whose bytes do not match the digest recorded for it", () => {
    const fixture = createFixture();

    const refused = fixture.install(fixture.archivePath, "e".repeat(64));

    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("does not match its recorded SHA-256");
    expect(parseWslRuntimeRoot(refused.stdout)).toBeNull();
    const leftovers = runShell(
      `set -eu\nfind ${sh(fixture.runtimeParent)} -mindepth 1 -maxdepth 1 -type d`,
    );
    expect(leftovers.stdout.trim()).toBe("");
  });

  it("leases a warm cache across the prepare-to-spawn handoff", () => {
    const fixture = createFixture();
    expect(fixture.install().status).toBe(0);
    const selected = runShell(
      [
        "set -eu",
        `runtime_parent=${sh(fixture.runtimeParent)}`,
        'mkdir -p "$runtime_parent/sha256-current" "$runtime_parent/sha256-previous"',
        'printf ready > "$runtime_parent/sha256-current/.t3code-wsl-runtime-ready"',
        'printf ready > "$runtime_parent/sha256-previous/.t3code-wsl-runtime-ready"',
        `touch -d "10 minutes ago" ${sh(fixture.runtimeRoot)}`,
        'touch -d "1 minute ago" "$runtime_parent/sha256-previous"',
        `cat > ${sh(`${fixture.work}/select.sh`)} <<'T3CODE_SELECT_SCRIPT'`,
        fixture.installScript(),
        "T3CODE_SELECT_SCRIPT",
        `sh ${sh(`${fixture.work}/select.sh`)}`,
        `HOME=${sh(`${fixture.work}/home`)}`,
        "export HOME",
        buildWslRuntimePruneScript("sha256-current", null),
        `test -d ${sh(fixture.runtimeRoot)}`,
      ].join("\n"),
    );

    expect(selected.status, `${selected.stdout}\n${selected.stderr}`).toBe(0);
  });

  // SCIENT-FORK:START scient-wsl-runtime-cache

  // regression: f94a0d646e fix(desktop): Cache Runtime locally on WSL Filesystem, dramatically improving launch times  (#5769)
  it("removes an aged stale tree after replacing an active unready cache", () => {
    const fixture = createFixture();
    expect(fixture.install().status).toBe(0);
    const result = runShell(
      [
        "set -eu",
        `runtime_root=${sh(fixture.runtimeRoot)}`,
        `runtime_parent=${sh(fixture.runtimeParent)}`,
        'rm "$runtime_root/.t3code-wsl-runtime-ready"',
        holdRuntimeBusy('"$runtime_root/apps/server/dist/bin.mjs"'),
        fixture.installScript(),
        'stale=$(find "$runtime_parent" -maxdepth 1 -type d -name ".sha256-*.stale.*" -print -quit)',
        'test -n "$stale"',
        'touch -d "180 minutes ago" "$stale"',
        `HOME=${sh(`${fixture.work}/home`)}`,
        "export HOME",
        buildWslRuntimePruneScript(fixture.runtimeId, null),
        'test ! -e "$stale"',
      ].join("\n"),
    );

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
  // SCIENT-FORK:END scient-wsl-runtime-cache
  // Runs the distro side on the local bash, so a Windows dev box using the wsl.exe runner skips it.
  describe.skipIf(posixShellRunner?.file !== "bash")("prepareRuntime through wsl.exe", () => {
    // Emulates `wsl.exe [-d <distro>] [--cd <dir>] [--|--exec] <argv>` in a distro with automount off.
    const layerFakeWslExe = (home: string) =>
      Layer.effect(
        ChildProcessSpawner.ChildProcessSpawner,
        Effect.map(ChildProcessSpawner.ChildProcessSpawner, (local) =>
          ChildProcessSpawner.make((command) => {
            if (!ChildProcess.isStandardCommand(command) || command.command !== "wsl.exe") {
              return local.spawn(command);
            }
            const args = command.args.map((word) =>
              Redacted.isRedacted(word) ? Redacted.value(word) : word,
            );
            while (args.length > 0) {
              const flag = args[0];
              if (flag === "-d" || flag === "--distribution" || flag === "--cd") {
                args.splice(0, 2);
              } else if (flag === "--" || flag === "--exec" || flag === "-e") {
                args.shift();
                break;
              } else {
                break;
              }
            }
            const [file = "sh", ...rest] =
              args[0] === "wslpath"
                ? [
                    "sh",
                    "-c",
                    'printf "wslpath: %s\\n" "$1" >&2; exit 1',
                    "wslpath",
                    args.at(-1) ?? "",
                  ]
                : args;
            return local.spawn(
              ChildProcess.make(file, rest, {
                ...command.options,
                env: { ...command.options.env, HOME: home },
                extendEnv: true,
              }),
            );
          }),
        ),
      );

    const layerWslEnvironment = (home: string) =>
      layerDesktopWslEnvironment.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerFakeWslExe(home),
            DesktopManagedPolicy.layerTest(),
            Layer.effect(
              DesktopEnvironment.DesktopEnvironment,
              Effect.map(
                Path.Path,
                (path) =>
                  ({ platform: "win32", path }) as DesktopEnvironment.DesktopEnvironment["Service"],
              ),
            ),
          ),
        ),
        Layer.provide(NodeServices.layer),
      );

    it.live("installs the runtime when wslpath cannot translate the archive's Windows path", () => {
      const fixture = createFixture();
      return Effect.gen(function* () {
        const wsl = yield* DesktopWslEnvironment;
        // The archive's Windows path; with no drives mounted, wslpath cannot map it into the distro.
        const translated = yield* wsl.windowsToWslPath("Ubuntu", fixture.archivePath);
        expect(translated._tag).toBe("None");

        const prepared = yield* wsl.prepareRuntime(
          "Ubuntu",
          {
            windowsPath: fixture.archivePath,
            runtimeId: fixture.runtimeId,
            sha256: fixture.archiveSha,
          },
          null,
        );

        expect(prepared).toEqual({ ok: true, linuxAppRoot: fixture.runtimeRoot });
        // SCIENT-FORK:START scient-wsl-runtime-cache
        expect(runShell(`cat ${sh(fixture.serverEntry)}`).stdout).toBe(SERVER_ENTRY_SOURCE);
        expect(
          runShell(
            `test -s ${sh(`${fixture.runtimeRoot}/node_modules/node-pty/prebuilds/linux-x64/pty.node`)}`,
          ).status,
        ).toBe(0);
        // SCIENT-FORK:END scient-wsl-runtime-cache
      }).pipe(Effect.provide(layerWslEnvironment(`${fixture.work}/home`)));
    });
  });

  it("prunes old and markerless caches without touching retained, active, locked, or unrelated roots", () => {
    const result = runShell(
      [
        "set -eu",
        "work=$(mktemp -d)",
        'home="$work/home"',
        'runtime_parent="$home/.t3/wsl-runtime"',
        'mkdir -p "$runtime_parent"',
        // SCIENT-FORK:START scient-wsl-runtime-cache
        'make_ready() { mkdir -p "$runtime_parent/$1/apps/server/dist"; printf ready > "$runtime_parent/$1/.t3code-wsl-runtime-ready"; }',
        // SCIENT-FORK:END scient-wsl-runtime-cache
        "make_ready sha256-current",
        "make_ready sha256-previous",
        "make_ready sha256-active",
        "make_ready sha256-old",
        "make_ready sha256-locked",
        'mkdir -p "$runtime_parent/sha256-markerless" "$runtime_parent/versions"',
        'touch -d "1 minute ago" "$runtime_parent/sha256-previous"',
        'touch -d "4 minutes ago" "$runtime_parent/sha256-active"',
        'touch -d "3 minutes ago" "$runtime_parent/sha256-old"',
        'touch -d "2 minutes ago" "$runtime_parent/sha256-locked"',
        // SCIENT-FORK:START scient-wsl-runtime-cache
        holdRuntimeBusy('"$runtime_parent/sha256-active/apps/server/dist/bin.mjs"'),
        // SCIENT-FORK:END scient-wsl-runtime-cache
        holdInstallLock('"$runtime_parent/.sha256-locked.install.lock"'),
        `HOME="$home"`,
        "export HOME",
        buildWslRuntimePruneScript("sha256-current", null),
        'test -d "$runtime_parent/sha256-current"',
        'test -d "$runtime_parent/sha256-previous"',
        'test -d "$runtime_parent/sha256-active"',
        'test -d "$runtime_parent/sha256-locked"',
        'test -d "$runtime_parent/versions"',
        'test ! -e "$runtime_parent/sha256-old"',
        'test ! -e "$runtime_parent/sha256-markerless"',
        'rm -rf "$work"',
      ].join("\n"),
    );

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});

describe("parseResolvedPath", () => {
  it("preserves spaces and apostrophes in the resolved login-shell PATH", () => {
    const resolvedPath = "/home/test user/bin:/opt/test's tools/bin:/usr/bin:/bin";
    expect(parseResolvedPath(`nodePath:/usr/bin/node\nresolvedPath:${resolvedPath}\n`)).toBe(
      resolvedPath,
    );
  });

  it("accepts CRLF output without retaining the carriage return", () => {
    expect(parseResolvedPath("resolvedPath:/usr/local/bin:/usr/bin\r\n")).toBe(
      "/usr/local/bin:/usr/bin",
    );
  });
});

// Path.layer joins with POSIX separators here, so the test windir is a POSIX path.
const WSL_EXE = "/windows/System32/wsl.exe";
const STORE_SERVICE = "HKLM\\SYSTEM\\CurrentControlSet\\Services\\WSLService";
const INBOX_SERVICE = "HKLM\\SYSTEM\\CurrentControlSet\\Services\\LxssManager";
const SERVICES_ROOT = "HKLM\\SYSTEM\\CurrentControlSet\\Services";

const registrySpawner = (keys: ReadonlyArray<string>) =>
  ChildProcessSpawner.make((command) =>
    Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        stdout: Stream.empty,
        stderr: Stream.empty,
        all: Stream.empty,
        exitCode: Effect.succeed(
          ChildProcessSpawner.ExitCode(
            command._tag === "StandardCommand" &&
              command.command === "reg.exe" &&
              [SERVICES_ROOT, ...keys].some((key) => command.args.includes(key))
              ? 0
              : 1,
          ),
        ),
        exitStatus: Effect.succeed({
          _tag: "Exited",
          code: ChildProcessSpawner.ExitCode(
            command._tag === "StandardCommand" &&
              command.command === "reg.exe" &&
              [SERVICES_ROOT, ...keys].some((key) => command.args.includes(key))
              ? 0
              : 1,
          ),
        }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    ),
  );

const isAvailable = (
  policy?: Parameters<typeof DesktopManagedPolicy.layerTest>[0],
  serviceKeys: ReadonlyArray<string> = [STORE_SERVICE],
) =>
  makeIsAvailable("win32", "/windows").pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({ exists: (path) => Effect.succeed(path === WSL_EXE) }),
        Path.layer,
        DesktopManagedPolicy.layerTest(policy),
      ),
    ),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, registrySpawner(serviceKeys)),
  );

describe("makeIsAvailable", () => {
  it.effect("needs a registered WSL service, not just the System32 install stub", () =>
    Effect.gen(function* () {
      assert.isFalse(yield* isAvailable(undefined, []));
      assert.isTrue(yield* isAvailable(undefined, [INBOX_SERVICE]));
    }),
  );

  it.effect("keeps WSL when registry tools are disabled by policy and reg.exe cannot answer", () =>
    Effect.gen(function* () {
      const denied = new TextEncoder().encode(
        "ERROR: Registry editing has been disabled by your administrator.\r\n",
      );
      const blockedRegistry = ChildProcessSpawner.make(() =>
        Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            stdout: Stream.empty,
            stderr: Stream.make(denied),
            all: Stream.make(denied),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(1)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(1) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        ),
      );
      const available = yield* makeIsAvailable("win32", "/windows").pipe(
        Effect.provide(
          Layer.mergeAll(
            FileSystem.layerNoop({ exists: (path) => Effect.succeed(path === WSL_EXE) }),
            Path.layer,
            DesktopManagedPolicy.layerTest(undefined),
          ),
        ),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, blockedRegistry),
      );
      assert.isTrue(available);
    }),
  );

  it.effect("turns WSL off on a machine with a managed policy, even an invalid one", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* isAvailable());
      assert.isFalse(yield* isAvailable({ schemaVersion: 1, organization: "Example Corp" }));
      assert.isFalse(
        yield* isAvailable(new ManagedPolicyFileError({ path: "/test", reason: "bad JSON" })),
      );
    }),
  );
});

describe("windowsToWslPathImpl", () => {
  it.effect("runs wslpath without a shell so folder names stay one literal argument", () =>
    Effect.gen(function* () {
      const spawned: Array<ChildProcess.Command> = [];
      const stdout = Stream.make(new TextEncoder().encode("/mnt/c/a$b & c;(d)\n"));
      const spawner = ChildProcessSpawner.make((command) => {
        spawned.push(command);
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(1),
            stdout,
            stderr: Stream.empty,
            all: stdout,
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            stdin: Sink.drain,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
            unref: Effect.succeed(Effect.void),
          }),
        );
      });

      const converted = yield* windowsToWslPathImpl("Ubuntu", "C:\\a$b & c;(d)").pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );

      assert.deepStrictEqual(converted, Option.some("/mnt/c/a$b & c;(d)"));
      assert.lengthOf(spawned, 1);
      const [command] = spawned;
      assert(command?._tag === "StandardCommand");
      assert.strictEqual(command.command, "wsl.exe");
      assert.deepStrictEqual(command.args, [
        "-d",
        "Ubuntu",
        "--exec",
        "wslpath",
        "-u",
        "C:/a$b & c;(d)",
      ]);
    }),
  );
});
