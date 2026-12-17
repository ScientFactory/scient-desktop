// Keep these launcher values synchronized with
// packages/shared/src/scientDesktopIdentity.ts. This file runs before the TS
// bundle exists, so it intentionally has no TypeScript import.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  resolveDevelopmentAppDisplayName as resolveDevAppDisplayName,
  SCIENT_DEV_APP_ENV_FILE_ENV,
  SCIENT_DEV_APP_PID_FILE_ENV,
} from "./dev-app-process.mjs";
import { buildCredentials, credentialsRevision } from "./build-credentials.mjs";
import { ensureElectronRuntime } from "./ensure-electron-runtime.mjs";
import {
  macConversationDocumentTypes,
  macConversationExportedTypes,
} from "./conversation-file-type.mjs";
// SCIENT-DEV-APP: per-bundle records, a stable signed bundle, staged rebuilds.
import {
  assertForegroundSigning,
  makeDevelopmentStartCommandStub,
  replaceAppBundleAtomically,
  resolveBundleMetadataPath,
  resolveBundleStartCommandPath,
  signInForeground,
} from "./dev-app-bundle.mjs";

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const desktopDir = NodePath.resolve(__dirname, "..");
const repoRoot = NodePath.resolve(desktopDir, "..", "..");
// SCIENT-DEV-APP: the standing stable app keeps the identity it was first
// installed with (keychain item, microphone grant) wherever its checkout lives.
const devBundleIdSuffix = (
  process.env.SCIENT_DEV_BUNDLE_ID_SUFFIX?.trim() || NodePath.basename(repoRoot)
)
  .toLowerCase()
  .replaceAll(/[^a-z0-9]+/g, "");
// SCIENT-DEV-APP: the stable app's signed, per-machine root. A review launch
// points SCIENT_NEXT_HOME at one of its profiles instead.
function stableRoot(environment) {
  return environment.SCIENT_DEV_APP_ROLE === "stable"
    ? environment.SCIENT_DEV_STABLE_ROOT || environment.SCIENT_NEXT_HOME || null
    : null;
}
function resolveDevelopmentAppDisplayName(environment = process.env, root = repoRoot) {
  return resolveDevAppDisplayName(environment, root);
}
const APP_DISPLAY_NAME = isDevelopment ? resolveDevelopmentAppDisplayName() : "Scient";
const APP_BUNDLE_ID = isDevelopment
  ? `com.scientfactory.scient.next.dev.${devBundleIdSuffix || "local"}`
  : "com.scientfactory.scient.next";
const APP_PROTOCOL_SCHEMES = isDevelopment ? ["scient-next-dev"] : ["scient-next"];
const LAUNCHER_VERSION = 27;
const developmentMacIconPngPath = NodePath.join(
  repoRoot,
  "assets",
  "dev",
  "blueprint-macos-1024.png",
);
const productionMacIconPngPath = NodePath.join(repoRoot, "assets", "prod", "black-macos-1024.png");
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone launcher script has no Effect runtime.
const hostPlatform = NodeOS.platform();

function setPlistString(plistPath, key, value) {
  const replaceResult = NodeChildProcess.spawnSync(
    "plutil",
    ["-replace", key, "-string", value, plistPath],
    {
      encoding: "utf8",
    },
  );
  if (replaceResult.status === 0) {
    return;
  }

  const insertResult = NodeChildProcess.spawnSync(
    "plutil",
    ["-insert", key, "-string", value, plistPath],
    {
      encoding: "utf8",
    },
  );
  if (insertResult.status === 0) {
    return;
  }

  const details = [replaceResult.stderr, insertResult.stderr].filter(Boolean).join("\n");
  throw new Error(`Failed to update plist key "${key}" at ${plistPath}: ${details}`.trim());
}

function setPlistJson(plistPath, key, value) {
  const serialized = JSON.stringify(value);
  const replaceResult = NodeChildProcess.spawnSync(
    "plutil",
    ["-replace", key, "-json", serialized, plistPath],
    {
      encoding: "utf8",
    },
  );
  if (replaceResult.status === 0) {
    return;
  }

  const insertResult = NodeChildProcess.spawnSync(
    "plutil",
    ["-insert", key, "-json", serialized, plistPath],
    {
      encoding: "utf8",
    },
  );
  if (insertResult.status === 0) {
    return;
  }

  const details = [replaceResult.stderr, insertResult.stderr].filter(Boolean).join("\n");
  throw new Error(`Failed to update plist key "${key}" at ${plistPath}: ${details}`.trim());
}

