// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { resolveScientAgentArtifactPolicy } from "@scientfactory/provider-runtime";
import { ScientAgentSettings } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import {
  canonicalOmpExecutablePath,
  makeOmpExecutableGate,
  OmpExecutableGate,
  type OmpExecutableGateShape,
} from "../../provider/omp/OmpExecutableGate.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  makeScientAgentManagedRuntimeResolution,
  makeQualifiedManagedScientAgentRuntime,
  qualifyManagedScientAgentRuntime,
} from "./ScientAgentManagedRuntimeActions.ts";
import { ProviderConnectionActionError } from "./ProviderConnectionActions.ts";
import { scientAgentTarget } from "../../provider/scient/ScientAgentTarget.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const artifact = {
  ...resolveScientAgentArtifactPolicy({ platform: "darwin", arch: "arm64" })!,
  version: "0.1.0",
  url: "https://github.com/ScientFactory/scient-agent/releases/download/v0.1.0/scient-agent-darwin-arm64",
  checksum: { algorithm: "sha256" as const, digest: "a".repeat(64) },
  catalogRevision: "scient:0.1.0:test",
  size: 3,
};
const runtimeInfo = {
  product: "scient-agent",
  version: "0.1.0",
  upstream: { name: "oh-my-pi", version: "18.4.8" },
  rpcProtocolVersions: [1, 2],
};

/** Staging stubs: no network, no real binary. */
const dependencies = {
  download: async ({ destination }: { readonly destination: string }) => {
    await NodeFSP.mkdir(NodePath.dirname(destination), { recursive: true });
    await NodeFSP.writeFile(destination, "omp");
  },
  verify: async () => undefined,
  materialize: async (input: { readonly destination: string; readonly executablePath: string }) => {
    await NodeFSP.mkdir(input.destination, { recursive: true });
    const executable = NodePath.join(input.destination, input.executablePath);
    await NodeFSP.writeFile(executable, "#!/bin/sh\n", { mode: 0o755 });
    return executable;
  },
  smoke: async () => undefined,
};

