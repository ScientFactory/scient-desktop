// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's symlink has no type argument, and Windows needs a junction to link without elevation.
import * as NodeFSP from "node:fs/promises";

import { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { AntigravityAuthMethod } from "@t3tools/contracts/settings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNodeExecutable, nodeRuntimeUnavailableMessage } from "@t3tools/shared/nodeRuntime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as AcpErrors from "effect-acp/errors";

import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
// SCIENT-FORK:START — plugin skills are projected without their other components.
import {
  projectAntigravityPluginSkills,
  linkAntigravityUserPlugins,
} from "../scient/skills/antigravityPluginSkillProjection.ts";
// SCIENT-FORK:END
// SCIENT-FORK:START — safe skill links and a once-per-helper browser preflight.
import {
  recordAntigravityPreflightChild,
  verifyAntigravityBrowserHelperOnce,
} from "../scient/providerLifecycle/antigravityBrowserHelperPreflight.ts";
import { prepareAntigravitySkillLink } from "../scient/skills/antigravityUserSkillLinks.ts";
// SCIENT-FORK:END
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  antigravityUserSkillDirectories,
  resolveAntigravityUserHome,
} from "./Drivers/AntigravitySkills.ts";

export const ANTIGRAVITY_AUTH_STDOUT_PREFIX =
  "Open the following link to authenticate the ACP server: ";
export const ANTIGRAVITY_AUTH_BROWSER_MARKER = "__T3_ANTIGRAVITY_AUTH_URL__";
export const ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE =
  "Sign in to Antigravity in Settings before you continue.";

// SCIENT-FORK:START — safe pre-browser failure presentation.
export const ANTIGRAVITY_HELPER_PREPARATION_FAILED_MESSAGE =
  "Antigravity could not prepare the sign-in helper. Try again.";
export const ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE =
  "Antigravity could not start its sign-in runtime. Try again.";
export const ANTIGRAVITY_RUNTIME_RESOLUTION_FAILED_MESSAGE =
  "Antigravity could not find a usable sign-in runtime. Review its installation and executable path, then try again.";
export const ANTIGRAVITY_LINK_CAPTURE_FAILED_MESSAGE =
  "Antigravity could not capture the Google sign-in link. Start sign-in again.";

// SCIENT-FORK:END
const maxAuthorizationUrlLength = 16_384;
const maxBrowserHelperLineLength =
  Math.max(ANTIGRAVITY_AUTH_BROWSER_MARKER.length, ANTIGRAVITY_AUTH_STDOUT_PREFIX.length) +
  maxAuthorizationUrlLength +
  2;
const maxStdoutLineBytes = 16 * 1024 * 1024;
const authPrefixBytes = new TextEncoder().encode(ANTIGRAVITY_AUTH_STDOUT_PREFIX);
const decodeUrl = Schema.decodeUnknownEffect(Schema.URLFromString);
const decodeBrowserHelperUrl = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.String));
const ProfileSettingsFile = Schema.Struct({
  auth: Schema.Struct({ type: Schema.String }),
  gcp: Schema.optional(
    Schema.Struct({
      project: Schema.optional(Schema.String),
      location: Schema.optional(Schema.String),
    }),
  ),
});
const encodeProfileSettings = Schema.encodeSync(Schema.fromJsonString(ProfileSettingsFile));
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isAcpTransportError = Schema.is(AcpErrors.AcpTransportError);
// SCIENT-FORK:START — allowlisted failure classification data.
const isSetupError = Schema.is(ProviderSetupError);
const isAcpSpawnError = Schema.is(AcpErrors.AcpSpawnError);
const isAcpProcessExitedError = Schema.is(AcpErrors.AcpProcessExitedError);
const isAcpInputStreamEndedError = Schema.is(AcpErrors.AcpInputStreamEndedError);
const isAcpProtocolParseError = Schema.is(AcpErrors.AcpProtocolParseError);
const helperPreparationDetails: Record<string, true> = {
  "The Scient runtime path cannot be used to suppress Antigravity browser launches.": true,
  "Antigravity browser suppression could not be verified.": true,
  "Antigravity browser suppression verification timed out.": true,
  "The Antigravity profile directory could not be created.": true,
  "The Antigravity profile directory permissions could not be set.": true,
  "The Antigravity profile settings could not be written.": true,
};
const linkCaptureDetails: Record<string, true> = {
  "Antigravity returned an invalid Google sign-in URL.": true,
  "Antigravity returned an invalid Google sign-in marker.": true,
  "Antigravity sent a Google sign-in marker that is too large.": true,
  "Antigravity started more than one Google sign-in request.": true,
};
// SCIENT-FORK:END
const credentialConfigurationMessages: Record<
  Exclude<AntigravityAuthMethod, "oauth-personal">,
  string
> = {
  "oauth-business":
    "Gemini Enterprise needs a Google Cloud project and region in the Antigravity provider settings.",
  "gemini-api-key": "Enter a Gemini API key in the Antigravity provider settings.",
  "agent-platform":
    "Agent Platform needs an API key, or a Google Cloud project and region, in the Antigravity provider settings.",
};
const credentialConfigurationGuidance = Object.values(credentialConfigurationMessages);
// SCIENT-FORK:START — fixed helper preparation guidance.
const missingNodeMessage = nodeRuntimeUnavailableMessage("Antigravity sign-in");
const missingNodeGuidance = `${ANTIGRAVITY_HELPER_PREPARATION_FAILED_MESSAGE} ${missingNodeMessage}`;