function runChecked(command, args) {
  const result = NodeChildProcess.spawnSync(command, args, { encoding: "utf8" });
  if (result.status === 0) {
    return;
  }

  const details = [result.stdout, result.stderr].filter(Boolean).join("\n");
  throw new Error(`Failed to run ${command} ${args.join(" ")}: ${details}`.trim());
}

function resolveMacCodeSignArguments(appBundlePath) {
  return ["--force", "--deep", "--sign", "-", "--timestamp=none", appBundlePath];
}

function signMacLauncherBundle(appBundlePath) {
  runChecked("codesign", resolveMacCodeSignArguments(appBundlePath));
}

function shellSingleQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** @public SCIENT-FORK: upstream's writeDevelopmentEnvironmentScript calls it; Scient's launcher
 * reads SCIENT_DEV_APP_ENV_FILE instead. */
export function makeDevelopmentEnvironmentScript(environment) {
  const envEntries = [
    ["VITE_DEV_SERVER_URL", environment.VITE_DEV_SERVER_URL],
    ["T3CODE_PORT", environment.T3CODE_PORT],
    ["T3CODE_HOME", environment.T3CODE_HOME],
    ["SCIENT_NEXT_HOME", environment.SCIENT_NEXT_HOME],
    ["SCIENT_DEV_APP_ROLE", environment.SCIENT_DEV_APP_ROLE],
    ["SCIENT_NEXT_SAFETY_ENVELOPE", "true"],
    ["T3CODE_COMMIT_HASH", environment.T3CODE_COMMIT_HASH],
    ["T3CODE_OTLP_TRACES_URL", environment.T3CODE_OTLP_TRACES_URL],
    ["T3CODE_OTLP_EXPORT_INTERVAL_MS", environment.T3CODE_OTLP_EXPORT_INTERVAL_MS],
    ["T3CODE_OTLP_HEADERS", environment.T3CODE_OTLP_HEADERS],
    ["T3CODE_OTLP_PROTOCOL", environment.T3CODE_OTLP_PROTOCOL],
    ["T3CODE_DESKTOP_APP_USER_MODEL_ID", APP_BUNDLE_ID],
  ].filter((entry) => typeof entry[1] === "string" && entry[1].trim().length > 0);
  return [
    ...envEntries.map(([name, value]) =>
      name === "SCIENT_NEXT_SAFETY_ENVELOPE"
        ? `export ${name}=${shellSingleQuote(value)}`
        : `if [ -z "\${${name}:-}" ]; then export ${name}=${shellSingleQuote(value)}; fi`,
    ),
    "",
  ].join("\n");
}

// SCIENT-FORK: exported for Scient's launcher tests.
function makeDevelopmentLauncherScript({
  electronBinaryPath,
  mainEntryPath,
  desktopRoot,
  environmentFilePath,
}) {
  return [
    "#!/bin/sh",
    'if [ "${SCIENT_NEXT_DEV_RUNNER_ACTIVE:-}" != "1" ]; then',
    '  launcher_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)',
    '  exec "$launcher_dir/../Resources/run-scient-next-dev.command" "$@"',
    "fi",
    `if [ -n "\${${SCIENT_DEV_APP_ENV_FILE_ENV}:-}" ]; then`,
    `  if [ ! -f "\$${SCIENT_DEV_APP_ENV_FILE_ENV}" ]; then`,
    `    echo "Missing development environment file: \$${SCIENT_DEV_APP_ENV_FILE_ENV}" >&2`,
    "    exit 78",
    "  fi",
    `  . "\$${SCIENT_DEV_APP_ENV_FILE_ENV}"`,
    `  rm -f "\$${SCIENT_DEV_APP_ENV_FILE_ENV}"`,
    `  unset ${SCIENT_DEV_APP_ENV_FILE_ENV}`,
    "fi",
    `if [ -f ${shellSingleQuote(environmentFilePath)} ]; then . ${shellSingleQuote(environmentFilePath)}; fi`,
    "export SCIENT_NEXT_SAFETY_ENVELOPE=true",
    `if [ -n "\${${SCIENT_DEV_APP_PID_FILE_ENV}:-}" ]; then`,
    "  umask 077",
    `  dev_pid_file_tmp="\$${SCIENT_DEV_APP_PID_FILE_ENV}.tmp.$$"`,
    '  printf "%s\\n" "$$" > "$dev_pid_file_tmp"',
    `  mv -f "$dev_pid_file_tmp" "\$${SCIENT_DEV_APP_PID_FILE_ENV}"`,
    "fi",
    `exec ${shellSingleQuote(electronBinaryPath)} --t3code-dev-root=${shellSingleQuote(desktopRoot)} ${shellSingleQuote(mainEntryPath)} "$@"`,
    "",
  ].join("\n");
}