/** Whether a plain (non-activation) process could lease the executable right now. */
const canLease = (gate: OmpExecutableGateShape, executable: string) =>
  canonicalOmpExecutablePath(executable).pipe(
    Effect.flatMap((identity) =>
      Effect.scoped(gate.acquireProcess(identity, { target: scientAgentTarget, kind: "one-shot" })),
    ),
    Effect.provide(NodeServices.layer),
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

describe("managed Scient Agent activation", () => {
  it.live(
    "recovers the real factory's download while retaining isolated smoke and RPC admission",
    () =>
      Effect.gen(function* () {
        const baseDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "scient-agent-download-factory-"),
        );
        const bytes = Buffer.from("synthetic executable");
        const candidate = {
          ...artifact,
          size: bytes.length,
          checksum: {
            algorithm: "sha256" as const,
            digest: NodeCrypto.createHash("sha256").update(bytes).digest("hex"),
          },
        };
        const gate = yield* makeOmpExecutableGate({ processWaitTimeout: "20 millis" });
        const fetch = vi
          .fn()
          .mockResolvedValueOnce(new Response("unavailable", { status: 500 }))
          .mockResolvedValueOnce(
            new Response(bytes, { headers: { "content-length": String(bytes.length) } }),
          );
        const events: string[] = [];
        vi.stubGlobal("fetch", fetch);
        try {
          const runtime = yield* makeQualifiedManagedScientAgentRuntime({
            baseDir,
            environment: { OPENAI_API_KEY: "canary" },
            dependencies: {
              smoke: async (executable, _args, _name, env) => {
                expect(await NodeFSP.readFile(executable)).toEqual(bytes);
                expect(env?.OPENAI_API_KEY).toBeUndefined();
                expect(env?.HOME).not.toBe(baseDir);
                events.push("smoke");
              },
            },
            qualification: (input) =>
              Effect.gen(function* () {
                expect(yield* canLease(gate, input.executablePath)).toBe(false);
                const identity = yield* canonicalOmpExecutablePath(input.executablePath).pipe(
                  Effect.provide(NodeServices.layer),
                );
                const activation = input.activations.find((held) => held.identity === identity);
                expect(activation).toBeDefined();
                yield* Effect.scoped(
                  gate.acquireProcess(identity, {
                    target: scientAgentTarget,
                    kind: "one-shot",
                    activation,
                  }),
                ).pipe(Effect.orDie);
                events.push("qualification");
              }),
          }).pipe(
            Effect.provideService(OmpExecutableGate, gate),
            Effect.provide(NodeServices.layer),
          );
          yield* Effect.promise(() =>
            runtime.install({
              artifact: candidate,
              signal: new AbortController().signal,
              beforeActivate: async () => {
                events.push("admission");
              },
            }),
          );
          expect(fetch).toHaveBeenCalledTimes(2);
          expect(events).toEqual(["smoke", "admission", "qualification"]);
          expect(yield* Effect.promise(() => runtime.status(candidate))).toMatchObject({
            installed: true,
            selected: true,
            activeVersion: "0.1.0",
          });
          expect(yield* canLease(gate, runtime.launchPath(candidate))).toBe(true);
        } finally {
          vi.unstubAllGlobals();
          NodeFS.rmSync(baseDir, { recursive: true, force: true });
        }
      }),
  );

  it.live(
    "holds the executable from after the activation window through commit, without deadlocking its own qualification",
    () =>
      Effect.gen(function* () {
        const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-managed-"));
        const gate = yield* makeOmpExecutableGate({ processWaitTimeout: "20 millis" });
        const smokeDirectories: Array<string> = [];
        const events: Array<string> = [];
        try {
          const runtime = yield* makeQualifiedManagedScientAgentRuntime({
            baseDir,
            environment: {
              HOME: baseDir,
              SCIENT_AGENT_ROOT: baseDir,
              SCIENT_AGENT_DIR: baseDir,
              PI_CODING_AGENT_DIR: baseDir,
              OPENAI_API_KEY: "canary",
            },
            dependencies: {
              ...dependencies,
              smoke: async (_executable, _args, _name, env, options) => {
                expect(env?.SCIENT_AGENT_ROOT).toBe(NodePath.join(env!.HOME!, "scient-agent"));
                expect(env?.HOME).not.toBe(baseDir);
                expect(env?.OPENAI_API_KEY).toBeUndefined();
                expect(env?.SCIENT_AGENT_DIR).toBeUndefined();
                expect(env?.PI_CODING_AGENT_DIR).toBeUndefined();
                expect(options?.cwd).toBe(env?.HOME);
                smokeDirectories.push(env!.HOME!);
              },
            },
            qualification: (input) =>
              Effect.gen(function* () {
                // A new process for the staged executable waits and fails...
                events.push(`qualify:plain=${yield* canLease(gate, input.executablePath)}`);
                // ...while the activation's own qualification process is admitted.
                const identity = yield* canonicalOmpExecutablePath(input.executablePath).pipe(
                  Effect.provide(NodeServices.layer),
                );
                const activation = input.activations.find((held) => held.identity === identity);
                yield* Effect.scoped(
                  gate.acquireProcess(identity, {
                    target: scientAgentTarget,
                    kind: "one-shot",
                    activation,
                  }),
                ).pipe(Effect.orDie);
                events.push("qualify:own=true");
              }),
          }).pipe(
            Effect.provideService(OmpExecutableGate, gate),
            Effect.provide(NodeServices.layer),
          );
          const executable = runtime.launchPath(artifact);
          const services = yield* Effect.context<never>();
          const install = () =>
            Effect.promise(() =>
              runtime.install({
                artifact,
                signal: new AbortController().signal,
                beforeActivate: async () => {
                  // The provider runtime manager's idle window runs before the hold.
                  events.push(
                    // oxlint-disable-next-line t3code/no-manual-effect-runtime-in-tests -- beforeActivate is the managed runtime's Promise hook; the probe must run inside it.
                    `window:plain=${await Effect.runPromiseWith(services)(canLease(gate, executable))}`,
                  );
                },
              }),
            );

          yield* install();
          // A repair re-activates the same version in place: same identity.
          yield* install();
          expect(events).toEqual([
            "window:plain=true",
            "qualify:plain=false",
            "qualify:own=true",
            "window:plain=true",
            "qualify:plain=false",
            "qualify:own=true",
          ]);
          // Released after commit.
          expect(yield* canLease(gate, executable)).toBe(true);
          expect(smokeDirectories).toHaveLength(2);
          for (const directory of smokeDirectories)
            expect(NodeFS.existsSync(directory)).toBe(false);
        } finally {
          NodeFS.rmSync(baseDir, { recursive: true, force: true });
        }
      }),
  );

  it.live("fails the activation while a conversation still holds the managed executable", () =>
    Effect.gen(function* () {
      const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-managed-"));
      const gate = yield* makeOmpExecutableGate();
      try {
        const runtime = yield* makeQualifiedManagedScientAgentRuntime({
          baseDir,
          environment: {},
          dependencies,
          qualification: () => Effect.void,
        }).pipe(Effect.provideService(OmpExecutableGate, gate), Effect.provide(NodeServices.layer));
        yield* Effect.promise(() =>
          runtime.install({ artifact, signal: new AbortController().signal }),
        );
        const identity = yield* canonicalOmpExecutablePath(runtime.launchPath(artifact)).pipe(
          Effect.provide(NodeServices.layer),
        );
        const conversation = yield* Scope.make();
        yield* gate
          .acquireProcess(identity, { target: scientAgentTarget, kind: "session" })
          .pipe(Effect.provideService(Scope.Scope, conversation));
        const failure = yield* Effect.promise(() =>
          runtime.install({ artifact, signal: new AbortController().signal }).then(
            () => undefined,
            (cause: unknown) => cause,
          ),
        );
        expect(String(failure)).toContain("open conversation");
        // The previous runtime stays selected.
        const status = yield* Effect.promise(() => runtime.status(artifact));
        expect(status.installed && status.selected).toBe(true);
        yield* Scope.close(conversation, Exit.void);
        yield* Effect.promise(() =>
          runtime.install({ artifact, signal: new AbortController().signal }),
        );
      } finally {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
      }
    }),
  );
});

