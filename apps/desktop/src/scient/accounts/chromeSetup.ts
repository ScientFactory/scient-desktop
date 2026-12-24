// oxlint-disable effecttsgo/node-builtin-import -- Verify the managed release and launch its native installer without a shell.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { DesktopChromeSetup } from "@t3tools/contracts/scient/desktopAccountsBridge";
import { standaloneChromeRoot } from "@t3tools/shared/scientChromeRelay";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";

interface Locations {
  readonly baseDir: string;
  readonly homeDirectory: string;
  readonly stateDir: string;
  readonly platform: NodeJS.Platform;
  readonly processArch: string;
}

// Only the active verified raw release. Never resolve a provider override, PATH or renderer input.
const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      schemaVersion: Schema.Literal(3),
      selection: Schema.Literal("managed"),
      activationId: Schema.NonEmptyString,
      activeVersion: Schema.String.check(
        Schema.isPattern(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u),
      ),
      targetKey: Schema.String,
      executableRelativePath: Schema.String,
      activeArtifact: Schema.Struct({
        provider: Schema.Literal("scient"),
        version: Schema.String,
        artifactName: Schema.String,
        target: Schema.Struct({
          platform: Schema.String,
          arch: Schema.String,
          libc: Schema.optionalKey(Schema.String),
        }),
        size: Schema.Number,
        checksum: Schema.Struct({ algorithm: Schema.Literal("sha256"), digest: Schema.String }),
      }),
    }),
  ),
);

const missing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

async function checkedPath(base: string, ...parts: string[]) {
  if (!NodePath.isAbsolute(base)) throw new Error("Invalid base directory");
  let path = await NodeFSP.realpath(base);
  for (const part of parts) {
    path = NodePath.join(path, part);
    const info = await NodeFSP.lstat(path).catch((error: unknown) => {
      if (!missing(error)) throw error;
    });
    if (info?.isSymbolicLink()) throw new Error("Unexpected link");
  }
  return path;
}

async function managedAgent({ baseDir, platform, processArch }: Locations, signal: AbortSignal) {
  const directory = await checkedPath(baseDir, "provider-runtimes", "scient-agent");
  const state = decodeState(
    await NodeFSP.readFile(await checkedPath(directory, "state.json"), "utf8"),
  );
  const { activeVersion: version, activeArtifact: artifact } = state;
  const libc = platform === "linux" ? "glibc" : undefined;
  const target = platform + "-" + processArch + (libc ? "-" + libc : "");
  const artifactName =
    platform === "win32"
      ? `scient-agent-windows-${processArch}.exe`
      : `scient-agent-${platform}-${processArch}`;
  const parts = [
    "versions",
    version,
    target,
    platform === "win32" ? "scient-agent.exe" : "scient-agent",
  ];
  if (
    state.targetKey !== target ||
    state.executableRelativePath !== NodePath.join(...parts) ||
    artifact.version !== version ||
    artifact.artifactName !== artifactName ||
    artifact.target.platform !== platform ||
    artifact.target.arch !== processArch ||
    artifact.target.libc !== libc
  )
    return;
  const binary = await checkedPath(directory, ...parts);
  const info = await NodeFSP.stat(binary);
  if (!info.isFile() || info.size !== artifact.size) return;
  const hash = NodeCrypto.createHash("sha256");
  for await (const chunk of NodeFS.createReadStream(binary, { signal })) hash.update(chunk);
  if (hash.digest("hex") !== artifact.checksum.digest) return;
  return { binary, version };
}

// Agent updates the bundle in place, including nested assets. A linked subfolder would redirect writes.
async function checkBundle(folder: string): Promise<void> {
  const files = await NodeFSP.readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  for (const file of files) {
    if (file.isDirectory()) await checkBundle(NodePath.join(folder, file.name));
    else if (!file.isFile()) throw new Error("Unexpected extension asset");
  }
}

async function extensionFolder({ stateDir }: Locations) {
  return checkedPath(stateDir, "scient-agent", "instances", "scient", "browser-relay", "extension");
}

async function hasConsentPage(folder: string) {
  await checkBundle(folder);
  const manifest: unknown = JSON.parse(
    await NodeFSP.readFile(NodePath.join(folder, "manifest.json"), "utf8"),
  );
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("options_page" in manifest) ||
    manifest.options_page !== "scient/desktop.html"
  )
    return false;
  for (const name of ["scient/desktop.html", "background.js"]) {
    if (!(await NodeFSP.stat(NodePath.join(folder, name))).isFile()) return false;
  }
  return true;
}