export function resolveDevelopmentCodeSigningIdentity({
  environment = process.env,
  spawnSync = NodeChildProcess.spawnSync,
} = {}) {
  const configured = environment.SCIENT_DEV_CODESIGN_IDENTITY?.trim();
  if (configured) return configured;

  const result = spawnSync("security", ["find-identity", "-v", "-p", "codesigning"], {
    encoding: "utf8",
  });
  if (result.status !== 0) return "-";
  for (const line of result.stdout.split(/\r?\n/u)) {
    const match = line.match(/^\s*\d+\)\s+([A-F0-9]{40})\s+"Apple Development:/u);
    if (match?.[1]) return match[1];
  }
  return "-";
}

function makeDevelopmentCodeSigningCommand({ appBundlePath, identity, signerScriptPath }) {
  return {
    command: process.execPath,
    args: [signerScriptPath, appBundlePath, identity],
  };
}

export function hasValidDevelopmentCodeIdentity(
  appBundlePath,
  { bundleId = APP_BUNDLE_ID, spawnSync = NodeChildProcess.spawnSync } = {},
) {
  // Ad hoc signatures may designate only their code hash. Ask codesign to
  // verify the signed identifier instead of parsing displayed requirements.
  const verification = spawnSync(
    "/usr/bin/codesign",
    [
      "--verify",
      "--deep",
      "--strict",
      "--test-requirement",
      `=identifier ${JSON.stringify(bundleId)}`,
      appBundlePath,
    ],
    { encoding: "utf8" },
  );
  return verification.status === 0;
}

// A custom local certificate can sign Electron without providing the Apple team
// that Protocol.swift requires. Decide from the staged signature, never its label.
export function verifyDevelopmentCredentials(app, id, spawnSync = NodeChildProcess.spawnSync) {
  const inspect = spawnSync("/usr/bin/codesign", ["-dv", "--verbose=4", app], { encoding: "utf8" });
  if (inspect.status !== 0) throw new Error("Cannot inspect the development app signature.");
  const team = /^TeamIdentifier=(.+)$/mu.exec(inspect.stderr + inspect.stdout)?.[1];
  if (!team || team === "not set") return false;
  const service = NodePath.join(app, "Contents/XPCServices", id + ".credentials.xpc");
  for (const [file, peer] of [
    [app, id],
    [service, id + ".credentials"],
  ]) {
    const check = spawnSync(
      "/usr/bin/codesign",
      [
        "--verify",
        "--strict",
        "--test-requirement",
        `=anchor apple generic and identifier ${JSON.stringify(peer)} and certificate leaf[subject.OU] = ${JSON.stringify(team)}`,
        file,
      ],
      { encoding: "utf8" },
    );
    if (check.status !== 0) throw new Error(`Unexpected Scient Credentials signature for ${file}.`);
  }
  return true;
}

function signDevelopmentAppBundle(appBundlePath, identity) {
  if (identity === "-") {
    console.warn(
      "[desktop-launcher] No Apple Development signing identity is available. The app will run with an ad hoc identity, so macOS may ask for microphone access again after the bundle changes.",
    );
  }
  const signing = makeDevelopmentCodeSigningCommand({
    appBundlePath,
    identity,
    signerScriptPath: NodePath.join(__dirname, "sign-development-app.mjs"),
  });
  signInForeground(appBundlePath, () => {
    runChecked(signing.command, signing.args);
    if (identity !== "-" && !verifyDevelopmentCredentials(appBundlePath, APP_BUNDLE_ID)) {
      // Keep the platform adapter for team-less development builds. Only the
      // fresh staging copy is changed. Re-seal it before it can replace the app.
      const contents = NodePath.join(appBundlePath, "Contents");
      NodeFS.rmSync(NodePath.join(contents, "XPCServices", APP_BUNDLE_ID + ".credentials.xpc"), {
        recursive: true,
      });
      NodeFS.unlinkSync(NodePath.join(contents, "Frameworks/ScientCredentials.dylib"));
      runChecked(signing.command, signing.args);
    }
    if (!hasValidDevelopmentCodeIdentity(appBundlePath)) {
      throw new Error(`Failed to establish a valid development identity for ${appBundlePath}.`);
    }
  });
}