const decodeScientAgentSettings = Schema.decodeEffect(ScientAgentSettings);

/** Records every spawned command and answers `--runtime-info` like Scient Agent. */
const recordingSpawner = (spawned: Array<ChildProcess.StandardCommand>) =>
  ChildProcessSpawner.make((command) => {
    spawned.push(command as ChildProcess.StandardCommand);
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.map(Effect.succeed(ChildProcessSpawner.ExitCode(0)), (code) => ({
          _tag: "Exited" as const,
          code,
        })),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make(JSON.stringify(runtimeInfo))),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

/** The environment a spawned child would really see. */
const effectiveChildEnvironment = (command: ChildProcess.StandardCommand) => ({
  ...(command.options.extendEnv === false ? {} : process.env),
  ...command.options.env,
});

// A leak would copy the server's real process environment, so the canaries go there rather
// than through HostProcess.Environment. Returns the restore.
const setServerCanaries = () => {
  const names = ["T3CODE_PROBE_CANARY", "SCIENT_PROBE_CANARY"] as const;
  for (const name of names) process.env[name] = "server-internal";
  return () => {
    for (const name of names) delete process.env[name];
  };
};

/** A custom OMP executable, a gate and a resolution with a recording spawner. */
const probeFixture = Effect.fn("probeFixture")(function* () {
  const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-probe-"));
  const executable = NodePath.join(baseDir, "bin", "scient-agent");
  NodeFS.mkdirSync(NodePath.dirname(executable), { recursive: true });
  NodeFS.writeFileSync(executable, "#!/bin/sh\n", { mode: 0o755 });
  const gate = yield* makeOmpExecutableGate({ processWaitTimeout: "50 millis" });
  const spawned: Array<ChildProcess.StandardCommand> = [];
  const resolve = makeScientAgentManagedRuntimeResolution({
    settings: yield* decodeScientAgentSettings({ binaryPath: executable, enabled: true }),
    baseDir,
    // The driver passes the already filtered Scient Agent process environment.
    environment: {
      PATH: (yield* HostProcess.Environment).PATH ?? "",
      HOME: baseDir,
      SCIENT_AGENT_ROOT: NodePath.join(baseDir, "native-state"),
    },
    spawner: recordingSpawner(spawned),
    managedInstallationAllowed: false,
  }).pipe(Effect.provideService(OmpExecutableGate, gate));
  const identity = yield* canonicalOmpExecutablePath(executable).pipe(
    Effect.provide(NodeServices.layer),
  );
  const versionProbes = () => spawned.filter((command) => command.args.includes("--runtime-info"));
  return { baseDir, gate, identity, resolve, versionProbes };
});

describe("configured Scient Agent health probe", () => {
  it.live("does not run the executable while a runtime change holds it", () =>
    Effect.gen(function* () {
      const { baseDir, gate, identity, resolve, versionProbes } = yield* probeFixture();
      try {
        const activation = yield* Scope.make();
        yield* gate
          .acquireActivation(identity, { target: scientAgentTarget })
          .pipe(Effect.provideService(Scope.Scope, activation));
        const during = yield* resolve;
        expect(versionProbes()).toEqual([]);
        expect(during.summary.source).toBe("unknown");
        yield* Scope.close(activation, Exit.void);

        const after = yield* resolve;
        expect(versionProbes()).toHaveLength(1);
        expect(after.summary.source).toBe("custom");
      } finally {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
      }
    }),
  );

  it.live("runs with the filtered OMP environment, never the server's internals", () =>
    Effect.gen(function* () {
      const { baseDir, resolve, versionProbes } = yield* probeFixture();
      const restoreServerEnvironment = setServerCanaries();
      try {
        expect((yield* resolve).summary.source).toBe("custom");
        const [probe] = versionProbes();
        expect(probe?.options.extendEnv).toBe(false);
        const names = Object.keys(effectiveChildEnvironment(probe!));
        expect(names.filter((name) => /^(T3CODE|SCIENT)_/iu.test(name))).toEqual([
          "SCIENT_AGENT_ROOT",
        ]);
      } finally {
        NodeFS.rmSync(baseDir, { recursive: true, force: true });
        restoreServerEnvironment();
      }
    }),
  );
});

/**
 * Stands in for Scient Agent's RPC startup: like the real binary, it exits with
 * "No models available" unless its agent directory defines a model.
 */
const FAKE_SCIENT_WITHOUT_LOGINS = `
const fs = require("node:fs");
const path = require("node:path");
if (process.argv.includes("--runtime-info")) {
  process.stdout.write(JSON.stringify(${JSON.stringify(runtimeInfo)}) + "\\n");
  process.exit(0);
}
const agent = path.join(process.env.SCIENT_AGENT_ROOT ?? "", "agent");
if (!fs.existsSync(path.join(agent, "models.yml"))) {
  process.stderr.write("No models available. Use /login or set an API key environment variable.\\n");
  process.exit(1);
}
process.stdout.write(JSON.stringify({ type: "ready", protocolVersion: 1, supportedProtocolVersions: [1, 2], maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 }) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (!line.trim()) continue;
    const request = JSON.parse(line);
    const data = request.type === "negotiate_protocol"
      ? { protocolVersion: 2, maxFrameBytes: 1048576, maxReassembledFrameBytes: 67108864 }
      : { isStreaming: false, isCompacting: false };
    process.stdout.write(JSON.stringify({ id: request.id, type: "response", command: request.type, success: true, data }) + "\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

describe("managed Scient Agent activation check", () => {
  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "gives Scient Agent a model in its isolated home, so a machine without sign-ins qualifies",
    () =>
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-qualify-"));
        try {
          const executable = NodePath.join(root, "scient-agent");
          NodeFS.writeFileSync(executable, `#!${process.execPath}\n${FAKE_SCIENT_WITHOUT_LOGINS}`, {
            mode: 0o755,
          });
          const cwd = NodePath.join(root, "work");
          NodeFS.mkdirSync(cwd);
          yield* qualifyManagedScientAgentRuntime({
            executablePath: executable,
            expectedVersion: "0.1.0",
            cwd,
            environment: { PATH: (yield* HostProcess.Environment).PATH ?? "", HOME: root },
            activations: [],
          }).pipe(
            Effect.provideServiceEffect(OmpExecutableGate, makeOmpExecutableGate()),
            Effect.provide(NodeServices.layer),
          );
          const agent = NodePath.join(cwd, "qualification-home", "scient-agent", "agent");
          expect(NodeFS.readFileSync(NodePath.join(agent, "models.yml"), "utf8")).toContain(
            "auth: none",
          );
          expect(NodeFS.readFileSync(NodePath.join(agent, "config.yml"), "utf8")).toContain(
            "- ollama",
          );
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );
});

