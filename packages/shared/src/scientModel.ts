/**
 * Scient model defaults: native agent account ordering, saved picker
 * preferences, the product reasoning default, and automatic model selection.
 * Curated visibility lives in `scientModelVisibility.ts`.
 */
import {
  DEFAULT_MODEL_BY_PROVIDER,
  PREFERRED_DEFAULT_CODEX_MODELS,
  type ModelCapabilities,
} from "@t3tools/contracts/model";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";

import { codexModelFamily, type SelectableModelOption } from "./model.ts";
import { isAgentModelDriver, resolveHiddenModels } from "./scientModelVisibility.ts";

// Best first; the later ones are for an agent that doesn't offer the first yet.
const PREFERRED_SUBSCRIPTION_MODELS: Readonly<Record<string, readonly string[]>> = {
  "openai-codex": [
    "openai-codex/gpt-6.3-astra",
    "openai-codex/gpt-6.2-sol",
    "openai-codex/gpt-6.1-sol",
  ],
  anthropic: ["anthropic/claude-opus-5-6", "anthropic/claude-opus-5-5"],
  "google-ai-ultra": ["google-ai-ultra/gemini-helium", "google-ai-ultra/gemini-4-hydrogen"],
  "google-antigravity": [
    "google-antigravity/gemini-helium",
    "google-antigravity/gemini-4-hydrogen",
  ],
  "antigravity-cli": ["antigravity-cli/gemini-helium", "antigravity-cli/gemini-4-hydrogen"],
  "muse-code": ["muse-code/muse-wonder-full-1.0"],
};

export function preferredScientSubscriptionModels(accountId: string): readonly string[] {
  return Object.hasOwn(PREFERRED_SUBSCRIPTION_MODELS, accountId)
    ? (PREFERRED_SUBSCRIPTION_MODELS[accountId] ?? [])
    : [];
}

const AGENT_ACCOUNT_GROUP_ORDER = new Map([
  ["anthropic", 0],
  ["openai", 1],
  ["openai-codex", 1],
  ["google", 2],
  ["google-ai-ultra", 2],
  ["google-antigravity", 2],
  ["google-gemini-cli", 2],
  ["google-vertex", 2],
]);

/** Default native agent account groups; preserve catalog order within each group. */
export function sortAgentModelsByAccount<T extends { readonly slug: string }>(
  driver: string,
  models: ReadonlyArray<T>,
): T[] {
  if (driver !== "pi" && driver !== "omp" && driver !== "scient") return [...models];
  const rank = (model: T) => AGENT_ACCOUNT_GROUP_ORDER.get(model.slug.split("/")[0] ?? "") ?? 3;
  return [...models].sort((a, b) => rank(a) - rank(b));
}

/**
 * The person's choices over Scient's curated defaults: `hiddenModels` lists every hidden model,
 * and agent catalogs use the default account order until the person reorders them. Unchanged
 * saved preferences keep their identity.
 */
export function resolveProviderModelPreferences<
  P extends {
    readonly hiddenModels: ReadonlyArray<string>;
    readonly modelOrder: ReadonlyArray<string>;
    readonly shownModels?: ReadonlyArray<string> | undefined;
  },
>(
  driver: string,
  models: ReadonlyArray<{
    readonly slug: string;
    readonly isCustom?: boolean | undefined;
    readonly hiddenByDefault?: boolean | undefined;
  }>,
  preferences: P | undefined,
  favoriteSlugs?: ReadonlyArray<string>,
) {
  const hiddenModels = resolveHiddenModels(driver, models, preferences, favoriteSlugs);
  const sortByAccount = isAgentModelDriver(driver) && !preferences?.modelOrder.length;
  if (preferences !== undefined && !sortByAccount && hiddenModels === preferences.hiddenModels) {
    return preferences;
  }
  return {
    ...preferences,
    hiddenModels,
    modelOrder: sortByAccount
      ? sortAgentModelsByAccount(driver, models).map((model) => model.slug)
      : (preferences?.modelOrder ?? []),
  };
}

/** A product default for the next request, never a claim about an already-running session. */
export function preferredReasoningLevel(
  levels: ReadonlyArray<string>,
  preferred?: string,
  userPreference?: string,
): string | undefined {
  const available = levels.filter(
    (level) => !["off", "none", "default", "inherited"].includes(level),
  );
  return (
    (userPreference && available.includes(userPreference) ? userPreference : undefined) ??
    (preferred && available.includes(preferred) ? preferred : undefined) ??
    ["medium", "high", "low", "xhigh", "max", "minimal"].find((level) =>
      available.includes(level),
    ) ??
    available[0]
  );
}