function makeDevelopmentCommandScript({ desktopRoot, environment }) {
  const launcherRepoRoot = NodePath.resolve(desktopRoot, "..", "..");
  const logRoot = stableRoot(environment) ?? NodePath.join(launcherRepoRoot, ".scient-next");
  const logPath = NodePath.join(logRoot, "local-dev-app.log");
  const openArgumentsPath = NodePath.join(
    logRoot,
    "local-dev-app-runtime",
    "conversation-open-arguments.bin",
  );
  const nodeBinDir = NodePath.dirname(process.execPath);
  const pnpmExecPath = environment.npm_execpath?.trim();
  // SCIENT-DEV-APP: the stable app opens through its installed controller,
  // which knows the reviewed commit and profile.
  const stableController = stableRoot(environment)
    ? NodePath.join(stableRoot(environment), "controller", "scripts", "dev-app", "controller.mjs")
    : null;
  const localDevInvocation = stableController
    ? `${shellSingleQuote(process.execPath)} ${shellSingleQuote(stableController)} open`
    : pnpmExecPath
      ? `${shellSingleQuote(process.execPath)} ${shellSingleQuote(pnpmExecPath)} dev:app:start`
      : "pnpm dev:app:start";
  const roleExport = environment.SCIENT_DEV_APP_ROLE
    ? `export SCIENT_DEV_APP_ROLE=${shellSingleQuote(environment.SCIENT_DEV_APP_ROLE)}`
    : "";
  const homeExport = environment.SCIENT_NEXT_HOME
    ? `export SCIENT_NEXT_HOME=${shellSingleQuote(environment.SCIENT_NEXT_HOME)}`
    : "";
  return [
    "#!/bin/sh",
    `mkdir -p ${shellSingleQuote(NodePath.dirname(logPath))}`,
    `export PATH=${shellSingleQuote(nodeBinDir)}:"$PATH"`,
    `cd ${shellSingleQuote(launcherRepoRoot)}`,
    roleExport,
    "export SCIENT_DEV_FOREGROUND=once",
    homeExport,
    'if [ "$#" -gt 0 ]; then',
    "  umask 077",
    `  mkdir -p ${shellSingleQuote(NodePath.dirname(openArgumentsPath))}`,
    `  conversation_args_tmp=${shellSingleQuote(openArgumentsPath)}".$$.tmp"`,
    '  printf \'%s\\0\' "$@" > "$conversation_args_tmp"',
    `  mv -f "$conversation_args_tmp" ${shellSingleQuote(openArgumentsPath)}`,
    "fi",
    `exec ${localDevInvocation} >> ${shellSingleQuote(logPath)} 2>&1`,
    "",
  ].join("\n");
}

const developmentEnvironmentFilePath = NodePath.join(
  desktopDir,
  ".electron-runtime",
  "dev-environment.sh",
);
const developmentEnvironmentJsonPath = NodePath.join(
  desktopDir,
  ".electron-runtime",
  "dev-environment.json",
);
const developmentBootstrapSourcePath = NodePath.join(__dirname, "dev-bundle-bootstrap.cjs");

export function developmentBootstrapEnvironment(environment) {
  return Object.fromEntries(
    [
      "VITE_DEV_SERVER_URL",
      "T3CODE_PORT",
      "T3CODE_HOME",
      "SCIENT_NEXT_HOME",
      "SCIENT_DEV_APP_ROLE",
      "T3CODE_COMMIT_HASH",
      "T3CODE_OTLP_TRACES_URL",
      "T3CODE_OTLP_EXPORT_INTERVAL_MS",
      "T3CODE_OTLP_HEADERS",
      "T3CODE_OTLP_PROTOCOL",
      "T3CODE_DESKTOP_APP_USER_MODEL_ID",
    ].flatMap((key) => (typeof environment[key] === "string" ? [[key, environment[key]]] : [])),
  );
}

function writeDevelopmentBootstrapEnvironment() {
  NodeFS.mkdirSync(NodePath.dirname(developmentEnvironmentJsonPath), { recursive: true });
  NodeFS.writeFileSync(
    developmentEnvironmentJsonPath,
    `${JSON.stringify(developmentBootstrapEnvironment(process.env))}\n`,
    { mode: 0o600 },
  );
  NodeFS.chmodSync(developmentEnvironmentJsonPath, 0o600);
}

