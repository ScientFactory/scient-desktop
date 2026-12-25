import type {
  DesktopAppBranding,
  DesktopAppStageLabel,
  DesktopRuntimeArch,
  DesktopRuntimeInfo,
} from "@t3tools/contracts/ipc";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import { resolveLinuxDesktopEntryName } from "./DesktopEarlyElectronStartup.ts";
import { resolveDesktopBaseDir, resolveDesktopStateDir } from "./DesktopStatePaths.ts";
import { isBetaDesktopVersion, isNightlyDesktopVersion } from "../updates/updateChannels.ts";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { CLIENT_SETTINGS_FILE_NAME } from "@t3tools/shared/clientSettingsFile";
import type { OtlpProtocol } from "@t3tools/shared/observability";

export interface MakeDesktopEnvironmentInput {
  readonly dirname: string;
  readonly homeDirectory: string;
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly appVersion: string;
  readonly appPath: string;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly runningUnderArm64Translation: boolean;
}

export class DesktopEnvironment extends Context.Service<
  DesktopEnvironment,
  {
    readonly path: Path.Path;
    readonly dirname: string;
    readonly platform: NodeJS.Platform;
    readonly processArch: string;
    readonly isPackaged: boolean;
    readonly isDevelopment: boolean;
    // SCIENT-FORK: only the dev runner requests a quiet launch.
    readonly quietDevLaunch: boolean;
    readonly appVersion: string;
    readonly appPath: string;
    readonly resourcesPath: string;
    readonly homeDirectory: string;
    readonly appDataDirectory: string;
    readonly userDataDirectoryOverride: string | undefined;
    readonly baseDir: string;
    readonly configuredT3Home: Option.Option<string>;
    readonly stateDir: string;
    readonly desktopSettingsPath: string;
    readonly clientSettingsPath: string;
    readonly savedEnvironmentRegistryPath: string;
    readonly serverSettingsPath: string;
    readonly logDir: string;
    readonly browserArtifactsDir: string;
    readonly rootDir: string;
    readonly appRoot: string;
    readonly serverRoot: string;
    readonly backendEntryPath: string;
    readonly clientAssetsDir: string;
    readonly backendCwd: string;
    readonly preloadPath: string;
    readonly previewPickPreloadPath: string;
    // SCIENT-FORK:START — Chrome extensions in the browser (docs/internals/browser-extensions.md).
    readonly browserExtensionPreloadPath: string;
    // SCIENT-FORK:END
    readonly compileCachePath: string;
    readonly appUpdateYmlPath: string;
    readonly devServerUrl: Option.Option<URL>;
    readonly devRemoteT3ServerEntryPath: Option.Option<string>;
    readonly configuredBackendPort: Option.Option<number>;
    readonly commitHashOverride: Option.Option<string>;
    readonly otlpTracesUrl: Option.Option<string>;
    readonly otlpMetricsUrl: Option.Option<string>;
    readonly otlpLogsUrl: Option.Option<string>;
    readonly otlpExportIntervalMs: number;
    readonly safetyEnvelopeEnabled: boolean;
    readonly otlpHeaders: Option.Option<Record<string, string>>;
    readonly otlpProtocol: OtlpProtocol;
    readonly branding: DesktopAppBranding;
    readonly displayName: string;
    readonly appUserModelId: string;
    readonly linuxDesktopEntryName: string;
    readonly linuxApplicationsDir: string;
    readonly desktopLauncherPath: Option.Option<string>;
    readonly appImagePath: Option.Option<string>;
    readonly userDataDirName: string;
    readonly legacyUserDataDirName: string;
    readonly defaultDesktopSettings: DesktopAppSettings.DesktopSettings;
    readonly runtimeInfo: DesktopRuntimeInfo;
    readonly resolvePickFolderDefaultPath: (rawOptions: unknown) => Option.Option<string>;
    readonly resolveResourcePathCandidates: (fileName: string) => readonly string[];
  }
>()("@t3tools/desktop/app/DesktopEnvironment") {}

const APP_BASE_NAME = SCIENT_DESKTOP_IDENTITY.baseName;

const resolveCandidateAppUserModelId = (input: {
  readonly isDevelopment: boolean;
  readonly override: Option.Option<string>;
}): string => {
  const defaultId = input.isDevelopment
    ? SCIENT_DESKTOP_IDENTITY.developmentAppId
    : SCIENT_DESKTOP_IDENTITY.appId;
  return Option.match(input.override, {
    onNone: () => defaultId,
    onSome: (override) => {
      const normalized = override.trim();
      // A launcher may add a worktree suffix for concurrent development
      // instances, but an ambient T3 or arbitrary app identity must never
      // cross the D4 boundary.
      if (
        input.isDevelopment &&
        (normalized === SCIENT_DESKTOP_IDENTITY.developmentAppId ||
          normalized.startsWith(`${SCIENT_DESKTOP_IDENTITY.developmentAppId}.`))
      ) {
        return normalized;
      }
      return defaultId;
    },
  });
};