async function standaloneExtension(locations: Locations, env: NodeJS.ProcessEnv) {
  try {
    const root = standaloneChromeRoot(locations.homeDirectory, env);
    const folder = await checkedPath(
      NodePath.dirname(root),
      NodePath.basename(root),
      "browser-relay",
      "extension",
    );
    if (await hasConsentPage(folder)) return folder;
  } catch {
    // Never take an extension path from the renderer.
  }
  return null;
}

export async function existingChromeExtension(locations: Locations, env: NodeJS.ProcessEnv) {
  const standalone = await standaloneExtension(locations, env);
  if (standalone) return standalone;
  try {
    const folder = await extensionFolder(locations);
    if (await hasConsentPage(folder)) return folder;
  } catch {
    // A missing or invalid bundle cannot be revealed.
  }
  return null;
}

export async function revealChromeExtension(
  locations: Locations,
  reveal: (folder: string) => void,
  env: NodeJS.ProcessEnv,
) {
  try {
    const folder = await existingChromeExtension(locations, env);
    if (!folder) return false;
    reveal(folder);
    return true;
  } catch {
    return false;
  }
}

const execute = NodeUtil.promisify(NodeChildProcess.execFile);
export async function prepareChromeExtension(
  locations: Locations,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<DesktopChromeSetup> {
  // Chrome may just be closed. Registering the managed host would replace the
  // standalone host's allowed extension ID. Managed-only setups can still repair it.
  const existing = await standaloneExtension(locations, env);
  if (existing) return { status: "ready", folder: existing };
  const agent = await managedAgent(locations, signal).catch((error: unknown) =>
    missing(error) ? null : undefined,
  );
  if (agent === null) return { status: "missing" };
  if (!agent) return { status: "invalid" };
  // Desktop consent first shipped in 0.2.7. An older installer would replace the native host.
  if (compareSemverVersions(agent.version, "0.2.7") < 0) return { status: "outdated" };
  try {
    const folder = await extensionFolder(locations);
    await checkBundle(folder);
    const root = NodePath.dirname(NodePath.dirname(folder));
    await NodeFSP.mkdir(root, { recursive: true, mode: 0o700 });
    // The installer needs user and OS paths, never provider credentials, startup overrides
    // or a project-supplied Agent profile. Keep the host in the same root as discovery.
    const paths = new Set([
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "PROGRAMFILES",
      "PROGRAMFILES(X86)",
      "SYSTEMROOT",
      "WINDIR",
      "TEMP",
      "TMP",
      "TMPDIR",
      "XDG_CONFIG_HOME",
    ]);
    const childEnv = Object.fromEntries(
      Object.entries(env).filter(([key]) => paths.has(key.toUpperCase())),
    );
    if (locations.platform === "win32") {
      // The installer invokes reg.exe by name. Do not inherit project or user PATH entries.
      const systemRoot =
        Object.entries(childEnv).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1] ??
        Object.entries(childEnv).find(([key]) => key.toUpperCase() === "WINDIR")?.[1];
      if (!systemRoot || !NodePath.win32.isAbsolute(systemRoot)) return { status: "failed" };
      childEnv.PATH = NodePath.win32.join(systemRoot, "System32");
      childEnv.PATHEXT = ".EXE";
    }
    const options = {
      cwd: root,
      env: { ...childEnv, SCIENT_AGENT_ROOT: root },
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 256 * 1024,
      signal,
    };
    const { stdout } = await execute(agent.binary, ["browser-relay", "--help"], options);
    if (!/(?:^|\s)--no-chrome(?:\s|$)/u.test(stdout) || !/(?:^|\s)--dir(?:=|\s|$)/u.test(stdout))
      return { status: "outdated" };
    await execute(
      agent.binary,
      ["browser-relay", "install", "--no-chrome", "--dir", folder],
      options,
    );
    if (!(await hasConsentPage(await extensionFolder(locations)))) return { status: "outdated" };
    return { status: "ready", folder };
  } catch {
    // CLI output can mention local profiles. Only report the setup state.
    return { status: "failed" };
  }
}