export function developmentBootstrapConfig({
  desktopRoot,
  role,
  stateRoot,
  nodePath,
  fallbackEnvironmentPath,
}) {
  return {
    repoRoot: NodePath.resolve(desktopRoot, "..", ".."),
    mainEntryPath: NodePath.join(desktopRoot, "dist-electron", "main.cjs"),
    role,
    stateRoot,
    nodePath,
    fallbackEnvironmentPath,
  };
}

/** Each dev bundle needs its own keychain storage name; sharing one prompts for the login password. */
export function developmentBootstrapPackageName(bundleIdSuffix) {
  return `scient-next-dev-${bundleIdSuffix || "local"}`;
}

function writeDevelopmentBootstrap(appBundlePath) {
  const resourcesAppPath = NodePath.join(appBundlePath, "Contents", "Resources", "app");
  NodeFS.mkdirSync(resourcesAppPath, { recursive: true });
  const role = process.env.SCIENT_DEV_APP_ROLE === "stable" ? "stable" : "candidate";
  const stateRoot = stableRoot(process.env) ?? NodePath.join(repoRoot, ".scient-next");
  NodeFS.writeFileSync(
    NodePath.join(resourcesAppPath, "package.json"),
    `${JSON.stringify({
      name: developmentBootstrapPackageName(devBundleIdSuffix),
      main: "bootstrap.cjs",
    })}\n`,
  );
  NodeFS.writeFileSync(
    NodePath.join(resourcesAppPath, "scient-dev-bootstrap.json"),
    `${JSON.stringify(
      developmentBootstrapConfig({
        desktopRoot: desktopDir,
        role,
        stateRoot,
        nodePath: process.execPath,
        fallbackEnvironmentPath: developmentEnvironmentJsonPath,
      }),
    )}\n`,
  );
  NodeFS.copyFileSync(
    developmentBootstrapSourcePath,
    NodePath.join(resourcesAppPath, "bootstrap.cjs"),
  );
}

/**
 * Writes the bundle's launcher and start command. Returns whether a signed
 * file inside the bundle changed. The start command's launch-dependent body
 * (Node and pnpm paths, role) lives beside the bundle at `startCommandPath`,
 * so a different launch environment never invalidates the signature.
 */
export function writeDevelopmentLauncherScript(
  targetBinaryPath,
  electronBinaryPath,
  {
    startCommandPath = resolveBundleStartCommandPath(
      NodePath.join(desktopDir, ".electron-runtime"),
      NodePath.basename(NodePath.resolve(targetBinaryPath, "..", "..", "..")),
    ),
  } = {},
) {
  const script = makeDevelopmentLauncherScript({
    electronBinaryPath,
    mainEntryPath: NodePath.join(desktopDir, "dist-electron", "main.cjs"),
    desktopRoot: desktopDir,
    environmentFilePath: developmentEnvironmentFilePath,
  });
  const appBundlePath = NodePath.resolve(targetBinaryPath, "..", "..", "..");
  const commandPath = NodePath.join(
    appBundlePath,
    "Contents",
    "Resources",
    "run-scient-next-dev.command",
  );
  const command = makeDevelopmentCommandScript({
    desktopRoot: desktopDir,
    environment: process.env,
  });
  NodeFS.mkdirSync(NodePath.dirname(startCommandPath), { recursive: true });
  if (
    !NodeFS.existsSync(startCommandPath) ||
    NodeFS.readFileSync(startCommandPath, "utf8") !== command
  ) {
    NodeFS.writeFileSync(startCommandPath, command);
  }
  NodeFS.chmodSync(startCommandPath, 0o755);
  let changed = false;
  for (const [path, contents] of [
    [targetBinaryPath, script],
    [commandPath, makeDevelopmentStartCommandStub(startCommandPath)],
  ]) {
    if (!NodeFS.existsSync(path) || NodeFS.readFileSync(path, "utf8") !== contents) {
      NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
      NodeFS.writeFileSync(path, contents);
      changed = true;
    }
    NodeFS.chmodSync(path, 0o755);
  }
  return changed;
}

function registerMacLauncherBundle(appBundlePath) {
  runChecked(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", appBundlePath],
  );

  if (!isDevelopment) {
    return;
  }

  for (const scheme of APP_PROTOCOL_SCHEMES) {
    runChecked("osascript", [
      "-l",
      "JavaScript",
      "-e",
      [
        'ObjC.import("CoreServices");',
        `const scheme = $.NSString.alloc.initWithUTF8String(${JSON.stringify(scheme)});`,
        `const bundle = $.NSString.alloc.initWithUTF8String(${JSON.stringify(APP_BUNDLE_ID)});`,
        "const status = $.LSSetDefaultHandlerForURLScheme(scheme, bundle);",
        "if (status !== 0) throw new Error(`LSSetDefaultHandlerForURLScheme failed: ${status}`);",
      ].join(" "),
    ]);
  }
}