// SCIENT-FORK:END
// Python splits BROWSER on path separators before parsing quotes. Exit 0 on EPIPE to prevent browser fallback after cancellation.
const browserHelperSource =
  `process.stderr.on("error",()=>process.exit(0)).write(` +
  `"${ANTIGRAVITY_AUTH_BROWSER_MARKER}"+JSON.stringify(process.argv[1])+"\\n",` +
  `()=>process.exit(0))`;
const browserPreflightUrl = "https://example.invalid/t3-antigravity-browser-preflight";

const removedEnvironmentKeys = new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "AGY_ACP_CCPA_PROJECT",
  "AGY_ACP_ENABLE_OAUTH",
  "GEMINI_HOME",
  "AGY_ACP_FORCE_FILE_STORAGE",
  "ANTIGRAVITY_HARNESS_PATH",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "BROWSER",
  "PYTHONUNBUFFERED",
  "ELECTRON_RUN_AS_NODE",
  // An inherited pipe whose owner exited makes Electron-as-Node print Crashpad errors to stderr.
  "CHROME_CRASHPAD_PIPE_NAME",
]);

export interface AntigravityProfile {
  readonly platform: NodeJS.Platform;
  readonly geminiHome: string;
  readonly acpDirectory: string;
  readonly tokenPath: string;
  readonly browserCommand: string;
  readonly caBundlePath?: string;
}

export interface AntigravityAuthConfig {
  readonly authMethod: AntigravityAuthMethod;
  readonly apiKey: string;
  readonly gcpProject: string;
  readonly gcpLocation: string;
}

const ANTIGRAVITY_PERSONAL_AUTH: AntigravityAuthConfig = {
  authMethod: "oauth-personal",
  apiKey: "",
  gcpProject: "",
  gcpLocation: "",
};

export function antigravityAuthUsesBrowser(authMethod: AntigravityAuthMethod): boolean {
  return authMethod === "oauth-personal" || authMethod === "oauth-business";
}

export function antigravityAuthLabel(authMethod: AntigravityAuthMethod): string {
  switch (authMethod) {
    case "oauth-personal":
      return "Google account";
    case "oauth-business":
      return "Gemini Enterprise";
    case "gemini-api-key":
      return "Gemini API key";
    case "agent-platform":
      return "Agent Platform";
  }
}

export function antigravityAuthConfigIssue(auth: AntigravityAuthConfig): string | null {
  switch (auth.authMethod) {
    case "oauth-personal":
      return null;
    case "oauth-business":
      return auth.gcpProject && auth.gcpLocation
        ? null
        : credentialConfigurationMessages["oauth-business"];
    case "gemini-api-key":
      return auth.apiKey ? null : credentialConfigurationMessages["gemini-api-key"];
    case "agent-platform":
      return auth.apiKey || (auth.gcpProject && auth.gcpLocation)
        ? null
        : credentialConfigurationMessages["agent-platform"];
  }
}

/**
 * `auth.type` names the selected method so a native logout clears only that method's credentials
 * instead of every stored token. Never holds a credential.
 */
function antigravityProfileSettings(auth: AntigravityAuthConfig): string {
  const gcp = {
    ...(auth.gcpProject ? { project: auth.gcpProject } : {}),
    ...(auth.gcpLocation ? { location: auth.gcpLocation } : {}),
  };
  return `${encodeProfileSettings({
    auth: { type: auth.authMethod },
    ...(Object.keys(gcp).length > 0 ? { gcp } : {}),
  })}\n`;
}

export interface AntigravityAuthorizationUrl {
  readonly authorizationUrl: string;
  readonly redirectUri: string;
  readonly state: string;
}

function authSupportError(detail: string, cause?: unknown) {
  return new AcpErrors.AcpTransportError({ detail, cause });
}

const AntigravityHelperResourceCode = Schema.Literals(["EAGAIN", "EMFILE", "ENFILE", "ENOMEM"]);
const isHelperResourceFailure = Schema.is(Schema.Struct({ code: AntigravityHelperResourceCode }));

export const ANTIGRAVITY_HELPER_RESOURCE_MESSAGE =
  "Antigravity's helper process could not start because system resources are temporarily unavailable. Try again shortly.";

/** The OS had no process, file or memory capacity to launch the browser helper. */
export class AntigravityHelperResourceError extends Schema.TaggedError<AntigravityHelperResourceError>()(
  "AntigravityHelperResourceError",
  { code: AntigravityHelperResourceCode, cause: Schema.Defect() },
) {
  override get message(): string {
    return ANTIGRAVITY_HELPER_RESOURCE_MESSAGE;
  }
}

// SCIENT-FORK:START — map owned startup stages without disclosing native payloads.
/** Only adapter-owned details and typed runtime stages may become public auth failures. */
export function antigravityAuthStageFailure(
  error: unknown,
  beforeAuthorizationUrl: boolean,
): string | undefined {
  if (isSetupError(error)) {
    if (beforeAuthorizationUrl && error.operation === "resolve") {
      return ANTIGRAVITY_RUNTIME_RESOLUTION_FAILED_MESSAGE;
    }
    if (error.detail === "Google sign-in expired. Start sign-in again.") {
      return "Google sign-in expired. Start sign-in again.";
    }
    if (error.operation === "configure") {
      for (const message of credentialConfigurationGuidance) {
        if (error.detail === message) return message;
      }
    }
    if (
      beforeAuthorizationUrl &&
      error.detail === "Could not create an Antigravity setup workspace."
    ) {
      return ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE;
    }
    if (error.detail === missingNodeMessage) {
      return missingNodeGuidance;
    }
  }
  if (isAcpTransportError(error)) {
    if (Object.hasOwn(helperPreparationDetails, error.detail ?? "")) {
      return ANTIGRAVITY_HELPER_PREPARATION_FAILED_MESSAGE;
    }
    if (error.detail === missingNodeMessage) {
      return missingNodeGuidance;
    }
    if (Object.hasOwn(linkCaptureDetails, error.detail ?? "")) {
      return ANTIGRAVITY_LINK_CAPTURE_FAILED_MESSAGE;
    }
    if (
      beforeAuthorizationUrl &&
      (error.method === "initialize" ||
        error.detail === "Antigravity sent a protocol line that is too large.")
    ) {
      return ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE;
    }
  }
  if (
    beforeAuthorizationUrl &&
    (isAcpSpawnError(error) ||
      isAcpProcessExitedError(error) ||
      isAcpInputStreamEndedError(error) ||
      isAcpProtocolParseError(error))
  ) {
    return ANTIGRAVITY_RUNTIME_STARTUP_FAILED_MESSAGE;
  }
  return undefined;
}