const PREFERRED_ACCOUNT_MODELS: Readonly<Record<string, ReadonlyArray<string>>> = {
  cursor: ["grok-4.7-high", "cursor-grok-4.7-high", "grok-4.7", "cursor-grok-4.7"],
  "google-antigravity": [
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash-high",
    "gemini-3.8-flash",
  ],
  "muse-code": ["muse-wonder-full-1.0"],
};

function preferredAccountModel<T extends SelectableModelOption>(
  driver: ProviderDriverKind,
  models: ReadonlyArray<T>,
): T | undefined {
  const accounts =
    driver === "scient"
      ? [models[0]?.slug.split("/")[0] ?? ""]
      : driver === "cursor"
        ? ["cursor"]
        : driver === "antigravity"
          ? ["google-antigravity"]
          : driver === "muse"
            ? ["muse-code"]
            : [];
  for (const account of accounts) {
    const preferences =
      driver === "scient" && account !== "cursor"
        ? preferredScientSubscriptionModels(account)
        : (PREFERRED_ACCOUNT_MODELS[account] ?? []);
    for (const id of preferences) {
      const slug = driver === "scient" && account === "cursor" ? `${account}/${id}` : id;
      const match = models.find(
        (model) => model.slug.split("[")[0] === slug || model.aliases?.includes(slug),
      );
      if (match) return match;
    }
  }
  return undefined;
}

function defaultReasoningLevel(
  driver: ProviderDriverKind,
  model: ServerProviderModel,
): string | undefined {
  if (driver === "codex" || driver === "claudeAgent") return "medium";
  if (driver === "antigravity") return "high";
  if (driver === "scient") {
    const account = model.slug.split("/")[0];
    if (account === "openai-codex" || account === "anthropic") return "medium";
    if (account === "cursor" || account === "google-antigravity") return "high";
    return undefined;
  }
  return preferredAccountModel(driver, [model]) === undefined ? undefined : "high";
}

/** The model manifest's defaults, by driver kind or agent account, as bare model IDs. */
export type ManifestDefaultModels = Readonly<Record<string, string | undefined>>;

/**
 * Resolve only implicit selections; explicit and persisted picks never pass through here.
 *
 * The server passes `manifestDefaults` and publishes the result as `isDefault`; a client leaves it
 * out and trusts that mark. The lists in this file serve what neither covers: an older CLI, a
 * default the person hid, or Scient Agent accounts in the person's own order.
 */
