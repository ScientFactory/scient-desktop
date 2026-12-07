import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import { SERVICE_ENV_FILE } from "./cloud/serviceProtocol.ts";
import { main } from "./serviceLauncher.ts";

it.layer(NodeServices.layer)("Scient service launcher", (it) => {
  it.effect("starts the server on the launcher's home, whatever SCIENT_NEXT_HOME says", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "scient-service-launcher-home-" });
      const versionDir = path.join(root, "runtime", "versions", "1.0.0");
      const entryPath = path.join(versionDir, "node_modules", "t3", "dist", "bin.mjs");
      yield* fs.makeDirectory(path.dirname(entryPath), { recursive: true });
      yield* fs.writeFileString(
        entryPath,
        `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./home", import.meta.url), process.env.SCIENT_NEXT_HOME ?? "");
process.exit(0);
`,
      );
      yield* fs.writeFileString(path.join(versionDir, ".install-complete"), "1.0.0\n");
      yield* fs.writeFileString(
        path.join(root, "runtime", "service-state.json"),
        JSON.stringify({ protocol: 4, activeVersion: "1.0.0" }),
      );
      yield* fs.writeFileString(
        path.join(root, SERVICE_ENV_FILE),
        `SCIENT_NEXT_HOME=${path.join(root, "from-service-env")}\n`,
      );

      vi.stubEnv("T3CODE_HOME", root);
      vi.stubEnv("SCIENT_NEXT_HOME", path.join(root, "ambient"));
      yield* Effect.promise(() =>
        expect(main()).rejects.toThrow("Active child exited unexpectedly (0)."),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));

      assert.equal(yield* fs.readFileString(path.join(path.dirname(entryPath), "home")), root);
    }),
  );
});
