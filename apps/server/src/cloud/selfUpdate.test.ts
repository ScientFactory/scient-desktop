import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
// SCIENT-FORK:START the progress-stream test awaits the whole update result.
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type {
  ServerSelfUpdateError,
  ServerSelfUpdateResult,
  ServerUpdateRefusal,
} from "@t3tools/contracts/server";
// SCIENT-FORK:END
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerConfig from "../config.ts";
import * as DesktopAppUpdate from "../desktopUpdate/DesktopAppUpdate.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as BootService from "./bootService.ts";
import * as ServiceLauncherClient from "./serviceLauncherClient.ts";
import { pinnedRuntimePaths } from "./pinnedRuntime.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "./serviceProtocol.ts";
import * as ServerSelfUpdate from "./selfUpdate.ts";

interface HarnessOptions {
  readonly httpClient?: HttpClient.HttpClient;
  readonly versions?: readonly string[];
  readonly mode?: "web" | "desktop";
  readonly managed?: boolean;
  readonly launcherProtocol?: 3 | typeof SERVICE_LAUNCHER_PROTOCOL;
  /** What the staged release's preflight refuses with; null when it is ready. */
  readonly blocked?: (command: string) => {
    readonly version: string;
    readonly reason: string;
    readonly untilRestart?: boolean;
  } | null;
  readonly preflightDuration?: Duration.Input;
  readonly preflightStarted?: Deferred.Deferred<void>;
  readonly beforeDownload?: Effect.Effect<void>;
  readonly requestUpdate?: ServiceLauncherClient.ServiceLauncherClient["Service"]["requestUpdate"];
  readonly desktopAppUpdate?: DesktopAppUpdate.DesktopAppUpdate["Service"];
  readonly policy?: ManagedPolicyDocument;
}

