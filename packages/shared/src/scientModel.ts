/**
 * Scient model defaults: native agent account ordering, saved picker
 * preferences, the product reasoning default, and automatic model selection.
 * Curated visibility lives in `scientModelVisibility.ts`.
 */
import {
  DEFAULT_MODEL_BY_PROVIDER,
  PREFERRED_DEFAULT_CODEX_MODELS,
  type ModelCapabilities,
  type ProviderDriverKind,
  type ServerProviderModel,
} from "@t3tools/contracts";

import { codexModelFamily, type SelectableModelOption } from "./model.ts";
import { isAgentModelDriver, resolveHiddenModels } from "./scientModelVisibility.ts";

// Gemini Helium replaces Gemini 4 Hydrogen; Hydrogen remains the pick while an older agent lacks Helium.
const PREFERRED_SUBSCRIPTION_MODELS: Readonly<Record<string, readonly string[]>> = {
  "openai-codex": ["openai-codex/gpt-6.1-sol"],
  anthropic: ["anthropic/claude-opus-5-5"],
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

/**
 * The models a picker lists, in its order: custom models, and built-ins neither the person nor a
 * curated default hides, ranked by the saved order (agent account order without one), then by
 * catalog order. Mirrors the web picker, so a server-side automatic pick matches Settings.
 */
export function pickerVisibleModels<
  T extends {
    readonly slug: string;
    readonly isCustom?: boolean | undefined;
    readonly aliases?: ReadonlyArray<string> | undefined;
    readonly hiddenByDefault?: boolean | undefined;
  },
>(
  driver: string,
  models: ReadonlyArray<T>,
  preferences:
    | {
        readonly hiddenModels: ReadonlyArray<string>;
        readonly modelOrder: ReadonlyArray<string>;
        readonly shownModels?: ReadonlyArray<string> | undefined;
      }
    | undefined,
  favoriteSlugs?: ReadonlyArray<string>,
): T[] {
  const { hiddenModels, modelOrder } = resolveProviderModelPreferences(
    driver,
    models,
    preferences,
    favoriteSlugs,
  );
  const hidden = new Set(hiddenModels);
  const rank = new Map(modelOrder.map((slug, index) => [slug, index] as const));
  return models
    .map((model, index) => ({ model, index }))
    .filter(({ model }) => model.isCustom || !hidden.has(model.slug))
    .sort(
      (a, b) =>
        (rank.get(a.model.slug) ?? Number.POSITIVE_INFINITY) -
          (rank.get(b.model.slug) ?? Number.POSITIVE_INFINITY) || a.index - b.index,
    )
    .map(({ model }) => model);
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

/** Resolve only implicit selections; explicit and persisted picks never pass through here. */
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
        ? ["claude-opus-5-5", "claude-fable-5-1"]
        : [];
  const preferred =
    preferredAccountModel(driver, builtIns) ??
    preferences.flatMap((slug) =>
      builtIns.filter((model) =>
        driver === "codex"
          ? codexModelFamily(model.slug) === slug
          : model.slug === slug || model.aliases?.includes(slug),
      ),
    )[0];
  const reported = available.find((model) => model.isDefault);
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

/** Publish the same automatic choice to every client without altering catalog order or IDs. */
export function applyAutomaticModelDefaults(
  driver: ProviderDriverKind,
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<ServerProviderModel> {
  const selected = resolveAutomaticModel(
    driver,
    driver === "scient" ? sortAgentModelsByAccount(driver, models) : models,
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