export function resolveAutomaticModel(
  driver: ProviderDriverKind,
  models: ReadonlyArray<
    SelectableModelOption & {
      isDefault?: boolean | undefined;
      isCustom?: boolean | undefined;
      isLegacy?: boolean | undefined;
      hiddenByDefault?: boolean | undefined;
      capabilities?: ModelCapabilities | null | undefined;
    }
  >,
  manifestDefaults?: ManifestDefaultModels,
): string | undefined {
  const usable = models.filter((model) => !model.isLegacy && !model.unavailableReason);
  // A new selection should be one the picker shows by default, when any is usable.
  const shown = usable.filter((model) => !model.hiddenByDefault);
  const available = shown.length > 0 ? shown : usable;
  const builtIns = available.filter((model) => !model.isCustom);
  const preferences =
    driver === "codex"
      ? PREFERRED_DEFAULT_CODEX_MODELS
      : driver === "claudeAgent"
        ? ["claude-opus-5-6", "claude-opus-5-5"]
        : [];
  // An older CLI may offer only superseded models; a listed one beats the smallest current tier.
  const listed = models.filter((model) => !model.isCustom && !model.unavailableReason);
  // Scient Agent chooses within its first account when Scient knows that account's models;
  // elsewhere the agent's own default says more than catalog order.
  const account = driver === "scient" ? (builtIns[0]?.slug.split("/")[0] ?? "") : undefined;
  const staysInAccount =
    account !== undefined &&
    (account === "cursor" || preferredScientSubscriptionModels(account).length > 0);
  const isReported = (model: (typeof models)[number]) =>
    model.isDefault === true && (!staysInAccount || model.slug.startsWith(`${account}/`));
  const reported = available.find(isReported);
  const manifestDefault =
    manifestDefaults && Object.hasOwn(manifestDefaults, account ?? driver)
      ? manifestDefaults[account ?? driver]
      : undefined;
  const decided =
    // A cached catalog may still mark a newly chosen default legacy, on the server and in clients.
    manifestDefaults === undefined
      ? (listed.find((model) => !model.hiddenByDefault && isReported(model)) ?? reported)
      : listed.find(
          (model) =>
            !model.hiddenByDefault &&
            (account === undefined
              ? codexModelFamily(model.slug) === manifestDefault
              : model.slug === `${account}/${manifestDefault}`),
        );
  const preferred =
    decided ??
    preferredAccountModel(driver, builtIns) ??
    preferences.flatMap((slug) =>
      listed.filter((model) =>
        driver === "codex"
          ? codexModelFamily(model.slug) === slug
          : model.slug === slug || model.aliases?.includes(slug),
      ),
    )[0];
  const fallback = DEFAULT_MODEL_BY_PROVIDER[driver];
  const selected =
    preferred ??
    reported ??
    builtIns.find((model) => model.slug === fallback || model.aliases?.includes(fallback ?? "")) ??
    builtIns[0] ??
    available[0];
  if (driver === "antigravity" && selected && !selected.isCustom && selected.capabilities) {
    const variant = /^(gemini-[a-z0-9.-]+)-(low|medium|high)$/.exec(selected.slug);
    const name = /^(Gemini .+) \((Low|Medium|High)\)$/.exec(selected.name);
    if (variant && name && name[2]?.toLowerCase() === variant[2]) {
      const high = builtIns.find(
        (model) =>
          model.slug === `${variant[1]}-high` &&
          model.name === `${name[1]} (High)` &&
          Boolean(model.capabilities) &&
          (model.capabilities?.optionDescriptors?.length ?? 0) === 0,
      );
      if (high && (selected.capabilities?.optionDescriptors?.length ?? 0) === 0) return high.slug;
    }
  }
  // Antigravity has no static dispatchable model ID.
  return selected?.slug ?? (models.length === 0 && driver !== "antigravity" ? fallback : undefined);
}

/**
 * The automatic choice in one instance's published catalog, over the models the person shows and
 * in the order the picker lists them. Undefined when the person hid every model.
 */
export function resolveInstanceAutomaticModel(input: {
  readonly driver: ProviderDriverKind;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly preferences:
    | {
        readonly hiddenModels: ReadonlyArray<string>;
        readonly modelOrder: ReadonlyArray<string>;
        readonly shownModels?: ReadonlyArray<string> | undefined;
      }
    | undefined;
  readonly favoriteSlugs?: ReadonlyArray<string>;
  /** Leaves out models the request can't use. */
  readonly accepts?: (model: ServerProviderModel) => boolean;
}): string | undefined {
  const { driver, models, accepts } = input;
  const { hiddenModels, modelOrder } = resolveProviderModelPreferences(
    driver,
    models,
    input.preferences,
    input.favoriteSlugs,
  );
  const hidden = new Set(hiddenModels);
  const rank = new Map(modelOrder.map((slug, index) => [slug, index] as const));
  // The picker lists available built-ins, then custom models, in the saved or account order.
  const options = [
    ...models.filter((model) => !model.isCustom && !model.unavailableReason),
    ...models.filter((model) => model.isCustom),
  ]
    .map((model, index) => ({ model, index }))
    .filter(({ model }) => model.isCustom || !hidden.has(model.slug))
    .sort(
      (a, b) =>
        (rank.get(a.model.slug) ?? Number.POSITIVE_INFINITY) -
          (rank.get(b.model.slug) ?? Number.POSITIVE_INFINITY) || a.index - b.index,
    )
    // Visibility is settled; the picker's options carry no curated flag.
    .map(({ model: { hiddenByDefault: _settled, ...model } }) => model)
    .filter((model) => accepts?.(model) ?? true);
  return options.length > 0 ? resolveAutomaticModel(driver, options) : undefined;
}

/**
 * Whether any listed model can run. A list is not proof: it also holds models kept only to explain
 * why they are unavailable, such as those of an account since signed out.
 */
export const hasUsableModel = (
  models: ReadonlyArray<Pick<ServerProviderModel, "unavailableReason">>,
): boolean => models.some((model) => model.unavailableReason === undefined);