// Bundle-internal paths are macOS paths whatever host builds them.
function resolveMacLauncherIconPaths(runtimeDir, development = isDevelopment) {
  return {
    sourceIconPath: development ? developmentMacIconPngPath : productionMacIconPngPath,
    generatedIconPath: NodePath.posix.join(
      runtimeDir,
      development ? "icon-dev.icns" : "icon-prod.icns",
    ),
  };
}

function ensureMacIconIcns(runtimeDir) {
  const { sourceIconPath, generatedIconPath } = resolveMacLauncherIconPaths(runtimeDir);
  NodeFS.mkdirSync(runtimeDir, { recursive: true });

  if (!NodeFS.existsSync(sourceIconPath)) {
    throw new Error(`Desktop macOS icon source is missing at ${sourceIconPath}`);
  }

  const sourceMtimeMs = NodeFS.statSync(sourceIconPath).mtimeMs;
  if (
    NodeFS.existsSync(generatedIconPath) &&
    NodeFS.statSync(generatedIconPath).mtimeMs >= sourceMtimeMs
  ) {
    return generatedIconPath;
  }

  const iconsetRoot = NodeFS.mkdtempSync(NodePath.join(runtimeDir, "dev-iconset-"));
  const iconsetDir = NodePath.join(iconsetRoot, "icon.iconset");
  NodeFS.mkdirSync(iconsetDir, { recursive: true });

  try {
    for (const size of [16, 32, 128, 256, 512]) {
      runChecked("sips", [
        "-z",
        String(size),
        String(size),
        sourceIconPath,
        "--out",
        NodePath.join(iconsetDir, `icon_${size}x${size}.png`),
      ]);

      const retinaSize = size * 2;
      runChecked("sips", [
        "-z",
        String(retinaSize),
        String(retinaSize),
        sourceIconPath,
        "--out",
        NodePath.join(iconsetDir, `icon_${size}x${size}@2x.png`),
      ]);
    }

    runChecked("iconutil", ["-c", "icns", iconsetDir, "-o", generatedIconPath]);
    return generatedIconPath;
  } finally {
    NodeFS.rmSync(iconsetRoot, { recursive: true, force: true });
  }
}

// SCIENT-FORK:START — validate signed bootstrap metadata without launching or mutating a bundle.
function resolveMacBundleInfoPlistStrings(executableName) {
  return {
    CFBundleDisplayName: APP_DISPLAY_NAME,
    CFBundleName: APP_DISPLAY_NAME,
    CFBundleIdentifier: APP_BUNDLE_ID,
    CFBundleExecutable: executableName,
    CFBundleIconFile: "icon.icns",
    NSScreenCaptureUsageDescription:
      "Scient captures the active window when you use the snapshot shortcut.",
    NSDocumentsFolderUsageDescription: "Scient reads project files you open in the desktop app.",
    NSDesktopFolderUsageDescription: "Scient reads files on your Desktop that you open in it.",
    NSDownloadsFolderUsageDescription:
      "Scient reads files in your Downloads folder that you open in it.",
    NSRemovableVolumesUsageDescription:
      "Scient reads files on external drives that you open in it.",
    NSNetworkVolumesUsageDescription: "Scient reads files on network drives that you open in it.",
  };
}
// SCIENT-FORK:END

function patchMainBundleInfoPlist(appBundlePath, iconPath, executableName) {
  const infoPlistPath = NodePath.join(appBundlePath, "Contents", "Info.plist");
  for (const [key, value] of Object.entries(resolveMacBundleInfoPlistStrings(executableName))) {
    setPlistString(infoPlistPath, key, value);
  }
  // SCIENT-FORK: Match packaged builds. Browser fields may lack a native one-time code type.
  setPlistJson(infoPlistPath, "NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac", false);
  setPlistJson(infoPlistPath, "CFBundleURLTypes", [
    {
      CFBundleURLName: APP_BUNDLE_ID,
      CFBundleURLSchemes: APP_PROTOCOL_SCHEMES,
    },
  ]);
  setPlistJson(
    infoPlistPath,
    "CFBundleDocumentTypes",
    macConversationDocumentTypes({ isDevelopment }),
  );
  setPlistJson(infoPlistPath, "UTExportedTypeDeclarations", macConversationExportedTypes());

  const resourcesDir = NodePath.join(appBundlePath, "Contents", "Resources");
  NodeFS.copyFileSync(iconPath, NodePath.join(resourcesDir, "icon.icns"));
  NodeFS.copyFileSync(iconPath, NodePath.join(resourcesDir, "electron.icns"));
}

