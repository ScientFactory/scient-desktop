// oxlint-disable effecttsgo/node-builtin-import -- builds real worktree layouts on disk.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { createDevRunnerEnv } from "./dev-runner.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("dev-runner", (it) => {
  describe("createDevRunnerEnv", () => {
    it.effect("uses an isolated candidate home and disables browser auto-open", () =>
      Effect.gen(function* () {
        const env = yield* createDevRunnerEnv({
          mode: "dev",
          baseEnv: {},
          serverOffset: 0,
          webOffset: 0,
          t3Home: undefined,
          browser: undefined,
          autoBootstrapProjectFromCwd: undefined,
          logWebSocketEvents: undefined,
          host: undefined,
          port: undefined,
          devUrl: undefined,
        });

        const candidateHome = NodePath.join(NodeOS.homedir(), ".scient-next");
        assert.equal(env.T3CODE_HOME, candidateHome);
        assert.equal(env.SCIENT_NEXT_HOME, candidateHome);
        assert.equal(env.SCIENT_NEXT_SAFETY_ENVELOPE, "true");
        assert.equal(env.T3CODE_NO_BROWSER, "1");
      }),
    );
  });
});
