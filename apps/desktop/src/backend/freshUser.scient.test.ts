import { it, expect } from "vite-plus/test";
import { freshUserBackendEnv } from "./scientBackendLaunch.ts";
it("isolates provider discovery from the owner's shell only for the fresh development candidate", () => {
  const env = {
    SCIENT_DEV_FRESH_USER: "1",
    SCIENT_DEV_IDENTITY: "off",
    SCIENT_LOCAL_DEV_APP_MANAGED: "1",
    PATH: "/owner/bin",
    OPENAI_API_KEY: "test-only",
    CLAUDE_CONFIG_DIR: "/owner/.claude",
    CODEX_HOME: "/owner/.codex",
  };
  const app = { isDevelopment: true, baseDir: "/checkout/.scient-next" };
  const fresh = freshUserBackendEnv(app, env);
  expect(fresh?.HOME).toBe("/checkout/.scient-next/fresh-home");
  expect(fresh?.CODEX_HOME).toBe(fresh?.HOME + "/.codex");
  expect(fresh?.CLAUDE_CONFIG_DIR).toBe(fresh?.HOME + "/.claude");
  expect(fresh?.PATH).not.toContain("/owner");
  expect(fresh).not.toHaveProperty("OPENAI_API_KEY");
  expect(freshUserBackendEnv({ ...app, isDevelopment: false }, env)).toBeNull();
  expect(freshUserBackendEnv(app, { ...env, SCIENT_DEV_IDENTITY: "on" })).toBeNull();
  expect(freshUserBackendEnv(app, {})).toBeNull();
});
