import * as NodeOS from "node:os";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { officialClaudeAccountEnvironment } from "../../scient/providerLifecycle/ClaudeConnectionActions.ts";
import { makeClaudeEnvironment } from "./ClaudeHome.ts";

const fresh = {
  HOME: "/candidate/fresh-home",
  CLAUDE_CONFIG_DIR: "/candidate/fresh-home/.claude",
  SCIENT_DEV_FRESH_USER: "1",
  SCIENT_LOCAL_DEV_APP_MANAGED: "1",
  SCIENT_NEXT_DEVELOPMENT_STATE: "true",
  SCIENT_DEV_IDENTITY: "off",
};

const resolve = (platform: NodeJS.Platform, host: NodeJS.ProcessEnv, env = fresh) =>
  makeClaudeEnvironment({ homePath: "" }, env).pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Environment, host),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "keeps fresh Claude configuration separate while login and status can locate the macOS Keychain",
  () =>
    Effect.gen(function* () {
      const env = yield* resolve("darwin", fresh);
      expect(env.HOME).toBe(NodeOS.userInfo().homedir);
      expect(officialClaudeAccountEnvironment(env)).toMatchObject({
        HOME: NodeOS.userInfo().homedir,
        CLAUDE_CONFIG_DIR: fresh.CLAUDE_CONFIG_DIR,
      });
      expect(fresh.HOME).toBe("/candidate/fresh-home");
    }),
);

it.effect(
  "does not redirect other platforms, regular builds or environments without isolated Claude config",
  () =>
    Effect.gen(function* () {
      for (const platform of ["win32", "linux"] as const)
        expect(yield* resolve(platform, fresh)).toEqual(fresh);
      for (const name of [
        "SCIENT_DEV_FRESH_USER",
        "SCIENT_LOCAL_DEV_APP_MANAGED",
        "SCIENT_NEXT_DEVELOPMENT_STATE",
        "SCIENT_DEV_IDENTITY",
      ]) {
        expect(yield* resolve("darwin", { ...fresh, [name]: undefined })).toEqual(fresh);
      }
      const missing = { ...fresh, CLAUDE_CONFIG_DIR: "" };
      expect(yield* resolve("darwin", fresh, missing)).toEqual(missing);
    }),
);