it.live("rolls back a failed RPC check and removes only the native installation", () =>
  Effect.gen(function* () {
    const baseDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-rollback-"));
    const gate = yield* makeOmpExecutableGate();
    let failQualification = false;
    try {
      const runtime = yield* makeQualifiedManagedScientAgentRuntime({
        baseDir,
        environment: {},
        dependencies,
        qualification: () =>
          failQualification
            ? Effect.fail(new ProviderConnectionActionError({ message: "incompatible RPC" }))
            : Effect.void,
      }).pipe(Effect.provideService(OmpExecutableGate, gate), Effect.provide(NodeServices.layer));
      const sentinelPaths = [
        NodePath.join(baseDir, "state", "scient-agent", "instances", "scient", "agent.db"),
        NodePath.join(baseDir, "state", "scient-agent-sessions", "conversation.jsonl"),
        NodePath.join(baseDir, "provider-runtimes", "omp", "state.json"),
      ];
      for (const file of sentinelPaths) {
        NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
        NodeFS.writeFileSync(file, "keep");
      }
      yield* Effect.promise(() =>
        runtime.install({ artifact, signal: new AbortController().signal }),
      );
      failQualification = true;
      const candidate = { ...artifact, version: "0.2.0", catalogRevision: "scient:0.2.0:test" };
      const rejected = yield* Effect.promise(() =>
        runtime.install({ artifact: candidate, signal: new AbortController().signal }).then(
          () => false,
          () => true,
        ),
      );
      expect(rejected).toBe(true);
      const status = yield* Effect.promise(() => runtime.status(candidate));
      expect(status).toMatchObject({ activeVersion: "0.1.0", selected: true, installed: true });
      expect(status.launchPath).toBe(runtime.launchPath(artifact));
      expect(NodeFS.existsSync(runtime.launchPath(candidate))).toBe(false);
      yield* Effect.promise(() => runtime.remove());
      expect(NodeFS.existsSync(runtime.launchPath(artifact))).toBe(false);
      for (const file of sentinelPaths) expect(NodeFS.readFileSync(file, "utf8")).toBe("keep");
    } finally {
      NodeFS.rmSync(baseDir, { recursive: true, force: true });
    }
  }),
);