const makeHarness = Effect.fn("test.make_self_update_harness")(function* (
  options: HarnessOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-self-update-test-" });
  const order: string[] = [];
  const urls: string[] = [];
  const preflightProtocols: Array<string | undefined> = [];
  const runner = ProcessRunner.ProcessRunner.of({
    run: (input) =>
      Effect.gen(function* () {
        if (input.command === "busctl") {
          // No user bus: the unit directory falls back to XDG_CONFIG_HOME or ~/.config.
          return {
            stdout: "",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(1),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }
        if (input.command === "npm") {
          // SCIENT-FORK: block the retained installer fixture instead of an upstream archive.
          if (options.beforeDownload) yield* options.beforeDownload;
          const packageSpec = input.args.at(-1) ?? "";
          urls.push(packageSpec);
          if (
            !(options.versions ?? ["1.1.0"]).some((version) =>
              packageSpec.includes(`/v${version}/`),
            )
          ) {
            return {
              stdout: "",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(1),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }
          order.push("install");
          const prefix = input.args[input.args.indexOf("--prefix") + 1];
          if (prefix === undefined) return yield* Effect.die("missing npm prefix");
          const entry = path.join(prefix, "node_modules", "t3", "dist", "bin.mjs");
          yield* fs.makeDirectory(path.dirname(entry), { recursive: true }).pipe(Effect.orDie);
          yield* fs.writeFileString(entry, "export {};\n").pipe(Effect.orDie);
          return {
            stdout: "",
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }
        if (options.preflightStarted) yield* Deferred.succeed(options.preflightStarted, undefined);
        if (options.preflightDuration !== undefined) {
          // Like the real runner, fail once the caller's timeout elapses.
          const timeout = Duration.fromInputUnsafe(input.timeout ?? "60 seconds");
          const finished = yield* Effect.sleep(options.preflightDuration).pipe(
            Effect.timeoutOption(timeout),
          );
          if (finished._tag === "None") {
            return yield* new ProcessRunner.ProcessTimeoutError({
              command: input.command,
              argumentCount: input.args.length,
              timeoutMs: Duration.toMillis(timeout),
            });
          }
        }
        order.push("preflight");
        // Like a release, report back the launcher protocol the server named.
        const named = input.args[input.args.indexOf("--launcher-protocol") + 1];
        preflightProtocols.push(named);
        const blocked = options.blocked?.(input.args[0] ?? "") ?? null;
        const result =
          blocked !== null
            ? { status: "blocked", ...blocked }
            : { status: "ready", version: "1.1.0", launcherProtocol: Number(named) };
        return {
          stdout: JSON.stringify(result),
          stderr: "",
          code: ChildProcessSpawner.ExitCode(0),
          timedOut: false,
          stdoutTruncated: false,
          stderrTruncated: false,
          stdoutInvalidUtf8: false,
          stderrInvalidUtf8: false,
        };
      }),
  });
  const managed = options.managed ?? true;
  const launcher = ServiceLauncherClient.ServiceLauncherClient.of({
    managed,
    protocol: managed ? (options.launcherProtocol ?? SERVICE_LAUNCHER_PROTOCOL) : undefined,
    requestUpdate:
      options.requestUpdate ??
      (() =>
        Effect.sync(() => {
          order.push("accept");
          return "launcher-id";
        })),
    prepareTrial: () => Effect.undefined,
  });
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  const refusedUpdates = yield* SubscriptionRef.make<ReadonlyArray<ServerUpdateRefusal>>([]);
  const selfUpdate = yield* ServerSelfUpdate.make().pipe(
    Effect.provideService(ServerSelfUpdate.RefusedUpdates, refusedUpdates),
    Effect.provideService(
      HttpClient.HttpClient,
      options.httpClient ?? HttpClient.make(() => Effect.die("unexpected release lookup")),
    ),
    Effect.provideService(ProcessRunner.ProcessRunner, runner),
    Effect.provideService(ServiceLauncherClient.ServiceLauncherClient, launcher),
    Effect.provideService(
      DesktopAppUpdate.DesktopAppUpdate,
      options.desktopAppUpdate ?? {
        available: false,
        run: () => Effect.die("unexpected desktop app update run"),
      },
    ),
    // SCIENT-FORK: npm runs the server package under Node, on any platform.
    Effect.provideService(HostProcess.ExecutablePath, "/usr/bin/node"),
    Effect.provide(
      Layer.merge(
        ServerConfig.layer({ ...config, mode: options.mode ?? "web" }),
        ManagedPolicy.layerTest(options.policy),
      ),
    ),
  );
  return { selfUpdate, refusedUpdates, order, urls, baseDir, preflightProtocols };
});

it.layer(NodeServices.layer)("server self update", (it) => {
  // SCIENT-FORK: Scient installs the server package with npm; there is no release download to retry.

  // regression: #34502 a remote update never replaces the launcher, so it can be older than the server
  it.effect("names its launcher's protocol to the staged preflight, not its own", () =>
    Effect.gen(function* () {
      const { selfUpdate, preflightProtocols, baseDir } = yield* makeHarness({
        launcherProtocol: 3,
      });
      yield* TestClock.setTime(5_000);
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" })).updateId).toBe("launcher-id");
      expect(preflightProtocols).toEqual(["3"]);
      // That launcher holds no lock between its servers; SSH launches wait on this marker instead.
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      expect(
        JSON.parse(
          yield* fs.readFileString(path.join(baseDir, "runtime", "desktop-update-in-progress")),
        ),
      ).toEqual({ startedAt: 5_000, expiresAt: 65_000 });
    }),
  );

  it.effect("refuses every update when the managed policy turns updates off", () =>
    Effect.gen(function* () {
      const policy: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "Example Corp",
        limits: { updates: { mode: "off" } },
      };
      const service = yield* makeHarness({ policy });
      const desktop = yield* makeHarness({
        mode: "desktop",
        policy,
        desktopAppUpdate: {
          available: true,
          run: () => Effect.die("unexpected desktop app update run"),
          commit: () => Effect.never,
        },
      });
      for (const harness of [service, desktop]) {
        expect(
          (yield* harness.selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip)).reason,
        ).toBe("Example Corp manages Scient updates.");
      }
      yield* TestClock.adjust("1 hour");
      expect([...service.urls, ...desktop.urls]).toEqual([]);
      expect([...service.order, ...desktop.order]).toEqual([]);
    }),
  );

  it.effect("lets a user start an update, but only to stable without nightly", () =>
    Effect.gen(function* () {
      const { selfUpdate, order, urls } = yield* makeHarness({
        policy: {
          schemaVersion: 1,
          organization: "Example Corp",
          limits: {
            updates: {
              mode: "auto",
              allowNightly: false,
              feedUrl: "https://updates.example.com/scient/",
            },
          },
        },
      });
      expect(
        (yield* selfUpdate.update({ targetVersion: "1.2.0-nightly.20261028.1" }).pipe(Effect.flip))
          .reason,
      ).toBe("Example Corp manages Scient updates. Only stable releases can be installed.");
      expect(order).toEqual([]);
      // The mirror publishes only 1.1.0's server package.
      expect((yield* selfUpdate.update({ targetVersion: "1.2.0" }).pipe(Effect.flip)).reason).toBe(
        "Could not install Scient server 1.2.0 from Example Corp's update mirror. Check that it publishes v1.2.0/scient-server-1.2.0.tgz.",
      );
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" })).updateId).toBe("launcher-id");
      // npm installs the package from the policy's mirror, not GitHub.
      expect(urls).toEqual([
        "https://updates.example.com/scient/v1.2.0/scient-server-1.2.0.tgz",
        "https://updates.example.com/scient/v1.1.0/scient-server-1.1.0.tgz",
      ]);
    }),
  );

  it.effect("delegates desktop-managed updates to the desktop app when available", () =>
    Effect.gen(function* () {
      const stages: string[] = [];
      const { selfUpdate, order } = yield* makeHarness({
        mode: "desktop",
        desktopAppUpdate: {
          available: true,
          run: (reportProgress, target) => {
            expect(target).toEqual({ targetVersion: "1.1.0" });
            return reportProgress("downloading").pipe(
              Effect.andThen(reportProgress("installing")),
              Effect.as({ targetVersion: "1.2.0", method: "desktop-app" as const }),
            );
          },
          commit: () => Effect.never,
        },
      });
      const result = yield* selfUpdate.update({ targetVersion: "1.1.0" }, (stage) =>
        Effect.sync(() => void stages.push(stage)),
      );
      expect(result).toEqual({ targetVersion: "1.2.0", method: "desktop-app" });
      expect(stages).toEqual(["downloading", "installing"]);
      expect(order).toEqual([]);
    }),
  );

  it.effect("allows only one update at a time", () =>
    Effect.gen(function* () {
      const requested = yield* Deferred.make<void>();
      const accepted = yield* Deferred.make<string>();
      const { selfUpdate } = yield* makeHarness({
        requestUpdate: () =>
          Deferred.succeed(requested, undefined).pipe(Effect.andThen(Deferred.await(accepted))),
      });
      const first = yield* Effect.forkChild(selfUpdate.update({ targetVersion: "1.1.0" }), {
        startImmediately: true,
      });
      yield* Deferred.await(requested);
      expect((yield* selfUpdate.update({ targetVersion: "1.1.1" }).pipe(Effect.flip)).reason).toBe(
        "A server update is already in progress.",
      );
      yield* Deferred.succeed(accepted, "launcher-id");
      expect((yield* Fiber.join(first)).updateId).toBe("launcher-id");
    }),
  );

  it.effect("stages the runtime without asking the launcher to restart", () =>
    Effect.gen(function* () {
      const { selfUpdate, order } = yield* makeHarness();
      expect(yield* selfUpdate.update({ targetVersion: "1.1.0", stageOnly: true })).toEqual({
        targetVersion: "1.1.0",
        method: "boot-service",
      });
      expect(order).toEqual(["install", "preflight"]);
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" })).updateId).toBe("launcher-id");
      expect(order).toEqual(["install", "preflight", "preflight", "accept"]);
    }),
  );

  it.effect(
    "an update during a background mirror download shares the archive and restarts once",
    () =>
      Effect.gen(function* () {
        const downloading = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { selfUpdate, order, urls } = yield* makeHarness({
          policy: {
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { updates: { mode: "auto", feedUrl: "https://updates.example.com/" } },
          },
          beforeDownload: Deferred.succeed(downloading, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
          httpClient: HttpClient.make((request) =>
            request.url.startsWith("https://updates.example.com/latest")
              ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("version: 1.1.0")))
              : Effect.die("unexpected release lookup"),
          ),
        });
        yield* TestClock.adjust("1 minute");
        yield* Deferred.await(downloading);
        expect(order).toEqual([]);
        const install = yield* Effect.forkChild(selfUpdate.update({ targetVersion: "1.1.0" }), {
          startImmediately: true,
        });
        yield* Deferred.succeed(release, undefined);
        expect((yield* Fiber.join(install)).updateId).toBe("launcher-id");
        expect(urls).toEqual(["https://updates.example.com/v1.1.0/scient-server-1.1.0.tgz"]);
        expect(order).toEqual(["install", "preflight", "preflight", "accept"]);
      }),
  );

  const stagingFrom = (latest: () => string) => ({
    policy: {
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { updates: { mode: "auto", feedUrl: "https://updates.example.com/" } },
    } as const,
    // SCIENT-FORK:START — the mirror serves packages installed by npm.
    versions: ["1.1.0", "1.2.0"],
    httpClient: HttpClient.make((request) =>
      request.url.startsWith("https://updates.example.com/latest")
        ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response(`version: ${latest()}`)))
        : Effect.die("unexpected release lookup"),
    ),
    // SCIENT-FORK:END
  });

  it.effect("reports every release staging refuses until a restart, and downloads each once", () =>
    Effect.gen(function* () {
      let latest = "1.1.0";
      const { refusedUpdates, order } = yield* makeHarness({
        ...stagingFrom(() => latest),
        blocked: () => ({ version: latest, reason: "old launcher", untilRestart: true }),
      });
      const refusedCount = (count: number) =>
        SubscriptionRef.changes(refusedUpdates).pipe(
          Stream.filter((refusals) => refusals.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
      yield* TestClock.adjust("1 minute");
      yield* refusedCount(1);
      yield* TestClock.adjust("1 hour");
      latest = "1.2.0";
      yield* TestClock.adjust("1 hour");
      expect(yield* refusedCount(2)).toEqual([
        { targetVersion: "1.1.0", reason: "old launcher" },
        { targetVersion: "1.2.0", reason: "old launcher" },
      ]);
      expect(order).toEqual(["install", "preflight", "install", "preflight"]);
    }),
  );

  // regression: #66309 the releases an old launcher refused were published without `untilRestart`
  it.effect("asks its own preflight whether an unmarked refusal lasts", () =>
    Effect.gen(function* () {
      const { refusedUpdates } = yield* makeHarness({
        ...stagingFrom(() => "1.1.0"),
        blocked: (command) =>
          command.replaceAll("\\", "/").includes(`/versions/${packageJson.version}/`)
            ? { version: packageJson.version, reason: "own reason", untilRestart: true }
            : { version: "1.1.0", reason: "old launcher" },
      });
      yield* TestClock.adjust("1 minute");
      const refusals = yield* SubscriptionRef.changes(refusedUpdates).pipe(
        Stream.filter((refusals) => refusals.length > 0),
        Stream.runHead,
      );
      expect(Option.getOrThrow(refusals)).toEqual([
        { targetVersion: "1.1.0", reason: "old launcher" },
      ]);
    }),
  );

  it.effect("still installs a release that staging could not check", () =>
    Effect.gen(function* () {
      const checked = yield* Deferred.make<void>();
      let readable = false;
      const { selfUpdate, refusedUpdates } = yield* makeHarness({
        ...stagingFrom(() => "1.1.0"),
        blocked: () => {
          if (readable) return null;
          readable = true;
          Deferred.doneUnsafe(checked, Effect.void);
          return { version: "1.1.0", reason: "Could not read this database", untilRestart: false };
        },
      });
      yield* TestClock.adjust("1 minute");
      yield* Deferred.await(checked);
      // Waits for staging to finish: both hold the runtime's install lock.
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" })).updateId).toBe("launcher-id");
      expect(yield* SubscriptionRef.get(refusedUpdates)).toEqual([]);
    }),
  );

  // SCIENT-FORK:START regression: 296e08ded07 wait for the detached update (marker publish included)
  // before teardown; awaiting only the launcher handoff flaked in CI.
  it.effect("keeps preparing after the progress stream closes", () =>
    Effect.gen(function* () {
      const releaseDownload = yield* Deferred.make<void>();
      const sawDownloading = yield* Deferred.make<void>();
      const finished = yield* Deferred.make<ServerSelfUpdateResult, ServerSelfUpdateError>();
      const { selfUpdate, order } = yield* makeHarness({
        beforeDownload: Deferred.await(releaseDownload),
      });
      // Settles only after the whole update, including its marker publish, has finished.
      const tracked: ServerSelfUpdate.ServerSelfUpdate["Service"] = {
        ...selfUpdate,
        update: (input, reportProgress, onHandoffAccepted) =>
          selfUpdate
            .update(input, reportProgress, onHandoffAccepted)
            .pipe(Effect.onExit((exit) => Deferred.done(finished, exit))),
      };

      const consumed = yield* ServerSelfUpdate.updateProgressStream(tracked, {
        targetVersion: "1.1.0",
      }).pipe(
        Stream.tap((event) =>
          event.type === "progress" && event.stage === "downloading"
            ? Deferred.succeed(sawDownloading, undefined)
            : Effect.void,
        ),
        Stream.runDrain,
        Effect.forkChild,
      );

      yield* Deferred.await(sawDownloading);
      yield* Fiber.interrupt(consumed);
      expect((yield* selfUpdate.update({ targetVersion: "1.2.0" }).pipe(Effect.flip)).reason).toBe(
        "A server update is already in progress.",
      );

      yield* Deferred.succeed(releaseDownload, undefined);
      expect(yield* Deferred.await(finished)).toEqual({
        targetVersion: "1.1.0",
        method: "boot-service",
        updateId: "launcher-id",
      });
      // Scient stages a server update by installing its package.
      expect(order).toEqual(["install", "preflight", "accept"]);
      expect((yield* selfUpdate.update({ targetVersion: "1.1.0" }).pipe(Effect.flip)).reason).toBe(
        "A server update is already in progress.",
      );
    }),
  );
  // SCIENT-FORK:END
});

