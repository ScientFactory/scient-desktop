import { OMP_MINIMUM_VERSION } from "@scientfactory/provider-runtime";
import {
  ProviderDriverKind,
  type ProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Schema from "effect/Schema";
import { OMP_RPC_PROTOCOL_V2 } from "effect-omp-rpc/schema";

import { agentProcessEnvironment } from "../agentProcessEnvironment.ts";
import type { OmpTarget } from "../omp/OmpTarget.ts";
import { isOfferedScientAgentAccount } from "../../scient/providerLifecycle/ScientAgentConnectionActions.ts";

/** The oldest Scient Agent release this server drives. */
const SCIENT_AGENT_MINIMUM_VERSION = "0.1.0";
/**
 * Scient Agent is ScientFactory's own product, checked against Scient before each release, so this
 * server accepts any release that speaks its RPC protocol: no ceiling on the product's version and
 * none on the Oh My Pi release it is built from. A managed update is also test-run before it is
 * activated.
 */

const SCIENT_AGENT_PRODUCT = "scient-agent";

/** What `scient-agent --runtime-info` prints: one JSON object. */
const ScientAgentRuntimeInfo = Schema.Struct({
  capabilities: Schema.optionalKey(
    Schema.Struct({ modelDiscoveryRefresh: Schema.optionalKey(Schema.Boolean) }),
  ),
  product: Schema.String,
  version: Schema.String,
  upstream: Schema.Struct({ name: Schema.String, version: Schema.String }),
  rpcProtocolVersions: Schema.Array(Schema.Finite),
});
const decodeRuntimeInfo = Schema.decodeUnknownOption(Schema.fromJsonString(ScientAgentRuntimeInfo));
const decodeHostCommands = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ hostCommands: Schema.Array(Schema.String) })),
);

/**
 * Scient's own commands this executable says a host may run. An older one lists none and would
 * read a command's word as a prompt.
 */
export const scientAgentHostCommands = (stdout: string): ReadonlyArray<string> => {
  const info = decodeHostCommands(stdout.trim());
  return info._tag === "Some" ? info.value.hostCommands : [];
};

const decodeEnableSources = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ enableSources: Schema.Array(Schema.String) })),
);

/**
 * The opt-in discovery sources this executable can load (`claude-plugins`, `codex-plugins`). An
 * older one lists none.
 */
export const scientAgentEnableSources = (stdout: string): ReadonlyArray<string> => {
  const info = decodeEnableSources(stdout.trim());
  return info._tag === "Some" ? info.value.enableSources : [];
};

/**
 * The Codex plugins from OpenAI's online catalogs that Codex reports installed and turned on, a
 * JSON list of `<name>@<marketplace>` ids: Codex keeps them out of the `config.toml` the agent's
 * `codex-plugins` source reads, so Scient lists them for it.
 */
export const SCIENT_AGENT_CODEX_REMOTE_PLUGINS_ENV = "SCIENT_AGENT_CODEX_REMOTE_PLUGINS";

const decodeHostEnvironment = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ hostEnvironment: Schema.Array(Schema.String) })),
);

/** The host environment variables this executable reads that an older one ignores. */
export const scientAgentHostEnvironment = (stdout: string): ReadonlyArray<string> => {
  const info = decodeHostEnvironment(stdout.trim());
  return info._tag === "Some" ? info.value.hostEnvironment : [];
};

/**
 * Runs Scient's own helper sessions (titles, probes, sign-in) without plugin hooks; skills and MCP
 * still load. Supporting builds list it in runtime-info `hostEnvironment`, but it is sent
 * unconditionally: older builds ignore it, and the first probe precedes runtime info.
 */
export const SCIENT_AGENT_NO_PLUGIN_HOOKS_ENV = "SCIENT_AGENT_DISABLE_PLUGIN_HOOKS";

/** The environment for a Scient Agent process Scient starts for itself, not for the person. */
export const scientAgentHelperEnvironment = (
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv => ({ ...environment, [SCIENT_AGENT_NO_PLUGIN_HOOKS_ENV]: "1" });

const decodeAgentPlugins = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      agentPlugins: Schema.Struct({
        versions: Schema.Array(Schema.String),
        components: Schema.Array(Schema.String),
      }),
    }),
  ),
);

/** What a build that predates `agentPlugins` in its runtime info loads from `--plugin-dir`. */
export const SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO = {
  versions: ["1.0.0"],
  components: ["skills", "mcp"],
} as const;

/** The build must accept host roots before Desktop can offer its portable hooks. */
export const scientAgentAgentPlugins = (
  stdout: string,
): { readonly versions: ReadonlyArray<string>; readonly components: ReadonlyArray<string> } => {
  const info = decodeAgentPlugins(stdout.trim());
  if (info._tag === "None") return SCIENT_AGENT_AGENT_PLUGINS_BEFORE_RUNTIME_INFO;
  const { versions, components } = info.value.agentPlugins;
  return {
    versions,
    components: scientAgentHostEnvironment(stdout).includes("SCIENT_AGENT_PLUGIN_DATA_DIRS")
      ? components
      : components.filter((part) => part !== "hooks"),
  };
};

