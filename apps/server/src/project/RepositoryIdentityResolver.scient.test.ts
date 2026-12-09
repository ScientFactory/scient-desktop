import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import * as ProcessRunner from "../processRunner.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processRunner = yield* ProcessRunner.ProcessRunner;
    return yield* processRunner.run({
      command: "git",
      args: ["-C", cwd, ...args],
    });
  }).pipe(Effect.provide(ProcessRunner.layer));

it.layer(NodeServices.layer)("RepositoryIdentityResolverLive (Scient)", (it) => {
  it.effect("redacts credentials from a fork origin before publishing its identity", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "scient-repository-identity-redaction-",
      });
      yield* git(cwd, ["init"]);
      yield* git(cwd, [
        "remote",
        "add",
        "origin",
        "https://fixture-user:fixture-password@github.com/julius/t3code-fork.git?token=fixture-query",
      ]);
      yield* git(cwd, ["remote", "add", "upstream", "https://github.com/T3Tools/t3code.git"]);
      const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
      const identity = yield* resolver.resolve(cwd);
      assert.deepStrictEqual(identity?.origin, {
        canonicalKey: "github.com/julius/t3code-fork",
        remoteUrl: "https://github.com/julius/t3code-fork.git",
        displayName: "julius/t3code-fork",
      });
      const published = JSON.stringify(identity);
      assert.notInclude(published, "fixture-user");
      assert.notInclude(published, "fixture-password");
      assert.notInclude(published, "fixture-query");
    }).pipe(Effect.provide(RepositoryIdentityResolver.layer)),
  );
});
