import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as SshAuth from "@t3tools/ssh/auth";
import { resolveRemoteT3CliPackageSpec } from "@t3tools/ssh/command";
import * as SshTunnel from "@t3tools/ssh/tunnel";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import serverPackageJson from "../../../server/package.json" with { type: "json" };

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as DesktopSshEnvironment from "./DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "./DesktopSshPasswordPrompts.ts";

// regression: 7eda6ba5fc [codex] Migrate desktop shell and SSH Effect services (#3194) - sole guard: dropping the prompt-error mapping or its cause passed every other desktop test (upstream deleted this file in #22589)
it.effect("preserves prompt presentation diagnostics through the desktop service", () => {
  const cause = new DesktopSshPasswordPrompts.DesktopSshPromptPresentationError({
    requestId: "prompt-1",
    destination: "devbox",
    operation: "send-prompt-request",
    cause: new Error("renderer send failed"),
  });
  return Effect.gen(function* () {
    const service = yield* DesktopSshEnvironment.make;
    const error = yield* service
      .ensureEnvironment({
        alias: "devbox",
        hostname: "devbox.example",
        username: null,
        port: null,
      })
      .pipe(Effect.flip);
    assert.equal(error._tag, "SshPasswordPromptError");
    if (error._tag !== "SshPasswordPromptError") throw new Error("Unexpected SSH error");
    assert.equal(error.message, "Scient window is not available for SSH authentication.");
    assert.strictEqual(error.cause, cause);
    assert.equal(cause.message, "Failed to present SSH password prompt for devbox.");
    assert.equal(cause.operation, "send-prompt-request");
  }).pipe(
    Effect.provideService(SshTunnel.SshEnvironmentManager, {
      ensureEnvironment: () =>
        Effect.gen(function* () {
          const prompt = yield* SshAuth.SshPasswordPrompt;
          yield* prompt.request({
            destination: "devbox",
            username: null,
            prompt: "Password:",
            attempt: 1,
          });
          return yield* Effect.die("Unexpected successful password prompt");
        }),
      disconnectEnvironment: () => Effect.void,
      finishTunnelClaim: () => Effect.die("Unexpected SSH tunnel claim"),
      closeAllTunnels: Effect.void,
      markTunnelsUnverified: Effect.void,
    }),
    Effect.provide(
      Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor)({ onSimpleEvent: () => Effect.void }),
    ),
    Effect.provideService(DesktopSshPasswordPrompts.DesktopSshPasswordPrompts, {
      request: () => Effect.fail(cause),
      resolve: () => Effect.void,
    }),
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NodeHttpClient.layerUndici,
        NetService.layer,
      ),
    ),
    Effect.scoped,
  );
});

const packagedEnvironment = DesktopEnvironment.DesktopEnvironment.pipe(
  Effect.provide(
    DesktopEnvironment.layer({
      dirname: "/Applications/T3 Code.app/Contents/Resources/app.asar/dist-electron",
      homeDirectory: "/Users/alice",
      platform: "darwin",
      processArch: "arm64",
      appVersion: "0.0.22",
      appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
      isPackaged: true,
      resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest({})),
      ),
    ),
  ),
);

// The remote runs this release's Scient server package; a T3 mirror's archive is ignored.
it.effect("runs the Scient server published with this release, not a mirror's archive", () =>
  Effect.gen(function* () {
    const environment = yield* packagedEnvironment;

    const runner = DesktopSshEnvironment.resolveDesktopSshCliRunner(environment, {
      T3CODE_RELEASE_BASE_URL: "https://mirror.example.com/t3code",
    });

    const packageSpec = resolveRemoteT3CliPackageSpec({ appVersion: "0.0.22" });
    assert.isDefined(packageSpec);
    assert.deepStrictEqual(runner, {
      packageSpec,
      nodeEngineRange: serverPackageJson.engines.node,
    });
  }),
);