function resolveDesktopAppStageLabel(input: {
  readonly isDevelopment: boolean;
  readonly appVersion: string;
}): DesktopAppStageLabel {
  if (input.isDevelopment) {
    return "Dev";
  }

  // SCIENT-FORK:START desktop-release-channels — Scient labels come from its own
  // Stable/Beta/Nightly version channels, not T3's product-wide stage rename.
  return isBetaDesktopVersion(input.appVersion)
    ? "Beta"
    : isNightlyDesktopVersion(input.appVersion)
      ? "Nightly"
      : "Alpha";
  // SCIENT-FORK:END desktop-release-channels
}

export function resolveDesktopAppBranding(input: {
  readonly isDevelopment: boolean;
  readonly appVersion: string;
}): DesktopAppBranding {
  const stageLabel = resolveDesktopAppStageLabel(input);
  return {
    baseName: APP_BASE_NAME,
    stageLabel,
    displayName: input.isDevelopment ? SCIENT_DESKTOP_IDENTITY.developmentName : APP_BASE_NAME,
  };
}

function normalizeDesktopArch(arch: string): DesktopRuntimeArch {
  if (arch === "arm64") return "arm64";
  if (arch === "x64") return "x64";
  return "other";
}

function resolveDesktopRuntimeInfo(input: {
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
  readonly runningUnderArm64Translation: boolean;
}): DesktopRuntimeInfo {
  const appArch = normalizeDesktopArch(input.processArch);

  if (input.platform !== "darwin") {
    return {
      hostArch: appArch,
      appArch,
      runningUnderArm64Translation: false,
    };
  }

  const hostArch = appArch === "arm64" || input.runningUnderArm64Translation ? "arm64" : appArch;

  return {
    hostArch,
    appArch,
    runningUnderArm64Translation: input.runningUnderArm64Translation,
  };
}