// SCIENT-FORK:END
// The 1.5 CLI answers `authenticate` with this internal error when it has no sign-in and no display.
const NATIVE_CLI_NO_BROWSER_PREFIX = "No browser is available here";

export function isAntigravitySignInRequiredError(error: unknown): boolean {
  return (
    (isAcpRequestError(error) &&
      (error.code === -32000 ||
        (error.code === -32603 && error.errorMessage.startsWith(NATIVE_CLI_NO_BROWSER_PREFIX)))) ||
    (isAcpTransportError(error) && error.detail === ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)
  );
}

export interface AntigravityInstanceDirectories {
  readonly profile: string;
  /** Per-process temp folders from earlier releases; the driver only sweeps leftovers here. */
  readonly runtimeTemp: string;
  /** Shell shims of running shared processes. */
  readonly shells: string;
}

/** Hashes the instance ID so case-only differences stay separate on case-insensitive filesystems. */
export const resolveAntigravityInstanceDirectories = Effect.fn(
  "resolveAntigravityInstanceDirectories",
)(function* (stateDir: string, instanceId: ProviderInstanceId) {
  const digest = yield* Digest.Digest;
  const path = yield* Path.Path;
  const key = Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(instanceId)));
  return {
    profile: path.join(stateDir, "providers", "antigravity", key),
    runtimeTemp: path.join(stateDir, "antigravity-tmp", key.slice(0, 12)),
    shells: path.join(stateDir, "antigravity-shells"),
  } satisfies AntigravityInstanceDirectories;
});

function quoteBrowserArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function antigravityEnvironment(
  profile: AntigravityProfile,
  baseEnv: NodeJS.ProcessEnv,
  auth: AntigravityAuthConfig,
) {
  const environment: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    // Windows treats environment keys as case-insensitive. Remove aliases too.
    if (!removedEnvironmentKeys.has(key.toUpperCase())) environment[key] = value;
  }
  // Put the GCP pair in settings.json because GOOGLE_API_KEY takes precedence in the environment.
  const credential =
    auth.authMethod === "gemini-api-key" && auth.apiKey
      ? { GEMINI_API_KEY: auth.apiKey }
      : auth.authMethod === "agent-platform" && auth.apiKey
        ? { GOOGLE_API_KEY: auth.apiKey }
        : {};
  return {
    ...environment,
    ...credential,
    ...(profile.caBundlePath !== undefined &&
    baseEnv.SSL_CERT_FILE === undefined &&
    baseEnv.SSL_CERT_DIR === undefined
      ? { SSL_CERT_FILE: profile.caBundlePath }
      : {}),
    // The 1.5 CLI ignores AGY_ACP_FORCE_FILE_STORAGE and keeps Google sign-ins in one OS keyring
    // entry for every profile; 1.5.30+ also refuses `--login` while a terminal session is active.
    // Forced file storage keeps sign-in, chat and logout in the profile; older 1.5 needs SSH_CONNECTION.
    ...(auth.authMethod === "oauth-personal"
      ? {
          SSH_CONNECTION: baseEnv.SSH_CONNECTION || "127.0.0.1 0 127.0.0.1 0",
          AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        }
      : {}),
    GEMINI_HOME: profile.geminiHome,
    AGY_ACP_FORCE_FILE_STORAGE: "1",
    // agy's troubleshooting docs specify "true"; the interactive CLI keeps self-updating with "1".
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    BROWSER: profile.browserCommand,
    PYTHONUNBUFFERED: "1",
    ELECTRON_RUN_AS_NODE: "1",
  };
}

/**
 * Separates what belongs to one thread, which a process that serves several must not carry. That is
 * every T3 Code variable the thread adds: one left in would also keep each thread from sharing.
 */
export const splitSessionEnvironment = (
  environment: NodeJS.ProcessEnv,
  instanceEnvironment: NodeJS.ProcessEnv,
) => {
  const session: Record<string, string> = {};
  const process: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(environment)) {
    if (/^T3(?:CODE)?_/.test(name) && value !== instanceEnvironment[name]) {
      if (value !== undefined) session[name] = value;
    } else process[name] = value;
  }
  return { session, process };
};

/**
 * Bundled Python may look for certificates at paths absent on this Linux distribution.
 * @public SCIENT-FORK: upstream's `agy usage` reader imports it; Scient's limits reader does not.
 */