it.layer(NodeServices.layer)("pruning runtimes on start", (it) => {
  const staleVersion = "0.0.1";
  const otherProcesses = ProcessRunner.ProcessRunner.of({
    run: () =>
      Effect.succeed({
        stdout: "p42\nftxt\nn/bin/sh\n",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });

  const pruneOnStart = Effect.fn("test.prune_on_start")(function* (input: {
    readonly executable: "own runtime" | "elsewhere";
    readonly managed?: boolean;
    readonly symlinkedHome?: boolean;
    // SCIENT-FORK: Node-hosted runtimes are recognised by their script argument.
    readonly ambiguousEntry?: boolean;
    readonly servicePlistStarts?: string;
    readonly servicePlistThroughLink?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-prune-on-start-" });
    const realHome = path.join(tempDir, "home");
    const baseDir = input.symlinkedHome ? path.join(tempDir, "linked-home") : realHome;
    const versionsDir = path.join(baseDir, "runtime", "versions");
    yield* TestClock.setTime(24 * 60 * 60 * 1000);
    for (const version of [
      staleVersion,
      packageJson.version,
      ...(input.managed ? ["1.0.0", "1.1.0"] : []),
    ]) {
      const directory = path.join(realHome, "runtime", "versions", version);
      yield* fs.makeDirectory(directory, { recursive: true });
      // SCIENT-FORK:START a Scient runtime is a Node package entry, not a `t3` executable.
      const { entryPath } = pinnedRuntimePaths(path, realHome, version);
      yield* fs.makeDirectory(path.dirname(entryPath), { recursive: true });
      yield* fs.writeFileString(entryPath, "export {};\n");
      // SCIENT-FORK:END
      const sentinel = path.join(directory, ".install-complete");
      yield* fs.writeFileString(sentinel, `${version}\n`);
      yield* fs.utimes(sentinel, 0, 0);
    }
    if (input.symlinkedHome) yield* fs.symlink(realHome, baseDir);
    const userHome = path.join(tempDir, "user");
    if (input.servicePlistStarts !== undefined) {
      const agentsDir = path.join(userHome, "Library", "LaunchAgents");
      yield* fs.makeDirectory(agentsDir, { recursive: true });
      const programHome = input.servicePlistThroughLink
        ? path.join(tempDir, "alias-home")
        : baseDir;
      if (input.servicePlistThroughLink) yield* fs.symlink(realHome, programHome);
      // SCIENT-FORK:START — Scient's launch agent starts the app's Node with the stable launcher
      // copy, so it names no runtime version for pruning to keep.
      yield* fs.writeFileString(
        path.join(agentsDir, BootService.BOOT_SERVICE_PLIST_FILE),
        BootService.renderBootServicePlist(
          {
            nodePath: "/usr/local/bin/node",
            launcherPath: path.join(programHome, "runtime", "service-launcher.mjs"),
            baseDir: programHome,
            logPath: path.join(programHome, "userdata", "logs", "boot-service.log"),
            unitPath: path.join(agentsDir, BootService.BOOT_SERVICE_PLIST_FILE),
          },
          { homeDir: userHome, environmentPath: "/usr/bin" },
        ),
      );
      // SCIENT-FORK:END
    }
    // SCIENT-FORK:START the running server is Node plus its runtime's script argument.
    const runningEntry =
      input.executable === "own runtime"
        ? yield* fs.realPath(pinnedRuntimePaths(path, baseDir, packageJson.version).entryPath)
        : path.join(tempDir, "development", "bin.mjs");
    const removed = yield* ServerSelfUpdate.pruneRuntimes({
      baseDir,
      managed: input.managed ?? false,
    }).pipe(
      Effect.provideService(HostProcess.ExecutablePath, "/usr/local/bin/node"),
      Effect.provideService(HostProcess.IsExecutable, false),
      Effect.provideService(HostProcess.Arguments, [
        "/usr/local/bin/node",
        input.ambiguousEntry ? "./bin.mjs" : runningEntry,
      ]),
      // SCIENT-FORK:END
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(HostProcess.HomeDirectory, userHome),
      Effect.provideService(ProcessRunner.ProcessRunner, otherProcesses),
    );
    return { removed, remaining: (yield* fs.readDirectory(versionsDir)).toSorted() };
  });

  // The SSH launcher runs `t3 serve` straight from the pinned runtime, with no boot service.
  it.effect("prunes for a server started from its home's pinned runtime", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "own runtime" });
      expect(removed).toEqual([staleVersion]);
      expect(remaining).toEqual([packageJson.version]);
    }),
  );

  it.effect("prunes for a boot-service server wherever it runs from", () =>
    Effect.gen(function* () {
      const { remaining } = yield* pruneOnStart({ executable: "elsewhere", managed: true });
      expect(remaining).toEqual([packageJson.version, "1.1.0"].toSorted());
    }),
  );

  // SCIENT-FORK:START — T3's launch agent names a versioned runtime that pruning must keep.
  // Scient's names the app's Node and the stable launcher, so the stale runtime still goes.
  it.effect.each([{ name: "", throughLink: false }])(
    "prunes past a stopped service's launch agent$name",
    ({ throughLink }) =>
      Effect.gen(function* () {
        const { removed, remaining } = yield* pruneOnStart({
          executable: "own runtime",
          servicePlistStarts: staleVersion,
          servicePlistThroughLink: throughLink,
        });
        expect(removed).toEqual([staleVersion]);
        expect(remaining).toEqual([packageJson.version]);
      }),
  );
  // SCIENT-FORK:END

  it.effect("leaves runtimes alone for an unmanaged server started elsewhere", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({ executable: "elsewhere" });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );

  // SCIENT-FORK:START a relative script names no runtime, so pruning must not guess one.
  it.effect("does not infer an unmanaged runtime from a relative script argument", () =>
    Effect.gen(function* () {
      const { removed, remaining } = yield* pruneOnStart({
        executable: "own runtime",
        ambiguousEntry: true,
      });
      expect(removed).toEqual([]);
      expect(remaining).toEqual([staleVersion, packageJson.version].toSorted());
    }),
  );
  // SCIENT-FORK:END
});

