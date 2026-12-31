// SCIENT-OWNED: the parts of the backend launch configuration that Scient adds.
// DesktopBackendConfiguration.ts calls these from short marked lines.
import type * as Path from "effect/Path";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { SCIENT_ANALYTICS_METADATA_ENV_NAMES } from "./scientAnalyticsMetadata.ts";

export const WSL_CANDIDATE_ENV_NAMES = [
  ...SCIENT_ANALYTICS_METADATA_ENV_NAMES,
  "T3CODE_HOME",
  "SCIENT_NEXT_HOME",
  "SCIENT_NEXT_DEVELOPMENT_STATE",
  "SCIENT_NEXT_SAFETY_ENVELOPE",
] as const;

function syncTexNavigatorBinaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "synctex.exe" : "synctex";
}

export const resolveSyncTexNavigatorPath = Effect.fn(
  "desktop.backendConfiguration.resolveSyncTexNavigatorPath",
)(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const binaryName = syncTexNavigatorBinaryName(environment.platform);
  const platformKey = `${environment.platform}-${environment.processArch}`;
  const candidates = environment.isDevelopment
    ? [
        environment.path.join(
          environment.rootDir,
          "native/synctex-runtime",
          platformKey,
          binaryName,
        ),
      ]
    : environment.isPackaged
      ? [environment.path.join(environment.resourcesPath, "synctex-runtime", binaryName)]
      : environment.resolveResourcePathCandidates(
          environment.path.join("synctex-runtime", binaryName),
        );

  for (const candidate of candidates) {
    if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      return Option.some(candidate);
    }
  }

  return Option.none<string>();
});

interface ScientBackendEnvInput {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
}

// Keep provider discovery and credential directories local without changing
// Electron's access to the user's default browser.
export function freshUserBackendEnv(
  environment: ScientBackendEnvInput & {
    readonly platform: NodeJS.Platform;
    readonly path: Pick<Path.Path, "join" | "parse">;
  },
  env: NodeJS.ProcessEnv = process.env,
) {
  if (
    !environment.isDevelopment ||
    env.SCIENT_LOCAL_DEV_APP_MANAGED !== "1" ||
    env.SCIENT_DEV_FRESH_USER !== "1" ||
    env.SCIENT_DEV_IDENTITY !== "off"
  )
    return null;
  const windows = environment.platform === "win32";
  const { path } = environment;
  const home = path.join(environment.baseDir, "fresh-home");
  const homeDrive = path.parse(home).root.slice(0, -1);
  const systemRoot = env.SystemRoot ?? env.SYSTEMROOT ?? env.WINDIR ?? "C:\\Windows";
  const system = path.join(systemRoot, "System32");
  return {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CODEX_HOME: path.join(home, ".codex"),
    ...(windows
      ? {
          // Leave the owner's discovery paths out while retaining Windows shell and URL handling.
          SystemRoot: systemRoot,
          WINDIR: systemRoot,
          SystemDrive: path.parse(systemRoot).root.slice(0, 2),
          // Windows can inherit these from the parent even with a replacement environment.
          HOMEDRIVE: homeDrive,
          HOMEPATH: home.slice(homeDrive.length),
          ComSpec: path.join(system, "cmd.exe"),
          PATH: [
            system,
            systemRoot,
            path.join(system, "Wbem"),
            path.join(system, "WindowsPowerShell", "v1.0"),
          ].join(";"),
          PATHEXT: ".COM;.EXE;.BAT;.CMD",
          TEMP: env.TEMP ?? env.TMP,
          TMP: env.TMP ?? env.TEMP,
          USERNAME: env.USERNAME,
          APPDATA: path.join(home, "AppData", "Roaming"),
          LOCALAPPDATA: path.join(home, "AppData", "Local"),
        }
      : {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          TMPDIR: env.TMPDIR,
          USER: env.USER,
          SHELL: "/bin/zsh",
        }),
    LANG: env.LANG,
    SCIENT_DEV_FRESH_USER: "1",
    SCIENT_DEV_IDENTITY: "off",
    SCIENT_LOCAL_DEV_APP_MANAGED: "1",
    SCIENT_DEV_SIGN_IN_AGENT: env.SCIENT_DEV_SIGN_IN_AGENT,
    // The fresh environment drops SSH markers, so check them before filtering.
    SCIENT_DEV_ANTIGRAVITY_BROWSER:
      env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY
        ? undefined
        : env.SCIENT_DEV_ANTIGRAVITY_BROWSER,
  };
}

/** Environment entries the primary backend gets on top of the inherited ones. */
export function scientPrimaryBackendEnv(environment: ScientBackendEnvInput) {
  return {
    // Keep the server's derived state directory identical to the
    // desktop-owned data directory. The server still understands
    // T3CODE_HOME for upstream compatibility, but Scient launches use the
    // established Scient compatibility alias explicitly.
    T3CODE_HOME: environment.baseDir,
    SCIENT_NEXT_HOME: environment.baseDir,
    SCIENT_NEXT_DEVELOPMENT_STATE: environment.isDevelopment ? "true" : undefined,
    SCIENT_DESKTOP_ANTIGRAVITY_BROWSER: environment.isDevelopment ? undefined : "1",
    SCIENT_DEV_SCRATCH_ROOT: environment.isDevelopment
      ? process.env.SCIENT_DEV_SCRATCH_ROOT
      : undefined,
    SCIENT_NEXT_SAFETY_ENVELOPE: SCIENT_DESKTOP_IDENTITY.safetyEnvelopeMarker,
  };
}

/** Environment entries the WSL backend gets on top of the inherited ones. */
export function scientWslBackendEnv(environment: Pick<ScientBackendEnvInput, "isDevelopment">) {
  return {
    // Keep WSL state on the Linux filesystem and outside any installed T3
    // home. The server expands this POSIX path against the distro HOME.
    T3CODE_HOME: "~/.scient-next",
    SCIENT_NEXT_HOME: "~/.scient-next",
    SCIENT_NEXT_DEVELOPMENT_STATE: environment.isDevelopment ? "true" : undefined,
    SCIENT_NEXT_SAFETY_ENVELOPE: SCIENT_DESKTOP_IDENTITY.safetyEnvelopeMarker,
  };
}
