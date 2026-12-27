import type { ProviderInstanceEnvironment } from "@t3tools/contracts/providerInstance";
import {
  exemptLoopbackFromProxy,
  withNameLookupProxy,
} from "@t3tools/provider-core/server/nameLookupProxy";
import { readableEnvironment } from "@t3tools/provider-core/server/windowsEnvironment";

/**
 * Filter bootstrap, auth, ports, telemetry, Vite, and Electron-as-Node internals case-insensitively
 * because Windows environment names are case-insensitive.
 */
const SCIENT_INTERNAL_ENVIRONMENT_PREFIXES = ["T3CODE_", "T3_", "SCIENT_", "VITE_"] as const;
const SCIENT_INTERNAL_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set([
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_RENDERER_PORT",
  "PORT",
]);

const isScientInternalEnvironmentName = (name: string): boolean => {
  const normalized = name.toUpperCase();
  return (
    SCIENT_INTERNAL_ENVIRONMENT_NAMES.has(normalized) ||
    SCIENT_INTERNAL_ENVIRONMENT_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  );
};

/**
 * Filter only inherited server internals, then apply the instance environment exactly as configured
 * and exempt loopback from proxies. Agents need the user's login toolchains; explicit instance
 * variables remain valid even with internal-looking names. On Windows every name is in upper case,
 * so what reads or sets one by name finds it however it was written. Add no secrets here.
 */
export const agentProcessEnvironment = (input: {
  readonly baseEnv?: NodeJS.ProcessEnv | undefined;
  readonly instanceEnvironment?: ProviderInstanceEnvironment | undefined;
  readonly platform: NodeJS.Platform;
}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = {};
  const inherited = readableEnvironment(input.baseEnv ?? process.env, input.platform);
  for (const [name, value] of Object.entries(inherited)) {
    if (value !== undefined && !isScientInternalEnvironmentName(name)) env[name] = value;
  }
  for (const variable of input.instanceEnvironment ?? []) {
    // An unresolved secret reference carries no value; the registry resolves it for the provider.
    if (typeof variable.value !== "string") continue;
    // Lists of proxy exemptions are joined below, whatever their names' case.
    const folded = variable.name.toUpperCase();
    const name = input.platform === "win32" && folded !== "NO_PROXY" ? folded : variable.name;
    env[name] = variable.value;
  }
  const finished = withNameLookupProxy(env, input.instanceEnvironment);
  exemptLoopbackFromProxy(finished, input.platform);
  return finished;
};

/**
 * For spawners that always merge the server's own environment into the child's
 * (`extendEnv`, SDK transports): names present in `inherited` but absent from
 * `env` are set to `undefined`, which Node omits from the child, so the merge
 * cannot reintroduce what the environment rule removed.
 */
export const withoutInheritedEnvironment = (
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv => {
  const normalize = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const kept = new Set(
    Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [normalize(name)])),
  );
  const masked: NodeJS.ProcessEnv = {};
  const given = { ...env };
  for (const name of Object.keys(inherited)) {
    if (!kept.has(normalize(name))) masked[name] = undefined;
    else if (given[name] === undefined) {
      // Windows: of two spellings Node passes on the first in sort order, even if `undefined`.
      const spelled = Object.keys(given).filter(
        (other) => given[other] !== undefined && normalize(other) === normalize(name),
      );
      given[name] = given[spelled[0]!];
      for (const other of spelled) delete given[other];
    }
  }
  return { ...masked, ...given };
};