it("a host crosses tracks only to a release that knows its whole database", () => {
  const cross = (
    serverVersion: string,
    targetVersion: string,
    targetDatabaseMigration: number | undefined,
    databaseMigration = 72,
  ) =>
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion,
      targetVersion,
      targetDatabaseMigration,
      databaseMigration: () => databaseMigration,
    });
  const nightly = "0.1.4-nightly.20261027.3796";

  expect(cross(nightly, "0.1.4", 72)).toBeNull();
  // Another client moved this host to a newer Nightly after the switch was planned.
  expect(cross(nightly, "0.1.4", 72, 73)).toContain("does not support yet");
  expect(cross(nightly, "0.1.4", undefined)).toContain("Cannot confirm");
  // A Stable tag can carry a migration the latest Nightly lacks.
  expect(cross("0.1.4", nightly, 72, 73)).toContain("does not support yet");
  expect(cross("0.1.3", "0.1.4", undefined)).toBeNull();
  // A database that exists but cannot be read proves nothing.
  expect(
    ServerSelfUpdate.trackSwitchBlockReason({
      serverVersion: nightly,
      targetVersion: "0.1.4",
      targetDatabaseMigration: 72,
      databaseMigration: () => undefined,
    }),
  ).toContain("Cannot confirm");
});
