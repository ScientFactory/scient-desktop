import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeNet from "node:net";
import * as NodeSqlite from "node:sqlite";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { captureLauncher, runLauncher } from "./launcherTestHarness.ts";
import * as SshTunnel from "./tunnel.ts";
import {
  buildRemoteScientHomeMigrationScript,
  SCIENT_HOME_MIGRATION_REQUIRED,
} from "./scientRemoteHome.ts";

describe("Scient remote runner", () => {
  it("shell-quotes package specs in the remote t3 runner", () => {
    const script = SshTunnel.buildRemoteT3RunnerScript({
      packageSpec: "t3@nightly; touch /tmp/t3-owned",
    });

    assert.include(
      script,
      "require_installed_t3_cli npx --yes --allow-scripts='node-pty@1.1.0,msgpackr-extract@3.0.4' --package 't3@nightly; touch /tmp/t3-owned'",
    );
    assert.include(
      script,
      "require_installed_t3_cli npm exec --yes --allow-scripts='node-pty@1.1.0,msgpackr-extract@3.0.4' --package 't3@nightly; touch /tmp/t3-owned'",
    );
    assert.include(script, 'exec "$T3_CLI_PATH" "$@"');
    assert.notInclude(script, "exec npx --yes t3@nightly; touch /tmp/t3-owned");
  });
});

const runScript = (
  home: string,
  args: ReadonlyArray<string>,
  options?: {
    path?: string;
    stdin?: Stream.Stream<Uint8Array>;
    onStderrLine?: (line: string) => Effect.Effect<void>;
  },
) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const hostEnv = yield* HostProcess.Environment;
    const child = yield* spawner.spawn(
      ChildProcess.make("sh", args, {
        env: { PATH: options?.path ?? hostEnv.PATH ?? "", HOME: home },
        extendEnv: false,
        ...(options?.stdin ? { stdin: { stream: options.stdin } } : {}),
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        child.stdout.pipe(
          Stream.decodeText(),
          Stream.runFold(
            () => "",
            (acc, chunk) => acc + chunk,
          ),
        ),
        child.stderr.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.tap((line) => options?.onStderrLine?.(line) ?? Effect.void),
          Stream.runFold(
            () => "",
            (acc, line) => `${acc}${line}\n`,
          ),
        ),
        child.exitCode.pipe(Effect.map(Number)),
      ],
      { concurrency: "unbounded" },
    );
    return { stdout, stderr, exitCode };
  });

