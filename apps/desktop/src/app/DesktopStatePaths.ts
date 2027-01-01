import * as Option from "effect/Option";
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(scientNextHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(scientNextHome)) {
    return Option.none();
  }
  const trimmed = scientNextHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly scientNextHome: Option.Option<string>;
}): string {
  const configured = normalizeConfiguredBaseDir(input.scientNextHome);
  if (Option.isNone(configured))
    return input.joinPath(input.homeDirectory, SCIENT_DESKTOP_IDENTITY.baseDirName);
  const baseDir = configured.value;
  // Same rule as the server's resolveBaseDir, or the two would keep their state in different folders.
  if (baseDir === "~") return input.homeDirectory;
  if (baseDir.startsWith("~/") || baseDir.startsWith("~\\")) {
    return input.joinPath(input.homeDirectory, baseDir.slice(2));
  }
  return baseDir;
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
}): string {
  // Development must remain separate from production even when the launcher
  // supplies an explicit candidate home. A shared base is safe; a shared
  // userdata database is not.
  const useDevSubdir = input.isDevelopment;
  return input.joinPath(
    input.baseDir,
    useDevSubdir ? SCIENT_DESKTOP_IDENTITY.developmentUserDataDirName : "userdata",
  );
}