function patchHelperBundleInfoPlists(appBundlePath) {
  const helperBundleNames = [
    ["Electron Helper.app", "helper", `${APP_DISPLAY_NAME} Helper`],
    ["Electron Helper (GPU).app", "helper.gpu", `${APP_DISPLAY_NAME} Helper (GPU)`],
    ["Electron Helper (Plugin).app", "helper.plugin", `${APP_DISPLAY_NAME} Helper (Plugin)`],
    ["Electron Helper (Renderer).app", "helper.renderer", `${APP_DISPLAY_NAME} Helper (Renderer)`],
  ];

  for (const [bundleName, bundleIdentifierSuffix, bundleDisplayName] of helperBundleNames) {
    const infoPlistPath = NodePath.join(
      appBundlePath,
      "Contents",
      "Frameworks",
      bundleName,
      "Contents",
      "Info.plist",
    );
    if (!NodeFS.existsSync(infoPlistPath)) {
      continue;
    }

    setPlistString(infoPlistPath, "CFBundleDisplayName", bundleDisplayName);
    setPlistString(infoPlistPath, "CFBundleName", bundleDisplayName);
    setPlistString(
      infoPlistPath,
      "CFBundleIdentifier",
      `${APP_BUNDLE_ID}.${bundleIdentifierSuffix}`,
    );
  }
}