describe("launch script", () => {
  const windowsHost = HostProcess.Platform.defaultValue() === "win32";
  it.effect.skipIf(windowsHost)(
    "explains how to recover an abandoned launch lock when the host cannot guard it",
    () =>
      Effect.gen(function* () {
        const withoutGuard = `command() {
  case "$*" in "-v flock" | "-v perl") return 1 ;; esac
  (unset -f command; command "$@")
}
`;
        const result = runLauncher(withoutGuard + (yield* captureLauncher), {
          launchLocks: { lock: "99999999\n", breakLock: "99999999\n" },
          allowFailure: true,
        });
        assert.equal(result.status, 1);
        assert.isTrue(result.breakLockExists);
        assert.include(result.stderr, "Cannot safely recover");
        assert.include(result.stderr, ".launch.lock.break and retry.");
      }),
  );

  const FAKE_SERVER = `const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
// --answer-once stalls every request after the first, like a busy server;
// --exit-after-answer exits right after the first answer.
const answerOnce = args.includes("--answer-once");
const exitAfterAnswer = args.includes("--exit-after-answer");
let answered = false;
const server = http.createServer((_request, response) => {
  if (answerOnce && answered) return;
  answered = true;
  response.end("ok", () => {
    if (exitAfterAnswer) process.exit(0);
  });
});
server.listen(Number(flag("--port")), "127.0.0.1", () => {
  const port = server.address().port;
  const userdata = path.join(flag("--base-dir"), "userdata");
  fs.mkdirSync(userdata, { recursive: true });
  fs.writeFileSync(
    path.join(userdata, "server-runtime.json"),
    JSON.stringify({
      version: 1,
      pid: process.pid,
      port,
      origin: "http://127.0.0.1:" + port,
      startedAt: new Date().toISOString(),
    }),
  );
  console.log(String(port));
});
`;

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  const freeLoopbackPort = Effect.callback<number>((resume) => {
    const server = NodeNet.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resume(Effect.succeed(typeof address === "object" && address ? address.port : 0)),
      );
    });
  });

  const isListening = (port: number) =>
    Effect.callback<boolean>((resume) => {
      const socket = NodeNet.connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resume(Effect.succeed(true));
      });
      socket.once("error", () => resume(Effect.succeed(false)));
    });

  const launchResult = (stdout: string) => JSON.parse(stdout.trim().split("\n").at(-1) ?? "");

  const prepareLaunch = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-launch-script-" });
    const home = `${root}/home`;
    const stateDir = `${home}/.scient-next/ssh-launch/test-state`;
    const fakeServer = `${root}/fake-t3.cjs`;
    const launch = `${root}/launch.sh`;
    yield* fs.makeDirectory(stateDir, { recursive: true });
    yield* fs.writeFileString(`${stateDir}/port`, `${yield* freeLoopbackPort}\n`);
    yield* fs.writeFileString(fakeServer, FAKE_SERVER);
    yield* fs.writeFileString(
      launch,
      SshTunnel.buildRemoteLaunchScript({ nodeScriptPath: fakeServer }),
    );
    const readManagedPid = fs
      .readFileString(`${stateDir}/pid`)
      .pipe(Effect.map((pid) => Number(pid.trim())));
    // Launched servers outlive the script, so stop each PID the script
    // recorded, including one it recorded just before a failed assertion.
    const launchedPids: Array<number> = [];
    yield* Effect.addFinalizer(() =>
      readManagedPid.pipe(
        Effect.map((pid) => [...launchedPids, pid]),
        Effect.orElseSucceed(() => launchedPids),
        Effect.map((pids) => {
          for (const pid of pids) {
            if (isAlive(pid)) process.kill(pid, "SIGKILL");
          }
        }),
      ),
    );
    const runLaunchScript = runScript(home, [launch, "test-state"]);
    const runLaunch = runLaunchScript.pipe(
      Effect.map((result) => {
        assert.equal(result.exitCode, 0, result.stderr);
        return launchResult(result.stdout);
      }),
    );
    const launchManaged = Effect.gen(function* () {
      const launched = yield* runLaunch;
      const pid = yield* readManagedPid;
      launchedPids.push(pid);
      assert.equal(launched.serverKind, "managed");
      return { launched, pid };
    });
    // An unreaped server runs under a parent that never waits on it, so once it
    // exits it lingers as a zombie.
    // SCIENT-FORK: `baseDir` starts it on another home, such as T3's ~/.t3.
    const startDefaultHomeServer = (
      flags: ReadonlyArray<string>,
      options?: { readonly unreaped?: boolean; readonly baseDir?: string },
    ) =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const baseDir = options?.baseDir ?? `${home}/.scient-next`;
        const args = [fakeServer, "serve", "--port", "0", "--base-dir", baseDir, ...flags];
        const server = yield* spawner.spawn(
          options?.unreaped
            ? ChildProcess.make("sh", ["-c", 'node "$@" & exec sleep 600', "sh", ...args])
            : ChildProcess.make("node", args),
        );
        const port = yield* server.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runHead,
        );
        return { port: Number(Option.getOrThrow(port)), exitCode: server.exitCode };
      });
    return {
      home,
      stateDir,
      launch,
      readManagedPid,
      runLaunchScript,
      runLaunch,
      launchManaged,
      startDefaultHomeServer,
    };
  });

  // SCIENT-FORK:START — Scient adopts only a server on its own home, and copies
  // an earlier Scient home out of T3's ~/.t3 once.
  it.effect.skipIf(windowsHost)("never adopts a server running on T3's ~/.t3", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { home, launchManaged, startDefaultHomeServer } = yield* prepareLaunch;
      const { port: t3Port } = yield* startDefaultHomeServer([], { baseDir: `${home}/.t3` });

      const { launched } = yield* launchManaged;
      assert.notEqual(launched.remotePort, t3Port);
      assert.isTrue(yield* isListening(t3Port));
      assert.isFalse(yield* fs.exists(`${home}/.t3/ssh-launch`));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(windowsHost)(
    "copies an earlier Scient home out of ~/.t3 after stopping its managed server",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { home, runLaunchScript, launchManaged, startDefaultHomeServer } =
          yield* prepareLaunch;
        yield* fs.remove(`${home}/.scient-next`, { recursive: true });
        const legacyState = `${home}/.t3/userdata`;
        const legacyLaunch = `${home}/.t3/ssh-launch/test-state`;
        yield* fs.makeDirectory(legacyState, { recursive: true });
        yield* fs.makeDirectory(legacyLaunch, { recursive: true });
        // Only Scient's ledger records ProjectlessThreads.
        const db = new NodeSqlite.DatabaseSync(`${legacyState}/statev2.sqlite`);
        db.exec(`CREATE TABLE effect_sql_migrations (
  migration_id integer PRIMARY KEY NOT NULL,
  created_at datetime NOT NULL DEFAULT current_timestamp,
  name VARCHAR(255) NOT NULL
);
INSERT INTO effect_sql_migrations (migration_id, name) VALUES (41, 'ProjectlessThreads');`);
        db.close();
        yield* fs.writeFileString(`${legacyState}/settings.json`, '{"fixture":true}\n');
        // The managed server an earlier Scient launcher left on ~/.t3.
        const { port: legacyPort, exitCode } = yield* startDefaultHomeServer([], {
          baseDir: `${home}/.t3`,
        });
        const legacyRuntime = JSON.parse(
          yield* fs.readFileString(`${legacyState}/server-runtime.json`),
        );
        yield* fs.writeFileString(`${legacyLaunch}/pid`, `${legacyRuntime.pid}\n`);
        yield* fs.writeFileString(`${legacyLaunch}/port`, `${legacyPort}\n`);
        yield* fs.writeFileString(`${legacyLaunch}/managed`, "managed\n");

        // The launch hands over before creating anything; the copy runs as
        // its own step, and the launch then runs again.
        const handover = yield* runLaunchScript;
        assert.equal(handover.exitCode, 0, handover.stderr);
        assert.equal(handover.stdout.trim(), SCIENT_HOME_MIGRATION_REQUIRED);
        assert.isFalse(yield* fs.exists(`${home}/.scient-next`));
        const migration = `${home}/../migrate.sh`;
        yield* fs.writeFileString(
          migration,
          buildRemoteScientHomeMigrationScript(SshTunnel.buildRemoteNodeEnvScript()),
        );
        const migrated = yield* runScript(home, [migration, "test-state"]);
        assert.equal(migrated.exitCode, 0, migrated.stderr);
        const stopped = yield* exitCode.pipe(Effect.flip);
        assert.equal(stopped.reason._tag, "Unknown");
        assert.include(
          String(stopped.reason.cause),
          "Process interrupted due to receipt of signal: 'SIGTERM'",
        );
        yield* launchManaged;
        assert.isFalse(yield* isListening(legacyPort));
        assert.equal(
          yield* fs.readFileString(`${home}/.scient-next/userdata/settings.json`),
          '{"fixture":true}\n',
        );
        assert.isTrue(yield* fs.exists(`${home}/.scient-next/userdata/statev2.sqlite`));
        // A copy, so an older Scient app still finds its data in ~/.t3.
        assert.isTrue(yield* fs.exists(`${legacyState}/settings.json`));
      }).pipe(Effect.provide(NodeServices.layer)),
  );
  // SCIENT-FORK:END
});
