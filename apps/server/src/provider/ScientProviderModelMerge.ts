/**
 * Scient's model-merge policy for providers whose catalogs are authoritative:
 * the live inventories of Droid, Pi, Oh My Pi and Scient Agent.
 */
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

/** Whether a refresh keeps models it no longer lists, or undefined for the default policy. */
export const scientRetainMissingProviderModels = (
  provider: ServerProvider,
): boolean | undefined => {
  // Successful discovery is authoritative, also when it lists nothing: revoked models must
  // disappear. Retain models only through pending initial or failed installed probes.
  if (
    provider.driver === ProviderDriverKind.make("droid") ||
    provider.driver === ProviderDriverKind.make("pi") ||
    provider.driver === ProviderDriverKind.make("omp") ||
    provider.driver === ProviderDriverKind.make("scient")
  ) {
    const isPendingInitialProbe =
      provider.enabled && !provider.installed && provider.status === "warning";
    const didInstalledProviderProbeFail = provider.installed && provider.status === "error";
    return isPendingInitialProbe || didInstalledProviderProbeFail;
  }

  // T3 keeps OpenCode's models through a cold server's empty warning. After a logout OpenCode
  // reports no connected upstream providers, and its stale models must go.
  if (
    provider.driver === ProviderDriverKind.make("opencode") &&
    provider.status === "warning" &&
    provider.message?.includes("did not report any connected upstream providers") === true
  ) {
    return false;
  }

  return undefined;
};

/**
 * Whether a Claude refresh marked `modelsIncomplete` may come through a different gateway than
 * the check that listed the previous models. Claude Code's gateway cache can be empty on a new
 * gateway's first check, and models another gateway listed must not be offered under this one.
 * Only a ready check with the same sign-in type and endpoint vouches for them.
 */
export const scientClaudeModelsFromOtherGateway = (
  previous: ServerProvider,
  next: ServerProvider,
): boolean =>
  next.driver === ProviderDriverKind.make("claudeAgent") &&
  next.modelsIncomplete === true &&
  !(
    previous.status === "ready" &&
    previous.auth.type === next.auth.type &&
    previous.auth.endpoint === next.auth.endpoint
  );

/** The merged model for a Scient-managed driver, or undefined for the default merge. */
export const mergeScientProviderModel = (
  provider: ServerProvider,
  model: ServerProvider["models"][number],
  previousBySlug: ReadonlyMap<string, ServerProvider["models"][number]>,
): ServerProvider["models"][number] | undefined => {
  // A successful Pi or Scient Agent inventory explicitly describes the
  // current model's options, including that it has none.
  if (
    provider.driver === ProviderDriverKind.make("pi") ||
    provider.driver === ProviderDriverKind.make("scient")
  ) {
    return model;
  }
  if (provider.driver === ProviderDriverKind.make("droid")) {
    const previousModel = previousBySlug.get(model.slug);
    // Droid uses the contract's nullable capability shape as an authority
    // marker: null means the per-model ladder was not observed, while an
    // empty descriptor list means the model was observed and has no effort
    // selector. Only the unknown state may inherit a last-known value.
    if (previousModel && model.capabilities === null && previousModel.capabilities !== null) {
      return { ...model, capabilities: previousModel.capabilities };
    }
    return model;
  }
  return undefined;
};