const SCIENT_AGENT_UPSTREAM = "oh-my-pi";
/**
 * A release version: three numbers without leading zeros, and an optional
 * prerelease whose identifiers start with a letter or digit. The shared
 * comparator reads the prerelease after the first hyphen, so one that starts
 * with a hyphen would compare as the stable release.
 */
const SEMVER =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u;

const isSupportedScientAgentVersion = (version: string): boolean =>
  SEMVER.test(version) && compareSemverVersions(version, SCIENT_AGENT_MINIMUM_VERSION) >= 0;

const isSupportedUpstreamVersion = (version: string): boolean =>
  SEMVER.test(version) && compareSemverVersions(version, OMP_MINIMUM_VERSION) >= 0;

const requiresNewerRpcProtocol = (stdout: string): boolean => {
  const info = decodeRuntimeInfo(stdout.trim());
  return (
    info._tag === "Some" &&
    info.value.product === SCIENT_AGENT_PRODUCT &&
    isSupportedScientAgentVersion(info.value.version) &&
    !info.value.rpcProtocolVersions.includes(OMP_RPC_PROTOCOL_V2) &&
    info.value.rpcProtocolVersions.some((version) => version > OMP_RPC_PROTOCOL_V2)
  );
};

/**
 * Scient Agent: ScientFactory's agent, built from Oh My Pi. It speaks the same
 * RPC protocol, and is a separate product with its own executable, state and
 * updates. Nothing here is shared with an Oh My Pi installation.
 */
export const scientAgentTarget: OmpTarget = {
  driverKind: ProviderDriverKind.make("scient"),
  displayName: "Scient",
  name: "Scient Agent",
  nameWithArticle: "a Scient Agent",
  stateNamespace: "scient-agent",
  environment: {
    agentDir: "SCIENT_AGENT_DIR",
    profile: "SCIENT_AGENT_PROFILE",
    profileFallback: "SCIENT_AGENT_PROFILE_FALLBACK",
    sessionDir: "SCIENT_AGENT_SESSION_DIR",
  },
  identityArgs: ["--runtime-info"],
  // The product must name itself: an `omp` executable prints usage for this
  // flag, so it can never pass as Scient Agent.
  identify: (stdout) => {
    const info = decodeRuntimeInfo(stdout.trim());
    if (info._tag === "None") return undefined;
    const { product, version, upstream, rpcProtocolVersions } = info.value;
    return product === SCIENT_AGENT_PRODUCT &&
      isSupportedScientAgentVersion(version) &&
      upstream.name === SCIENT_AGENT_UPSTREAM &&
      isSupportedUpstreamVersion(upstream.version) &&
      rpcProtocolVersions.includes(OMP_RPC_PROTOCOL_V2)
      ? {
          version,
          runtimeVersion: upstream.version,
          ...(info.value.capabilities?.modelDiscoveryRefresh === true
            ? { modelDiscoveryRefresh: true }
            : {}),
        }
      : undefined;
  },
  unsupportedDetail: `This is not a Scient Agent release this version of Scient supports (${SCIENT_AGENT_MINIMUM_VERSION} or newer). Check the configured executable.`,
  needsNewerApp: requiresNewerRpcProtocol,
  newerAppDetail:
    "This Scient Agent release needs a newer version of Scient. Update Scient to use it.",
  minimumVersion: SCIENT_AGENT_MINIMUM_VERSION,
  noModelsHint:
    "Sign in to a model account, add a custom model in Settings, or start a local model server such as Ollama.",
  offersModel: (model) => isOfferedScientAgentAccount(model.provider),
  // Apple's on-device model holds 8,192 tokens; the agent's opening prompt alone is over 21,000.
  unavailableModelReason: (model) =>
    model.provider === "apple" ? "Too small to hold Scient Agent's instructions." : undefined,
  // Each release is checked to resume the sessions earlier releases wrote, so threads keep their
  // native history across an update to a later Oh My Pi, major or not.
  resumesEarlierUpstreamSessions: true,
};

/** The directory Scient Agent keeps all of its own files in, assigned by this server. */
const SCIENT_AGENT_ROOT_ENV = "SCIENT_AGENT_ROOT";
/** The agent's own variables: where its state, sessions, caches and settings overlays live. */
const SCIENT_AGENT_ENV_PREFIX = "SCIENT_AGENT_";

/**
 * Scient Agent owns its config root: drop inherited/instance SCIENT_AGENT variables except the
 * assigned root. Preserve OMP variables so stock omp launched by the agent's shell retains the
 * user's configuration.
 */
export const scientAgentProcessEnvironment = (input: {
  readonly baseEnv?: NodeJS.ProcessEnv;
  readonly instanceEnvironment?: ProviderInstanceEnvironment | undefined;
  readonly root: string;
  readonly platform: NodeJS.Platform;
}): NodeJS.ProcessEnv => {
  const env = agentProcessEnvironment({
    baseEnv: input.baseEnv,
    instanceEnvironment: input.instanceEnvironment,
    platform: input.platform,
  });
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith(SCIENT_AGENT_ENV_PREFIX)) delete env[name];
  }
  env[SCIENT_AGENT_ROOT_ENV] = input.root;
  return env;
};