const make = Effect.fn("desktop.environment.make")(function* (
  input: MakeDesktopEnvironmentInput,
): Effect.fn.Return<DesktopEnvironment["Service"], Config.ConfigError, Path.Path> {
  const path = yield* Path.Path;
  const config = yield* DesktopConfig.DesktopConfig;
  const homeDirectory = input.homeDirectory;
  const devServerUrl = config.devServerUrl;
  // An unpackaged desktop is development even if a direct launch loses its
  // Vite URL. State identity must fail toward the development directory; the
  // renderer may use bundled assets without ever opening production state.
  const isDevelopment = !input.isPackaged || Option.isSome(devServerUrl);
  const appDataDirectory =
    input.platform === "win32"
      ? Option.getOrElse(config.appDataDirectory, () =>
          path.join(homeDirectory, "AppData", "Roaming"),
        )
      : input.platform === "darwin"
        ? path.join(homeDirectory, "Library", "Application Support")
        : Option.getOrElse(config.xdgConfigHome, () => path.join(homeDirectory, ".config"));
  const baseDir = resolveDesktopBaseDir({
    homeDirectory,
    joinPath: path.join,
    scientNextHome: config.scientNextHome,
  });
  const rootDir = path.resolve(input.dirname, "../../..");
  const appRoot = input.isPackaged ? input.appPath : rootDir;
  const serverRoot =
    input.isPackaged && input.platform === "win32"
      ? path.join(input.resourcesPath, "server.asar")
      : appRoot;
  const branding = resolveDesktopAppBranding({
    isDevelopment,
    appVersion: input.appVersion,
  });
  const displayName = branding.displayName;
  const stateDir = resolveDesktopStateDir({
    baseDir,
    isDevelopment,
    joinPath: path.join,
  });
  const userDataDirName = isDevelopment
    ? SCIENT_DESKTOP_IDENTITY.developmentUserDataDirName
    : SCIENT_DESKTOP_IDENTITY.productionUserDataDirName;
  // Kept in the service shape for callers that display migration diagnostics;
  // D4 intentionally never probes or adopts this path.
  const legacyUserDataDirName = "__scient_next_legacy_disabled__";
  const linuxApplicationsDir = path.join(
    Option.getOrElse(config.xdgDataHome, () => path.join(homeDirectory, ".local", "share")),
    "applications",
  );
  const resourcesPath = input.resourcesPath;

  return DesktopEnvironment.of({
    path,
    dirname: input.dirname,
    platform: input.platform,
    processArch: input.processArch,
    isPackaged: input.isPackaged,
    isDevelopment,
    // SCIENT-FORK: a packaged app never inherits a candidate's launch behavior.
    quietDevLaunch: !input.isPackaged && Option.contains(config.quietDevLaunch, "1"),
    appVersion: input.appVersion,
    appPath: input.appPath,
    resourcesPath,
    homeDirectory,
    appDataDirectory,
    userDataDirectoryOverride: isDevelopment
      ? Option.getOrUndefined(config.userDataDirectoryOverride)
      : undefined,
    baseDir,
    // SCIENT-FORK:START desktop-state-isolation — desktop state never follows T3CODE_HOME.
    configuredT3Home: Option.none(),
    // SCIENT-FORK:END desktop-state-isolation
    stateDir,
    desktopSettingsPath: path.join(stateDir, "desktop-settings.json"),
    clientSettingsPath: path.join(stateDir, CLIENT_SETTINGS_FILE_NAME),
    savedEnvironmentRegistryPath: path.join(stateDir, "saved-environments.json"),
    serverSettingsPath: path.join(stateDir, "settings.json"),
    logDir: path.join(stateDir, "logs"),
    browserArtifactsDir: path.join(stateDir, "browser-artifacts"),
    rootDir,
    appRoot,
    serverRoot,
    backendEntryPath: path.join(serverRoot, "apps/server/dist/bin.mjs"),
    clientAssetsDir: path.join(serverRoot, "apps/server/dist/client"),
    backendCwd: input.isPackaged ? homeDirectory : appRoot,
    preloadPath: path.join(input.dirname, "preload.cjs"),
    previewPickPreloadPath: path.join(input.dirname, "preview-pick-preload.cjs"),
    // SCIENT-FORK:START — Chrome extensions in the browser (docs/internals/browser-extensions.md).
    browserExtensionPreloadPath: path.join(input.dirname, "browser-extension-preload.cjs"),
    // SCIENT-FORK:END
    compileCachePath: path.join(input.dirname, "compileCache.cjs"),
    appUpdateYmlPath: input.isPackaged
      ? path.join(resourcesPath, "app-update.yml")
      : path.join(input.appPath, "dev-app-update.yml"),
    devServerUrl,
    devRemoteT3ServerEntryPath: config.devRemoteT3ServerEntryPath,
    configuredBackendPort: config.configuredBackendPort,
    commitHashOverride: config.commitHashOverride,
    otlpTracesUrl: config.otlpTracesUrl,
    otlpMetricsUrl: config.otlpMetricsUrl,
    otlpLogsUrl: config.otlpLogsUrl,
    otlpExportIntervalMs: config.otlpExportIntervalMs,
    // The launcher and main-process bootstrap force this marker for every D4
    // runtime. Keeping it runtime-configured lets generic service tests still
    // exercise inherited T3 behavior without weakening the actual candidate
    // process boundary.
    safetyEnvelopeEnabled: config.safetyEnvelopeEnabled,
    otlpHeaders: config.otlpHeaders,
    otlpProtocol: config.otlpProtocol,
    branding,
    displayName,
    appUserModelId: resolveCandidateAppUserModelId({
      isDevelopment,
      override: config.appUserModelIdOverride,
    }),
    linuxDesktopEntryName: resolveLinuxDesktopEntryName(isDevelopment),
    linuxApplicationsDir,
    desktopLauncherPath: config.desktopLauncherPath,
    appImagePath: config.appImagePath,
    userDataDirName,
    legacyUserDataDirName,
    defaultDesktopSettings: DesktopAppSettings.resolveDefaultDesktopSettings(input.appVersion),
    runtimeInfo: resolveDesktopRuntimeInfo({
      platform: input.platform,
      processArch: input.processArch,
      runningUnderArm64Translation: input.runningUnderArm64Translation,
    }),
    resolvePickFolderDefaultPath: (rawOptions) => {
      if (typeof rawOptions !== "object" || rawOptions === null) {
        return Option.none();
      }

      const { initialPath } = rawOptions as { initialPath?: unknown };
      if (typeof initialPath !== "string") {
        return Option.none();
      }

      const trimmedPath = initialPath.trim();
      if (trimmedPath.length === 0) {
        return Option.none();
      }

      if (trimmedPath === "~") {
        return Option.some(homeDirectory);
      }

      if (trimmedPath.startsWith("~/") || trimmedPath.startsWith("~\\")) {
        return Option.some(path.join(homeDirectory, trimmedPath.slice(2)));
      }

      return Option.some(path.resolve(trimmedPath));
    },
    resolveResourcePathCandidates: (fileName) => [
      path.join(input.dirname, "../resources", fileName),
      path.join(input.dirname, "../prod-resources", fileName),
      path.join(resourcesPath, "resources", fileName),
      path.join(resourcesPath, fileName),
    ],
  });
});

export const layer = (input: MakeDesktopEnvironmentInput) =>
  Layer.effect(DesktopEnvironment, make(input));
