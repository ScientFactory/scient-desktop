import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NetService from "@t3tools/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { afterEach, vi } from "vite-plus/test";

import { runCliWith } from "../binCli.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "scient connect --for",
  (it) => {
    it.effect("refuses before doing anything when this build has no Connect settings", () =>
      Effect.gen(function* () {
        // No relay or sign-in settings, so `hasCloudPublicConfig()` is false.
        vi.stubEnv("T3CODE_RELAY_URL", "");
        vi.stubEnv("T3CODE_CLERK_PUBLISHABLE_KEY", "");
        vi.stubEnv("T3CODE_CLERK_CLI_OAUTH_CLIENT_ID", "");
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-connect-request-" });

        const error = yield* runCliWith(
          ["connect", "--for", "someone@example.com", "--base-dir", baseDir],
          // The command is registered, as in a build that exposes it.
          { version: "0.0.0", cloudEnabled: true },
        ).pipe(Effect.flip);

        // regression: the gate read the function itself, which is always truthy, and went on
        // to install the relay client and file a request.
        assert.strictEqual(
          "userMessage" in error ? error.userMessage : String(error),
          "Scient Connect is unavailable in this build.",
        );
        // No relay client was installed for a request this build cannot make.
        assert.isFalse(yield* fs.exists(`${baseDir}/tools`));
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            Layer.fresh(TestConsole.layer),
            FetchHttpClient.layer,
          ),
        ),
      ),
    );
  },
);