/**
 * A saved default, for new work nobody picked a model for. When its model is known not to run, the
 * same provider's automatic choice stands in; with none usable it stays, so the failure names it.
 */
export function replaceUnavailableDefault<T extends ModelSelection | null>(
  selection: T,
  providers: ReadonlyArray<ServerProvider>,
  settings: Pick<ServerSettings, "providerModelPreferences" | "favorites">,
): T | ModelSelection {
  if (selection === null) return selection;
  const provider = providers.find((entry) => entry.instanceId === selection.instanceId);
  const model =
    provider?.models.find((entry) => entry.slug === selection.model) ??
    provider?.models.find((entry) => entry.aliases?.includes(selection.model));
  if (provider === undefined || !model?.unavailableReason) return selection;
  const usable = resolveInstanceAutomaticModel({
    driver: provider.driver,
    models: provider.models,
    preferences: settings.providerModelPreferences?.[provider.instanceId],
    favoriteSlugs: (settings.favorites ?? []).flatMap((favorite) =>
      favorite.provider === provider.instanceId ? [favorite.model] : [],
    ),
  });
  return usable === undefined ? selection : { instanceId: provider.instanceId, model: usable };
}

/** Whether a provider can take a new chat; the web picker's `isProviderInstancePickerReady`. */
function isProviderPickerReady(provider: ServerProvider): boolean {
  const { auth, enabled, installed, models, modelsRetained, status, subProviders } = provider;
  if (!enabled || provider.availability === "unavailable") return false;
  if (status === "ready") return true;
  if (subProviders !== undefined) {
    const usable = new Set(
      subProviders.flatMap((entry) => (entry.unavailableReason === undefined ? [entry.name] : [])),
    );
    return (
      status === "warning" &&
      models.some((model) => model.subProvider !== undefined && usable.has(model.subProvider))
    );
  }
  return (
    (modelsRetained === true && hasUsableModel(models)) ||
    (status === "warning" && installed && auth.status === "authenticated" && models.length > 0)
  );
}

/** Leaves the default mark to providers that can take a new chat, when any can. */
export function preferReadyDefaults<
  T extends { readonly providerKey: string; readonly isDefault: boolean },
>(options: ReadonlyArray<T>, providers: ReadonlyArray<ServerProvider>): ReadonlyArray<T> {
  const ready = new Set<string>(
    providers.filter(isProviderPickerReady).map((provider) => provider.instanceId),
  );
  return options.some((option) => option.isDefault && ready.has(option.providerKey))
    ? options.map((option) =>
        option.isDefault && !ready.has(option.providerKey)
          ? { ...option, isDefault: false }
          : option,
      )
    : options;
}

/** Publish the same automatic choice to every client without altering catalog order or IDs. */
export function applyAutomaticModelDefaults(
  driver: ProviderDriverKind,
  models: ReadonlyArray<ServerProviderModel>,
  manifestDefaults: ManifestDefaultModels = {},
): ReadonlyArray<ServerProviderModel> {
  const selected = resolveAutomaticModel(
    driver,
    driver === "scient" ? sortAgentModelsByAccount(driver, models) : models,
    manifestDefaults,
  );
  return models.map((model) => {
    // Built-in capability defaults affect new selections, not saved selection options.
    const reasoningDefault = !model.isCustom ? defaultReasoningLevel(driver, model) : undefined;
    const capabilities =
      reasoningDefault !== undefined && model.capabilities
        ? {
            ...model.capabilities,
            optionDescriptors: (model.capabilities.optionDescriptors ?? []).map((descriptor) => {
              if (
                descriptor.type !== "select" ||
                !["reasoningEffort", "effort", "thinkingLevel", "reasoning"].includes(
                  descriptor.id,
                ) ||
                !descriptor.options.some((option) => option.id === reasoningDefault)
              )
                return descriptor;
              return {
                ...descriptor,
                concreteReasoning: true,
                currentValue: reasoningDefault,
                options: descriptor.options.map((option) => ({
                  ...option,
                  isDefault: option.id === reasoningDefault,
                })),
              };
            }),
          }
        : model.capabilities;
    const resolved = capabilities === model.capabilities ? model : { ...model, capabilities };
    if (model.slug === selected) return { ...resolved, isDefault: true };
    if (!model.isDefault) return resolved;
    const { isDefault: _default, ...rest } = resolved;
    return rest;
  });
}
