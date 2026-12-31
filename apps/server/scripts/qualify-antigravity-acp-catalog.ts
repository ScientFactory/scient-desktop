import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { detectManagedRuntimeTarget } from "@scientfactory/provider-runtime";
import { resolveAntigravityCliCatalogAsset } from "../src/scient/providerLifecycle/antigravityAcpCatalog.ts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { makeInstallerFilesystem } from "../src/provider/runtimeFilesystem.ts";
import { makeAntigravityInstallation } from "../src/provider/AntigravityInstallation.ts";
import * as ModelManifest from "../src/provider/ModelManifest.ts";
import { decodeBoundedCatalogJson } from "../src/scient/providerLifecycle/ManagedRuntimeCatalog.ts";

class AntigravityAcpQualificationError extends Schema.TaggedError<AntigravityAcpQualificationError>()(
  "AntigravityAcpQualificationError",
  { detail: Schema.String },
) {
  override get message() {
    return this.detail;
  }
}

const fail = (detail: string) => new AntigravityAcpQualificationError({ detail });

const main = Effect.gen(function* () {
  const index = process.argv.indexOf("--catalog");
  const catalogPath = index < 0 ? undefined : process.argv[index + 1];
  if (!catalogPath) return yield* fail("--catalog is required.");
  const fs = yield* FileSystem.FileSystem;
  const catalog = yield* fs
    .readFileString(catalogPath)
    .pipe(Effect.flatMap(decodeBoundedCatalogJson));
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const target = detectManagedRuntimeTarget({ platform, arch });
  // Resolve the actual candidate. A bundled fallback would qualify the wrong release.
  const asset = resolveAntigravityCliCatalogAsset(catalog, platform, arch, target.libc === "musl");
  if (!asset) return yield* fail(`No approved Antigravity ACP artifact for ${platform}-${arch}.`);
  const baseDir = yield* makeInstallerFilesystem(fs, platform).makeTempDirectoryScoped({
    prefix: "scient-antigravity-acp-qualification-",
  });
  const installation = yield* makeAntigravityInstallation({
    baseDir,
    releaseAsset: asset,
    qualifyGoogleSignIn: true,
  });
  const started = yield* installation.start;
  const terminal = yield* installation.changes.pipe(
    Stream.filter(
      (state) =>
        state.operationId === started.operationId &&
        ["succeeded", "failed", "cancelled"].includes(state.phase),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
  if (terminal.phase !== "succeeded")
    return yield* fail(terminal.message ?? "ACP installation did not succeed.");
  yield* installation.selectManaged;
  const executable = yield* installation.resolve();
  if (
    executable.version !== asset.version ||
    executable.source !== "managed" ||
    executable.harnessPath !== null ||
    executable.executablePath !== terminal.executablePath
  ) {
    return yield* fail("ACP installed release identity does not match its qualified candidate.");
  }
  // agy prints help to stderr on macOS. Check both streams, without opening a login page.
  yield* Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const child = yield* spawner.spawn(
      ChildProcess.make(executable.executablePath, ["acp", "--help"], {
        env: { AGY_CLI_DISABLE_AUTO_UPDATE: "true" },
        cwd: baseDir,
        stdin: "ignore",
        forceKillAfter: "2 seconds",
      }),
    );
    const [help, exit] = yield* Effect.all(
      [collectUint8StreamText({ stream: child.all, maxBytes: 64 * 1024 }), child.exitCode],
      { concurrency: "unbounded" },
    );
    if (Number(exit) !== 0 || help.truncated || !/^\s*--login(?:\s|$)/mu.test(help.text))
      return yield* fail("Antigravity did not advertise the Google sign-in code fallback.");
  }).pipe(Effect.scoped, Effect.timeout("30 seconds"));
  // Exercise repair and a fresh service resolving the durable activation record.
  const repaired = yield* installation.startRelease(asset);
  const repairedState = yield* installation.changes.pipe(
    Stream.filter(
      (state) =>
        state.operationId === repaired.operationId &&
        ["succeeded", "failed", "cancelled"].includes(state.phase),
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
  if (repairedState.phase !== "succeeded")
    return yield* fail(repairedState.message ?? "ACP repair did not succeed.");
  const reopened = yield* makeAntigravityInstallation({ baseDir, releaseAsset: asset });
  const restored = yield* reopened.resolve();
  if (
    restored.executablePath !== executable.executablePath ||
    restored.source !== "managed" ||
    restored.harnessPath !== null ||
    restored.version !== asset.version
  ) {
    return yield* fail("ACP activation did not survive a service restart.");
  }
  yield* reopened.remove();
  if (yield* fs.exists(installation.managedDirectory))
    return yield* fail("ACP qualification runtime was not removed.");
  yield* Effect.sync(() =>
    process.stdout.write(
      `Antigravity CLI ACP ${asset.version} passed native ${platform}-${arch} install, initialize, Google sign-in capability checks, repair, activation recovery and removal.\n`,
    ),
  );
});

await Effect.runPromise(
  main.pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        FetchHttpClient.layer,
        // Withdrawal checks read the bundled manifest; qualification needs no server state.
        ModelManifest.layerTest,
      ),
    ),
  ),
);
