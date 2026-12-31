// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercise Windows and POSIX paths on either test host.
import * as NodePath from "node:path";
import { it, expect } from "vite-plus/test";
import {
  freshUserBackendEnv,
  scientPrimaryBackendEnv,
  scientWslBackendEnv,
} from "./scientBackendLaunch.ts";

it.each(["darwin", "win32"] as const)(
  "isolates provider discovery only for a fresh development candidate on %s",
  (platform) => {
    const windows = platform === "win32";
    const path = windows ? NodePath.win32 : NodePath.posix;
    const app = {
      platform,
      path,
      isDevelopment: true,
      baseDir: windows ? "E:\\Dev Test\\.scient-next" : "/checkout/.scient-next",
    };
    const env = {
      SCIENT_DEV_FRESH_USER: "1",
      SCIENT_DEV_ANTIGRAVITY_BROWSER: "1",
      SCIENT_DEV_IDENTITY: "off",
      SCIENT_LOCAL_DEV_APP_MANAGED: "1",
      OPENAI_API_KEY: "test-only",
      GOOGLE_API_KEY: "test-only",
      CLAUDE_CONFIG_DIR: "/owner/.claude",
      CODEX_HOME: "/owner/.codex",
      ...(windows
        ? {
            SystemRoot: "D:\\Windows",
            TEMP: "D:\\Temp",
            Path: "D:\\Owner\\bin",
            HOMEDRIVE: "D:",
            HOMEPATH: "\\Owner",
            APPDATA: "D:\\Owner\\Roaming",
            LOCALAPPDATA: "D:\\Owner\\Local",
          }
        : { PATH: "/owner/bin" }),
    };
    const release = { ...app, isDevelopment: false };
    expect(scientPrimaryBackendEnv(release).SCIENT_DESKTOP_ANTIGRAVITY_BROWSER).toBe("1");
    expect(scientPrimaryBackendEnv(app).SCIENT_DESKTOP_ANTIGRAVITY_BROWSER).toBeUndefined();
    expect(scientWslBackendEnv(release)).not.toHaveProperty("SCIENT_DESKTOP_ANTIGRAVITY_BROWSER");
    const fresh = freshUserBackendEnv(app, env);
    const home = path.join(app.baseDir, "fresh-home");
    expect(fresh).toMatchObject({
      SCIENT_DEV_ANTIGRAVITY_BROWSER: "1",
      HOME: home,
      USERPROFILE: home,
      CODEX_HOME: path.join(home, ".codex"),
      CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    });
    expect(fresh?.PATH.toLowerCase()).not.toContain("owner");
    expect(fresh).not.toHaveProperty("OPENAI_API_KEY");
    expect(fresh).not.toHaveProperty("GOOGLE_API_KEY");
    if (windows) {
      expect(fresh).toMatchObject({
        HOMEDRIVE: "E:",
        HOMEPATH: "\\Dev Test\\.scient-next\\fresh-home",
        APPDATA: home + "\\AppData\\Roaming",
        LOCALAPPDATA: home + "\\AppData\\Local",
        SystemRoot: "D:\\Windows",
        TEMP: "D:\\Temp",
        ComSpec: "D:\\Windows\\System32\\cmd.exe",
      });
      expect(fresh?.PATH.split(";")).toContain("D:\\Windows\\System32");
    }
    expect(
      freshUserBackendEnv(app, { ...env, SSH_CLIENT: "remote" })?.SCIENT_DEV_ANTIGRAVITY_BROWSER,
    ).toBeUndefined();
    expect(freshUserBackendEnv({ ...app, isDevelopment: false }, env)).toBeNull();
    expect(freshUserBackendEnv(app, { ...env, SCIENT_DEV_IDENTITY: "on" })).toBeNull();
    expect(freshUserBackendEnv(app, {})).toBeNull();
  },
);