export const resolveAntigravityCaBundle = Effect.fn("resolveAntigravityCaBundle")(function* (
  platform: NodeJS.Platform,
  baseEnv: NodeJS.ProcessEnv,
) {
  if (platform !== "linux") return undefined;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Relative paths would resolve differently when the agent runs in the project directory.
  for (const candidate of [
    baseEnv.NIX_SSL_CERT_FILE,
    "/etc/ssl/certs/ca-bundle.crt",
    "/etc/ssl/certs/ca-certificates.crt",
    "/etc/pki/tls/certs/ca-bundle.crt",
    "/etc/ssl/cert.pem",
  ]) {
    if (
      candidate &&
      path.isAbsolute(candidate) &&
      (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)))
    ) {
      return candidate;
    }
  }
  return undefined;
});

class AntigravitySkillLinkError extends Schema.TaggedError<AntigravitySkillLinkError>()(
  "AntigravitySkillLinkError",
  { link: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not link Antigravity user configuration at ${this.link}.`;
  }
}

const antigravityUserConfigFiles = [
  ["AGENTS.md"],
  ["GEMINI.md"],
  ["config", "mcp_config.json"],
] as const;

const RuleCopiesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodeRuleCopies = Schema.decodeUnknownOption(RuleCopiesJson);
const encodeRuleCopies = Schema.encodeSync(RuleCopiesJson);

const isSymlink = (fs: FileSystem.FileSystem, filePath: string) =>
  fs.readLink(filePath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

const ProfileSkillsConfigPath = Schema.Struct({ path: Schema.String });
const ProfileSkillsConfigJson = Schema.fromJsonString(
  Schema.Struct({
    inherits: Schema.optional(Schema.Array(ProfileSkillsConfigPath)),
    entries: Schema.optional(Schema.Array(ProfileSkillsConfigPath)),
  }),
);
const decodeProfileSkillsConfig = Schema.decodeUnknownOption(ProfileSkillsConfigJson);
const encodeProfileSkillsConfig = Schema.encodeSync(ProfileSkillsConfigJson);

/**
 * agy counts each skill's configured path against its skill-list budget, so linking ~/.gemini's
 * skill folders under the long profile path evicts skills. agy also denies reads through links
 * that leave --gemini-dir. Referencing the global paths in skills.json avoids both problems.
 */
const syncAntigravityUserSkillsConfig = Effect.fn("syncAntigravityUserSkillsConfig")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
  }): Effect.fn.Return<
    "synced" | "profile-owned" | "failed",
    never,
    FileSystem.FileSystem | Path.Path
  > {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const userGemini = path.join(input.userHome, ".gemini");
    const userSkillDirectories = antigravityUserSkillDirectories(path, userGemini);
    const userSkillsJson = path.join(userGemini, "config", "skills.json");
    const profileSkillsJson = path.join(input.profileDirectory, "config", "skills.json");
    const isType = (target: string, type: FileSystem.File.Type) =>
      fs.stat(target).pipe(
        Effect.map((info) => info.type === type),
        Effect.orElseSucceed(() => false),
      );

    return yield* Effect.gen(function* () {
      if (yield* isSymlink(fs, path.dirname(profileSkillsJson))) return "profile-owned" as const;
      const entries: Array<{ readonly path: string }> = [];
      for (const directory of userSkillDirectories) {
        if (yield* isType(directory, "Directory")) entries.push({ path: directory });
      }
      const inherits = (yield* isType(userSkillsJson, "File")) ? [{ path: userSkillsJson }] : [];
      const desired =
        entries.length === 0 && inherits.length === 0
          ? undefined
          : `${encodeProfileSkillsConfig({
              ...(inherits.length > 0 ? { inherits } : {}),
              ...(entries.length > 0 ? { entries } : {}),
            })}\n`;

      // Earlier versions linked (POSIX) or copied (Windows) ~/.gemini/config/skills.json here.
      const linkTarget = yield* fs.readLink(profileSkillsJson).pipe(
        Effect.map((target): string | undefined => target),
        Effect.orElseSucceed(() => undefined),
      );
      const isLegacyLink =
        linkTarget !== undefined &&
        path.resolve(path.dirname(profileSkillsJson), linkTarget) === path.resolve(userSkillsJson);
      if (linkTarget !== undefined && !isLegacyLink) return "profile-owned" as const;
      const current = isLegacyLink
        ? undefined
        : yield* fs.readFileString(profileSkillsJson).pipe(
            Effect.map((text): string | undefined => text),
            Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
          );
      if (current !== undefined && current !== "" && current !== desired) {
        const legacyCopy = yield* fs
          .readFileString(path.join(input.profileDirectory, ".t3-rule-copies.json"))
          .pipe(
            Effect.map(
              (text) => Option.getOrUndefined(decodeRuleCopies(text))?.["config/skills.json"],
            ),
            Effect.orElseSucceed(() => undefined),
          );
        const references = Option.getOrUndefined(decodeProfileSkillsConfig(current));
        const hasInherits =
          references?.inherits !== undefined &&
          references.inherits.length === 1 &&
          references.inherits[0]?.path === userSkillsJson;
        const entryPaths = references?.entries?.map((entry) => entry.path);
        // Entries must be our global roots in our order, with no extras or duplicates.
        const hasEntries =
          entryPaths !== undefined &&
          entryPaths.length > 0 &&
          entryPaths.join("\0") ===
            userSkillDirectories.filter((directory) => entryPaths.includes(directory)).join("\0");
        // Decoding drops unknown keys such as include_only, so only an exact re-encode is ours.
        const isGenerated =
          references !== undefined &&
          `${encodeProfileSkillsConfig(references)}\n` === current &&
          (references.inherits === undefined || hasInherits) &&
          (references.entries === undefined || hasEntries) &&
          (hasInherits || hasEntries);
        if (!isGenerated && current !== legacyCopy) return "profile-owned" as const;
      }

      if (desired === undefined) {
        if (isLegacyLink || current !== undefined) {
          yield* fs
            .remove(profileSkillsJson)
            .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void));
        }
      } else if (isLegacyLink) {
        // writeFileStringAtomically follows symlinks; rename directly to replace the link atomically.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const tempPath = yield* fs.makeTempFileScoped({
              directory: path.dirname(profileSkillsJson),
              prefix: "t3-skills-",
            });
            yield* fs.writeFileString(tempPath, desired);
            yield* fs.rename(tempPath, profileSkillsJson);
          }),
        );
      } else if (current !== desired) {
        yield* writeFileStringAtomically({ filePath: profileSkillsJson, contents: desired });
      }
      return "synced" as const;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user skills are not referenced from the profile.", {
          profileSkillsJson,
          error,
        }).pipe(Effect.as("failed" as const)),
      ),
    );
  },
);

/** Private GEMINI_HOME isolates credentials and hooks; link global rules, MCP servers and, as a fallback, skills from the real ~/.gemini.
 * Project plugin skills separately so their MCP servers, hooks, rules and credentials stay isolated.
 * Failed links cost skills, never the session; existing real directories remain untouched. */
const linkAntigravityUserConfig = Effect.fn("linkAntigravityUserConfig")(function* (input: {
  readonly profileDirectory: string;
  readonly userHome: string;
  readonly platform: NodeJS.Platform;
  readonly linkSkillDirectories: boolean;
}): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const userGemini = path.join(input.userHome, ".gemini");
  const links = antigravityUserSkillDirectories(path, input.profileDirectory);
  const targets = antigravityUserSkillDirectories(path, userGemini);
  const directoryType = input.platform === "win32" ? "junction" : "dir";
  for (const [link, target, type] of [
    [links[0], targets[0], directoryType],
    [links[1], targets[1], directoryType],
    [
      path.join(input.profileDirectory, "config", "rules"),
      path.join(userGemini, "config", "rules"),
      directoryType,
    ],
    // File symlinks need elevation or Developer Mode on Windows, so config files are copied there.
    ...(input.platform === "win32"
      ? []
      : antigravityUserConfigFiles.map(
          (segments) =>
            [
              path.join(input.profileDirectory, ...segments),
              path.join(userGemini, ...segments),
              "file",
            ] as const,
        )),
  ] as const) {
    yield* Effect.gen(function* () {
      const parentDir = path.dirname(link);
      if (parentDir !== input.profileDirectory && (yield* isSymlink(fs, parentDir))) return;
      // SCIENT-FORK:START — a dangling directory link, ours or custom, makes session/new fail.
      if (type !== "file" && (yield* prepareAntigravitySkillLink({ link, target }))) return;
      // SCIENT-FORK:END
      const retireSkillLink =
        !input.linkSkillDirectories && (link === links[0] || link === links[1]);
      if (retireSkillLink || !(yield* fs.exists(target))) {
        // We create absolute links. Normalizing a custom link can collapse ".." across a symlink.
        const previous = yield* fs.readLink(link).pipe(Effect.option);
        if (Option.isSome(previous) && previous.value === target) yield* fs.remove(link);
        return;
      }
      const existing = yield* fs.readLink(link).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined),
        // An empty folder or file is the harness's placeholder from a launch without the link
        // (the CLI writes a 0-byte mcp_config.json). rmdir refuses a non-empty folder.
        Effect.catch((error) =>
          Effect.tryPromise({
            try: async () => {
              const info = await NodeFSP.lstat(link);
              if (info.isFile() && info.size === 0) return NodeFSP.unlink(link);
              return NodeFSP.rmdir(link);
            },
            catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
          }).pipe(
            Effect.as(undefined),
            Effect.mapError(() => error),
          ),
        ),
      );
      if (existing !== undefined) return;
      yield* fs.makeDirectory(parentDir, { recursive: true });
      yield* Effect.tryPromise({
        try: () => NodeFSP.symlink(target, link, type),
        catch: (cause) => new AntigravitySkillLinkError({ link, cause }),
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Antigravity user configuration is not linked into the profile.", {
          link,
          target,
          error,
        }),
      ),
    );
  }
});

/** Copies refresh each launch; the recorded copy keeps edited files untouched, and clears the retired skills.json record once handled. */
const copyAntigravityUserConfigFiles = Effect.fn("copyAntigravityUserConfigFiles")(
  function* (input: {
    readonly profileDirectory: string;
    readonly userHome: string;
    readonly clearLegacySkillsCopy: boolean;
  }): Effect.fn.Return<void, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const manifestPath = path.join(input.profileDirectory, ".t3-rule-copies.json");
    const readOptional = (file: string) =>
      fs.readFileString(file).pipe(Effect.orElseSucceed((): string | undefined => undefined));
    const manifestText = yield* readOptional(manifestPath);
    const copies: Record<string, string> = {
      ...Option.getOrElse(decodeRuleCopies(manifestText), () => ({})),
    };
    if (input.clearLegacySkillsCopy) delete copies["config/skills.json"];
    for (const segments of antigravityUserConfigFiles) {
      const key = segments.join("/");
      const link = path.join(input.profileDirectory, ...segments);
      const target = path.join(input.userHome, ".gemini", ...segments);
      yield* Effect.gen(function* () {
        const parentDir = path.dirname(link);
        if (
          (parentDir !== input.profileDirectory && (yield* isSymlink(fs, parentDir))) ||
          (yield* isSymlink(fs, link))
        ) {
          delete copies[key];
          return;
        }
        const current = yield* readOptional(link);
        if (current !== undefined && current !== "" && current !== copies[key]) {
          delete copies[key];
          return;
        }
        const source = yield* readOptional(target);
        if (source === undefined) {
          if (current !== undefined) yield* fs.remove(link);
          delete copies[key];
          return;
        }
        yield* fs.makeDirectory(parentDir, { recursive: true });
        yield* fs.writeFileString(link, source);
        copies[key] = source;
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Antigravity user configuration is not copied into the profile.", {
            link,
            target,
            error,
          }),
        ),
      );
    }
    yield* fs
      .writeFileString(manifestPath, encodeRuleCopies(copies))
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Antigravity rule copy record could not be written.", { error }),
        ),
      );
  },
);

export const prepareAntigravityProfile = Effect.fn("prepareAntigravityProfile")(function* (input: {
  readonly profileDirectory: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly runtimeExecutablePath?: string;
  readonly platform?: NodeJS.Platform;
  readonly auth?: AntigravityAuthConfig;
  readonly userHome?: string;
  // SCIENT-FORK:START — the agy CLI reads the user's plugins through a link; paired runtimes get a projection.
  readonly nativePlugins?: boolean;
  // SCIENT-FORK:END
}) {
  const auth = input.auth ?? ANTIGRAVITY_PERSONAL_AUTH;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = input.platform ?? (yield* HostProcess.Platform);
  const userHome =
    input.userHome ??
    resolveAntigravityUserHome(
      platform,
      input.baseEnv ?? process.env,
      yield* HostProcess.HomeDirectory,
    );
  const runtimeExecutablePath =
    input.runtimeExecutablePath ??
    (yield* resolveNodeExecutable("Antigravity sign-in", input.baseEnv).pipe(
      Effect.mapError(
        (cause) =>
          new AcpErrors.AcpTransportError({
            detail: nodeRuntimeUnavailableMessage("Antigravity sign-in"),
            cause,
          }),
      ),
    ));
  const helperExecutable =
    platform === "win32" ? runtimeExecutablePath.replaceAll("\\", "/") : runtimeExecutablePath;
  const browserArguments = [helperExecutable, "-e", browserHelperSource, "--", "%s"];
  const browserCommand = browserArguments.map(quoteBrowserArgument).join(" ");
  if (
    browserCommand.includes(platform === "win32" ? ";" : ":") ||
    helperExecutable.includes("\r") ||
    helperExecutable.includes("\n") ||
    helperExecutable.includes("\0") ||
    helperExecutable.includes("%s")
  ) {
    return yield* authSupportError(
      "The Scient runtime path cannot be used to suppress Antigravity browser launches.",
    );
  }

  const geminiHome = path.resolve(input.profileDirectory);
  const acpDirectory = path.join(geminiHome, "antigravity-acp");
  const caBundlePath = yield* resolveAntigravityCaBundle(platform, input.baseEnv ?? process.env);
  const profile: AntigravityProfile = {
    platform,
    geminiHome,
    acpDirectory,
    tokenPath: path.join(acpDirectory, "acp_token.json"),
    browserCommand,
    ...(caBundlePath === undefined ? {} : { caBundlePath }),
  };
  const environment = antigravityEnvironment(profile, input.baseEnv ?? process.env, auth);
  yield* Effect.gen(function* () {
    const child = yield* spawner
      .spawn(
        ChildProcess.make(
          helperExecutable,
          ["-e", browserHelperSource, "--", browserPreflightUrl],
          { env: environment, extendEnv: false, shell: false },
        ),
      )
      .pipe(
        Effect.mapError((cause) => {
          if (!isHelperResourceFailure(cause.cause)) return cause;
          return authSupportError(
            ANTIGRAVITY_HELPER_RESOURCE_MESSAGE,
            new AntigravityHelperResourceError({ code: cause.cause.code, cause }),
          );
        }),
      );
    // SCIENT-FORK:START — a timed-out preflight can force-kill this helper.
    yield* recordAntigravityPreflightChild(child);
    // SCIENT-FORK:END
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 4_096 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 4_096 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    if (
      Number(exitCode) !== 0 ||
      stdout.bytes !== 0 ||
      stdout.truncated ||
      stderr.truncated ||
      stderr.text !== `${ANTIGRAVITY_AUTH_BROWSER_MARKER}"${browserPreflightUrl}"\n`
    ) {
      return yield* authSupportError("Antigravity browser suppression could not be verified.");
    }
  }).pipe(
    // SCIENT-FORK:START — verified once per helper; a timeout does not wait for its teardown.
    verifyAntigravityBrowserHelperOnce({
      spawner,
      helperExecutable,
      environment,
      timeout: "30 seconds",
      onTimeout: () => authSupportError("Antigravity browser suppression verification timed out."),
    }),
    // SCIENT-FORK:END
    Effect.mapError((error) =>
      error._tag === "AcpTransportError"
        ? error
        : authSupportError("Antigravity browser suppression could not be verified.", error),
    ),
  );

  for (const directory of [geminiHome, acpDirectory]) {
    yield* fs
      .makeDirectory(directory, { recursive: true, mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          authSupportError("The Antigravity profile directory could not be created."),
        ),
      );
    if (platform !== "win32") {
      yield* fs
        .chmod(directory, 0o700)
        .pipe(
          Effect.mapError(() =>
            authSupportError("The Antigravity profile directory permissions could not be set."),
          ),
        );
    }
  }
  yield* fs
    .writeFileString(path.join(acpDirectory, "settings.json"), antigravityProfileSettings(auth))
    .pipe(
      Effect.mapError(() =>
        authSupportError("The Antigravity profile settings could not be written."),
      ),
    );
  const skillsSync = yield* syncAntigravityUserSkillsConfig({
    profileDirectory: geminiHome,
    userHome,
  });
  yield* linkAntigravityUserConfig({
    profileDirectory: geminiHome,
    userHome,
    platform,
    linkSkillDirectories:
      skillsSync !== "synced" ||
      // SCIENT-FORK: the paired managed harness keeps the skill links it is known to load.
      input.nativePlugins === false,
  });
  if (platform === "win32") {
    yield* copyAntigravityUserConfigFiles({
      profileDirectory: geminiHome,
      userHome,
      clearLegacySkillsCopy: skillsSync !== "failed",
    });
  }
  // SCIENT-FORK:START — see nativePlugins. A config folder linked elsewhere belongs to the user.
  if (!(yield* isSymlink(fs, path.join(geminiHome, "config")))) {
    yield* input.nativePlugins
      ? linkAntigravityUserPlugins({ profileDirectory: geminiHome, userHome, platform })
      : projectAntigravityPluginSkills({ profileDirectory: geminiHome, userHome, platform });
  }
  // SCIENT-FORK:END
  return profile;
});

export function buildAntigravityAcpSpawnInput(input: {
  readonly installation: {
    readonly executablePath: string;
    readonly harnessPath: string | null;
  };
  readonly profile: AntigravityProfile;
  readonly cwd: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly auth?: AntigravityAuthConfig;
  readonly logFile?: string | undefined;
}): AcpSessionRuntime.AcpSpawnInput {
  return {
    command: input.installation.executablePath,
    // The agy CLI has no harness sibling and serves ACP through its `acp` subcommand.
    // The harness can survive a failed local agent and return end_turn; its native
    // logs are the failure signal, so the transport must receive them.
    args:
      input.installation.harnessPath === null
        ? [
            "acp",
            "--gemini-dir",
            input.profile.geminiHome,
            "--app-data-dir",
            // The CLI joins this beneath gemini-dir, including when the value is absolute.
            "antigravity-acp",
            ...(input.logFile === undefined ? [] : ["--log-file", input.logFile]),
          ]
        : [...(input.profile.platform === "linux" ? ["--uid="] : []), "--alsologtostderr"],
    cwd: input.cwd,
    env: {
      ...antigravityEnvironment(
        input.profile,
        input.baseEnv ?? process.env,
        input.auth ?? ANTIGRAVITY_PERSONAL_AUTH,
      ),
      ...(input.installation.harnessPath === null
        ? {}
        : { ANTIGRAVITY_HARNESS_PATH: input.installation.harnessPath }),
    },
    extendEnv: false,
  };
}

/** Where `agy acp --login` sends Google; the page shows a code the user pastes back. */
const ANTIGRAVITY_CODE_REDIRECT_URI = "https://antigravity.google/oauth-callback";

export const parseAntigravityAuthorizationUrl = Effect.fn("parseAntigravityAuthorizationUrl")(
  function* (
    authorizationUrl: string,
    kind: "loopback" | "code" = "loopback",
  ): Effect.fn.Return<AntigravityAuthorizationUrl, AcpErrors.AcpError> {
    const invalidUrl = () =>
      authSupportError("Antigravity returned an invalid Google sign-in URL.");
    if (authorizationUrl.length > maxAuthorizationUrlLength || /\s/.test(authorizationUrl)) {
      return yield* invalidUrl();
    }
    const url = yield* decodeUrl(authorizationUrl).pipe(Effect.mapError(invalidUrl));
    const state = url.searchParams.get("state");
    const redirectUri = url.searchParams.get("redirect_uri");
    if (
      url.origin !== "https://accounts.google.com" ||
      url.pathname !== (kind === "loopback" ? "/o/oauth2/v2/auth" : "/o/oauth2/auth") ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      url.searchParams.getAll("state").length !== 1 ||
      url.searchParams.getAll("redirect_uri").length !== 1 ||
      url.searchParams.getAll("response_type").length !== 1 ||
      url.searchParams.get("response_type") !== "code" ||
      state === null ||
      state.length === 0 ||
      state.length > 512 ||
      /\s/.test(state) ||
      redirectUri === null ||
      (kind === "loopback"
        ? !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/$/.test(redirectUri)
        : redirectUri !== ANTIGRAVITY_CODE_REDIRECT_URI)
    ) {
      return yield* invalidUrl();
    }
    if (kind === "code") return { authorizationUrl, redirectUri, state };
    const redirect = yield* decodeUrl(redirectUri).pipe(Effect.mapError(invalidUrl));
    if (Number(redirect.port) < 1_024) return yield* invalidUrl();
    return { authorizationUrl, redirectUri, state };
  },
);

/**
 * What `agy acp --login` reads after its link: the code the Antigravity page shows, or that page's
 * URL, which must answer this sign-in. Undefined for anything else, including any line break.
 */
export function antigravityLoginResponse(
  pending: AntigravityAuthorizationUrl,
  response: string,
): string | undefined {
  const value = response.trim();
  if (/^[\w./~-]{1,2048}$/.test(value)) return value;
  if (value.length > maxAuthorizationUrlLength || /\s/.test(value)) return undefined;
  const url = URL.parse(value);
  if (
    url === null ||
    `${url.origin}${url.pathname}` !== pending.redirectUri ||
    url.username !== "" ||
    url.password !== "" ||
    url.searchParams.getAll("state").length !== 1 ||
    url.searchParams.get("state") !== pending.state ||
    url.searchParams.getAll("code").length !== 1 ||
    !url.searchParams.get("code")
  ) {
    return undefined;
  }
  return value;
}

export function makeAntigravityStdoutTransform(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  const handleLine = Effect.fn("antigravityAuthSupport.handleStdoutLine")(function* (
    line: Uint8Array,
  ) {
    if (!authPrefixBytes.every((byte, index) => line[index] === byte)) return [line];
    const message = new TextDecoder().decode(line).replace(/\r?\n$/, "");
    const request = yield* parseAntigravityAuthorizationUrl(
      message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length),
    );
    if (!input.onAuthorizationUrl) {
      return yield* authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE);
    }
    yield* input.onAuthorizationUrl(request.authorizationUrl);
    return [];
  });

  return (
    stdout: ChildProcessSpawner.ChildProcessHandle["stdout"],
  ): Stream.Stream<Uint8Array, PlatformError.PlatformError | AcpErrors.AcpError> =>
    Stream.suspend(() => {
      let pending: Uint8Array[] = [];
      let pendingBytes = 0;
      const finishLine = () => {
        const line = Buffer.concat(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
        return line;
      };
      return stdout.pipe(
        Stream.mapEffect(
          Effect.fn("antigravityAuthSupport.splitStdoutLines")(function* (chunk: Uint8Array) {
            const lines: Uint8Array[] = [];
            let offset = 0;
            while (offset < chunk.byteLength) {
              const newline = chunk.indexOf(10, offset);
              const end = newline === -1 ? chunk.byteLength : newline + 1;
              const part = chunk.subarray(offset, end);
              if (pendingBytes + part.byteLength > maxStdoutLineBytes) {
                return yield* authSupportError(
                  "Antigravity sent a protocol line that is too large.",
                );
              }
              pending.push(part);
              pendingBytes += part.byteLength;
              if (newline !== -1) lines.push(finishLine());
              offset = end;
            }
            return lines;
          }),
        ),
        Stream.flatMap(Stream.fromIterable),
        Stream.concat(
          Stream.suspend(() => (pendingBytes > 0 ? Stream.succeed(finishLine()) : Stream.empty)),
        ),
        Stream.mapEffect(handleLine),
        Stream.flatMap(Stream.fromIterable),
      );
    });
}

// glog records from the managed harness after which its ACP process can no longer run a turn.
const ANTIGRAVITY_HARNESS_FAILURE_LOG =
  /^[IWEF]\d{4} \d{2}:\d{2}:\d{2}\.\d+ +\d+ (?:local_connection\.py:\d+\] harness stderr: Agent run failed:|server\.py:\d+\] (?:Failed to rebuild agent for session |Agent connection lost for session ))/;

// SCIENT-FORK:START — bounded stderr and fatal malformed authorization markers.
export function makeAntigravityStderrHandler(
  input: {
    readonly onAuthorizationUrl?: (
      authorizationUrl: string,
    ) => Effect.Effect<void, AcpErrors.AcpError>;
  } = {},
) {
  let pending = "";
  let discardingLine = false;
  // Untraced: with native logs on stderr this runs for every harness log line.
  const handleLine = Effect.fnUntraced(function* (line: string) {
    const message = line.endsWith("\r") ? line.slice(0, -1) : line;
    if (ANTIGRAVITY_HARNESS_FAILURE_LOG.test(message)) {
      return yield* new AcpErrors.AcpTransportError({
        method: "session/prompt",
        detail:
          "Antigravity's local agent connection failed. Send a follow-up to resume with a fresh process.",
        cause: undefined,
      });
    }
    if (
      !message.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX) &&
      !message.startsWith(ANTIGRAVITY_AUTH_BROWSER_MARKER)
    ) {
      return;
    }
    if (message.length > maxBrowserHelperLineLength) {
      return yield* authSupportError("Antigravity sent a Google sign-in marker that is too large.");
    }
    const url = message.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX)
      ? Effect.succeed(message.slice(ANTIGRAVITY_AUTH_STDOUT_PREFIX.length))
      : decodeBrowserHelperUrl(message.slice(ANTIGRAVITY_AUTH_BROWSER_MARKER.length)).pipe(
          Effect.mapError(() =>
            authSupportError("Antigravity returned an invalid Google sign-in marker."),
          ),
        );
    yield* url.pipe(
      Effect.flatMap(parseAntigravityAuthorizationUrl),
      Effect.flatMap((request) =>
        input.onAuthorizationUrl
          ? input.onAuthorizationUrl(request.authorizationUrl)
          : Effect.fail(authSupportError(ANTIGRAVITY_SIGN_IN_REQUIRED_MESSAGE)),
      ),
    );
  });

  return Effect.fn("antigravityAuthSupport.handleStderr")(function* (text: string) {
    let offset = 0;
    while (offset < text.length) {
      const newline = text.indexOf("\n", offset);
      const end = newline === -1 ? text.length : newline;
      if (!discardingLine) {
        pending += text.slice(offset, end);
        if (pending.length > maxBrowserHelperLineLength) {
          if (
            pending.startsWith(ANTIGRAVITY_AUTH_STDOUT_PREFIX) ||
            pending.startsWith(ANTIGRAVITY_AUTH_BROWSER_MARKER)
          ) {
            return yield* authSupportError(
              "Antigravity sent a Google sign-in marker that is too large.",
            );
          }
          pending = "";
          discardingLine = true;
        }
      }
      if (newline === -1) return;
      if (!discardingLine) yield* handleLine(pending);
      pending = "";
      discardingLine = false;
      offset = newline + 1;
    }
  });
}

// SCIENT-FORK:END