function readJson(path) {
  try {
    return JSON.parse(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

// SCIENT-FORK: exported for Scient's launcher tests.
function resolveMacLauncherPaths(appBundlePath, displayName = APP_DISPLAY_NAME) {
  const executableDir = NodePath.posix.join(appBundlePath, "Contents", "MacOS");
  const launcherExecutableName = `${displayName} Launcher`;
  return {
    launcherExecutableName,
    launcherBinaryPath: NodePath.posix.join(executableDir, launcherExecutableName),
    runtimeElectronBinaryPath: NodePath.posix.join(executableDir, "Electron"),
  };
}

function resolveMacDevelopmentBundleExecutable(appBundlePath) {
  return resolveMacLauncherPaths(appBundlePath).runtimeElectronBinaryPath;
}

function buildMacLauncher(electronBinaryPath) {
  const sourceAppBundlePath = NodePath.resolve(NodePath.dirname(electronBinaryPath), "../..");
  const runtimeDir = NodePath.join(desktopDir, ".electron-runtime");
  const targetAppBundlePath = NodePath.join(runtimeDir, `${APP_DISPLAY_NAME}.app`);
  const developmentPaths = resolveMacLauncherPaths(targetAppBundlePath);
  const runtimeElectronBinaryPath = developmentPaths.runtimeElectronBinaryPath;
  // A shell CFBundleExecutable loses Finder's queued open-file AppleEvent.
  const launcherBinaryPath = isDevelopment
    ? resolveMacDevelopmentBundleExecutable(targetAppBundlePath)
    : runtimeElectronBinaryPath;
  const iconPath = ensureMacIconIcns(runtimeDir);
  const appBundleName = NodePath.basename(targetAppBundlePath);
  const metadataPath = resolveBundleMetadataPath(runtimeDir, appBundleName);
  const signingIdentity = isDevelopment ? resolveDevelopmentCodeSigningIdentity() : undefined;

  NodeFS.mkdirSync(runtimeDir, { recursive: true });

  const expectedMetadata = {
    launcherVersion: LAUNCHER_VERSION,
    credentials: isDevelopment && signingIdentity !== "-" ? credentialsRevision() : undefined,
    sourceAppBundlePath,
    sourceAppMtimeMs: NodeFS.statSync(sourceAppBundlePath).mtimeMs,
    iconMtimeMs: NodeFS.statSync(iconPath).mtimeMs,
    appBundleId: APP_BUNDLE_ID,
    appProtocolSchemes: APP_PROTOCOL_SCHEMES,
    signingIdentity,
    bootstrapMtimeMs: isDevelopment
      ? NodeFS.statSync(developmentBootstrapSourcePath).mtimeMs
      : undefined,
    bootstrapNodePath: isDevelopment ? process.execPath : undefined,
    bootstrapStateRoot: isDevelopment
      ? (stableRoot(process.env) ?? NodePath.join(repoRoot, ".scient-next"))
      : undefined,
  };

  const currentMetadata = readJson(metadataPath);
  if (
    NodeFS.existsSync(launcherBinaryPath) &&
    (!isDevelopment || NodeFS.existsSync(runtimeElectronBinaryPath)) &&
    currentMetadata &&
    JSON.stringify(currentMetadata) === JSON.stringify(expectedMetadata) &&
    (!isDevelopment || hasValidDevelopmentCodeIdentity(targetAppBundlePath))
  ) {
    if (isDevelopment) {
      // Protocol activations bypass the dev runner, so refresh the fallback environment on every launch.
      writeDevelopmentBootstrapEnvironment();
    }
    registerMacLauncherBundle(targetAppBundlePath);
    return launcherBinaryPath;
  }

  // The background service never rebuilds: refuse before copying Electron.
  if (isDevelopment) assertForegroundSigning(targetAppBundlePath);
  // Build and sign beside the current bundle; it is replaced only on success.
  replaceAppBundleAtomically(targetAppBundlePath, (stagedAppBundlePath) => {
    // Without verbatimSymlinks, cpSync makes framework symlinks point outside the bundle and crashes helpers.
    NodeFS.cpSync(sourceAppBundlePath, stagedAppBundlePath, {
      recursive: true,
      verbatimSymlinks: true,
    });
    patchMainBundleInfoPlist(stagedAppBundlePath, iconPath, "Electron");
    patchHelperBundleInfoPlists(stagedAppBundlePath);
    if (isDevelopment) {
      writeDevelopmentBootstrapEnvironment();
      writeDevelopmentBootstrap(stagedAppBundlePath);
      if (signingIdentity && signingIdentity !== "-") {
        buildCredentials(
          NodePath.join(stagedAppBundlePath, "Contents"),
          // oxlint-disable-next-line t3code/no-global-process-runtime -- Match the local development Electron build.
          NodeOS.arch(),
          APP_BUNDLE_ID,
        );
      }
      signDevelopmentAppBundle(stagedAppBundlePath, signingIdentity ?? "-");
    }
    if (!isDevelopment) signMacLauncherBundle(stagedAppBundlePath);
  });
  NodeFS.writeFileSync(metadataPath, `${JSON.stringify(expectedMetadata, null, 2)}\n`);
  registerMacLauncherBundle(targetAppBundlePath);

  return launcherBinaryPath;
}

function isLinuxSetuidSandboxConfigured(electronBinaryPath) {
  if (hostPlatform !== "linux") {
    return true;
  }

  const sandboxPath = NodePath.join(NodePath.dirname(electronBinaryPath), "chrome-sandbox");
  try {
    const sandboxStat = NodeFS.statSync(sandboxPath);
    return sandboxStat.uid === 0 && (sandboxStat.mode & 0o4777) === 0o4755;
  } catch {
    return false;
  }
}

function resolveLinuxSandboxArgs(electronBinaryPath) {
  if (isLinuxSetuidSandboxConfigured(electronBinaryPath)) {
    return [];
  }

  console.warn(
    "[desktop-launcher] Electron chrome-sandbox is not root-owned with mode 4755; launching local Electron with --no-sandbox.",
  );
  return ["--no-sandbox"];
}

function resolveElectronPath() {
  const electronBinaryPath = resolveElectronBinaryPath();

  if (hostPlatform !== "darwin") {
    return electronBinaryPath;
  }

  return buildMacLauncher(electronBinaryPath);
}

export function resolveElectronLaunchCommand(args = []) {
  const electronPath = resolveElectronPath();
  return {
    electronPath,
    args: [...resolveLinuxSandboxArgs(electronPath), ...args],
  };
}

// SCIENT-FORK: exported for Scient's PDF smoke scripts (test:pdf-pagination, test:document-pdf).
export function resolveElectronBinaryPath({
  ensureRuntime = ensureElectronRuntime,
  createRequire = NodeModule.createRequire,
  moduleUrl = import.meta.url,
} = {}) {
  ensureRuntime();

  const require = createRequire(moduleUrl);
  return require("electron");
}

export function resolveDevProtocolClient() {
  if (hostPlatform !== "darwin" || !isDevelopment) {
    return null;
  }

  const electronBinaryPath = resolveElectronBinaryPath();
  const launcherBinaryPath = buildMacLauncher(electronBinaryPath);
  return {
    appBundlePath: NodePath.resolve(launcherBinaryPath, "..", "..", ".."),
    appBundleId: APP_BUNDLE_ID,
  };
}