for (const { name, info, expectedVersion } of [
  { name: "another product", info: { ...runtimeInfo, product: "omp" }, expectedVersion: "0.1.0" },
  { name: "an unexpected version", info: runtimeInfo, expectedVersion: "0.2.0" },
  {
    name: "no RPC v2",
    info: { ...runtimeInfo, rpcProtocolVersions: [1] },
    expectedVersion: "0.1.0",
  },
]) {
  it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    `refuses ${name} during activation qualification`,
    () =>
      Effect.gen(function* () {
        const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-agent-invalid-"));
        try {
          const executable = NodePath.join(root, "scient-agent");
          NodeFS.writeFileSync(
            executable,
            `#!${process.execPath}\n${FAKE_SCIENT_WITHOUT_LOGINS.replace(encodeJson(runtimeInfo), encodeJson(info))}`,
            { mode: 0o755 },
          );
          const result = yield* qualifyManagedScientAgentRuntime({
            executablePath: executable,
            expectedVersion,
            cwd: root,
            environment: { PATH: (yield* HostProcess.Environment).PATH ?? "" },
            activations: [],
          }).pipe(
            Effect.provideServiceEffect(OmpExecutableGate, makeOmpExecutableGate()),
            Effect.provide(NodeServices.layer),
            Effect.exit,
          );
          expect(Exit.isFailure(result)).toBe(true);
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }),
  );
}
