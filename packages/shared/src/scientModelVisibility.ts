/**
 * Curated defaults are published as `hiddenByDefault`. A curated driver's record stores only the
 * person's changes, so later defaults still reach them; one without `shownModels` predates that,
 * lists every hidden model and reads as complete until the server migrates it.
 */
import type { ModelFavorite, ProviderModelPreference } from "@t3tools/contracts/settings";

type ModelPreferenceRecord = typeof ProviderModelPreference.Type;
type Favorite = typeof ModelFavorite.Type;

const AGENT_DRIVERS: ReadonlySet<string> = new Set(["pi", "omp", "scient"]);

/** Drivers whose catalogs list models as `<account>/<id>` and share the agent's accounts. */
export function isAgentModelDriver(driver: string): boolean {
  return AGENT_DRIVERS.has(driver);
}

/**
 * Models an agent account shows by default. Each entry is a model id, or ordered alternatives
 * of which the first one the account offers is shown, so a successor can replace its
 * predecessor without hiding both while an older agent lacks it.
 */
export type FeaturedAgentModels = Readonly<
  Record<string, ReadonlyArray<string | ReadonlyArray<string>>>
>;

/**
 * The hidden-by-default lists Scient used from 2026-11-16 until featured lists replaced them.
 * They remain the defaults of the direct Antigravity and Muse drivers, the defaults a client
 * applies when an older server publishes no `hiddenByDefault`, and the migration's reference.
 */
const LEGACY_HIDDEN_SUBSCRIPTION_MODELS: Readonly<Record<string, readonly string[]>> = {
  "openai-codex": ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-sol"],
  anthropic: [
    "claude-fable-5",
    "claude-fable-5-1",
    "claude-mythos-5",
    "claude-mythos-5-1",
    "claude-mythos-5-2",
    "claude-opus-4-5",
    "claude-opus-4-5-20251101",
    "claude-opus-4-6",
    "claude-opus-4-7",
    "claude-opus-4-8",
    "claude-opus-5",
    "claude-sonnet-4-5",
    "claude-sonnet-4-5-20250929",
    "claude-sonnet-4-6",
    "claude-sonnet-5",
    "claude-haiku-4-5",
    "claude-haiku-4-5-20251001",
  ],
  "google-antigravity": [
    "gemini-3-flash",
    "gemini-3.8-flash",
    "gemini-3.1-pro",
    "claude-opus-4-5",
    "claude-opus-4-6",
    "claude-sonnet-5-5",
    "gpt-oss-120b-medium",
  ],
  "antigravity-cli": [
    "gemini-4-carbon",
    "gemini-3.8-flash",
    "claude-sonnet-5-5",
    "gpt-oss-120b-medium",
  ],
  "muse-code": [
    "muse-spark-1.1",
    "muse-spark-1.2",
    "muse-spark-1.3",
    "muse-wonder-1.0-contributor",
    "muse-wonder-full-1.0-contributor",
    "muse-spark-1.2-contributor",
    "muse-spark-1.3-contributor",
    "assetgen-nano-1.0",
    "assetgen-pro-1.0",
  ],
};

const LEGACY_HIDDEN_AGENT_MODELS: ReadonlySet<string> = new Set(
  Object.entries(LEGACY_HIDDEN_SUBSCRIPTION_MODELS).flatMap(([account, ids]) =>
    ids.map((id) => `${account}/${id}`),
  ),
);
const LEGACY_HIDDEN_ANTIGRAVITY_MODELS: ReadonlySet<string> = new Set([
  ...(LEGACY_HIDDEN_SUBSCRIPTION_MODELS["google-antigravity"] ?? []),
  ...(LEGACY_HIDDEN_SUBSCRIPTION_MODELS["antigravity-cli"] ?? []),
]);
const LEGACY_HIDDEN_MUSE_MODELS: ReadonlySet<string> = new Set(
  LEGACY_HIDDEN_SUBSCRIPTION_MODELS["muse-code"],
);

function legacyHiddenModels(driver: string): ReadonlySet<string> | undefined {
  if (isAgentModelDriver(driver)) return LEGACY_HIDDEN_AGENT_MODELS;
  if (driver === "antigravity") return LEGACY_HIDDEN_ANTIGRAVITY_MODELS;
  if (driver === "muse") return LEGACY_HIDDEN_MUSE_MODELS;
  return undefined;
}

/** Whether Scient curates this driver's defaults, so its records store only changes. */
export function hasCuratedModelDefaults(driver: string | undefined): boolean {
  return driver !== undefined && legacyHiddenModels(driver) !== undefined;
}

/** The driver a preference record belongs to; built-in instances use their driver kind as id. */
export function preferenceInstanceDriver(
  providerInstances: Readonly<Record<string, { readonly driver: string }>>,
  instanceId: string,
): string {
  return Object.hasOwn(providerInstances, instanceId)
    ? (providerInstances[instanceId]?.driver ?? instanceId)
    : instanceId;
}

/**
 * From 2026-10-02 to 2026-11-16 the agent hid every model of these accounts except a short
 * allowlist. A saved hidden entry from that era is a default unless the model was on the
 * allowlist throughout and never hidden since, which makes it the person's own choice.
 */
const ALLOWLIST_ERA_ACCOUNTS: ReadonlySet<string> = new Set([
  "anthropic",
  "openai-codex",
  "google-antigravity",
]);
const ALWAYS_VISIBLE_AGENT_MODELS: ReadonlySet<string> = new Set([
  "anthropic/claude-sonnet-5-5",
  "anthropic/claude-opus-5-5",
  "anthropic/claude-fable-5-5",
  "openai-codex/gpt-6-astra",
  "openai-codex/gpt-6-luna",
  "openai-codex/gpt-6.1-sol",
]);

const accountOf = (slug: string) => slug.split("/", 1)[0] ?? "";
/** The model id an agent slug names, without its account or a bracketed variant. */
const agentModelId = (slug: string) => {
  const slash = slug.indexOf("/");
  return (slash < 0 ? slug : slug.slice(slash + 1)).split("[", 1)[0] ?? "";
};

interface VisibilityModel {
  readonly slug: string;
  readonly isCustom?: boolean | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly hiddenByDefault?: boolean | undefined;
}

/**
 * Agent accounts with a featured list show only what it names, unless it names none of their
 * models: a renamed catalog never empties an account. Custom models never hide by default, and
 * drivers without curated defaults are returned unchanged.
 */
export function markDefaultHiddenModels<T extends VisibilityModel>(
  driver: string,
  models: ReadonlyArray<T>,
  featured: FeaturedAgentModels,
): ReadonlyArray<T> {
  if (!isAgentModelDriver(driver)) {
    const hidden = legacyHiddenModels(driver);
    if (hidden === undefined) return models;
    return models.map((model) => ({
      ...model,
      hiddenByDefault: !model.isCustom && hidden.has(model.slug),
    }));
  }
  const shownByAccount = new Map<string, ReadonlySet<string> | null>();
  const shownIn = (account: string): ReadonlySet<string> | null => {
    const cached = shownByAccount.get(account);
    if (cached !== undefined) return cached;
    const entries = Object.hasOwn(featured, account) ? featured[account] : undefined;
    let shown: Set<string> | null = null;
    if (entries !== undefined) {
      const offered = new Set<string>();
      for (const model of models) {
        if (model.isCustom || accountOf(model.slug) !== account) continue;
        offered.add(agentModelId(model.slug));
        for (const alias of model.aliases ?? []) {
          if (accountOf(alias) === account) offered.add(agentModelId(alias));
        }
      }
      shown = new Set();
      for (const entry of entries) {
        const alternatives: ReadonlyArray<string> = typeof entry === "string" ? [entry] : entry;
        const chosen = alternatives.find((id) => offered.has(id));
        if (chosen !== undefined) shown.add(chosen);
      }
      if (shown.size === 0) shown = null;
    }
    shownByAccount.set(account, shown);
    return shown;
  };
  return models.map((model) => {
    if (model.isCustom) return { ...model, hiddenByDefault: false };
    const shown = shownIn(accountOf(model.slug));
    const ids = [model.slug, ...(model.aliases ?? [])]
      .filter((slug) => accountOf(slug) === accountOf(model.slug))
      .map(agentModelId);
    return {
      ...model,
      hiddenByDefault: shown !== null && !ids.some((id) => shown.has(id)),
    };
  });
}

type PreferenceInput = {
  readonly hiddenModels: ReadonlyArray<string>;
  readonly shownModels?: ReadonlyArray<string> | undefined;
};

/** Every model the picker hides: the person's own choices over the curated defaults. */
export function resolveHiddenModels(
  driver: string,
  models: ReadonlyArray<VisibilityModel>,
  preferences: PreferenceInput | undefined,
): ReadonlyArray<string> {
  // A record from before change-only storage already lists every hidden model.
  if (preferences !== undefined && preferences.shownModels === undefined) {
    return preferences.hiddenModels;
  }
  const shown = new Set(preferences?.shownModels ?? []);
  const explicit = preferences?.hiddenModels ?? [];
  const seen = new Set(explicit);
  // An older server publishes no `hiddenByDefault`; it implied the bundled lists.
  const legacy = legacyHiddenModels(driver);
  const defaults = models.flatMap((model) =>
    !model.isCustom &&
    !seen.has(model.slug) &&
    !shown.has(model.slug) &&
    (model.hiddenByDefault ?? legacy?.has(model.slug) === true)
      ? [model.slug]
      : [],
  );
  if (defaults.length === 0 && preferences !== undefined) return explicit;
  return [...explicit, ...defaults];
}

/**
 * Drops hidden entries that may have been defaults. Keeps on a default the person turned on: a
 * favorite, an agent model the record orders (present when first saved) but does not hide, and
 * for unchanged drivers every default it does not hide, reproducing what the person saw.
 */
function migrateLegacyModelPreference(
  driver: string,
  record: ModelPreferenceRecord,
  favoriteSlugs: ReadonlySet<string>,
): ModelPreferenceRecord {
  const legacy = legacyHiddenModels(driver);
  if (record.shownModels !== undefined || legacy === undefined) return record;
  const savedHidden = new Set(record.hiddenModels);
  const agent = isAgentModelDriver(driver);
  const mayBeDefault = (slug: string) =>
    legacy.has(slug) ||
    (agent &&
      ALLOWLIST_ERA_ACCOUNTS.has(accountOf(slug)) &&
      !ALWAYS_VISIBLE_AGENT_MODELS.has(slug));
  const listed = new Set(record.modelOrder);
  const shown = new Set<string>();
  for (const slug of legacy) {
    if (savedHidden.has(slug)) continue;
    if (!agent || listed.size === 0 || listed.has(slug)) shown.add(slug);
  }
  for (const slug of favoriteSlugs) if (!savedHidden.has(slug)) shown.add(slug);
  return {
    ...record,
    hiddenModels: record.hiddenModels.filter((slug) => !mayBeDefault(slug)),
    shownModels: [...shown],
  };
}

/** Migrate every record saved before change-only storage; unchanged settings keep their identity. */
export function migrateLegacyModelPreferences<
  S extends {
    readonly providerModelPreferences: Readonly<Record<string, ModelPreferenceRecord>> | null;
    readonly favorites: ReadonlyArray<Favorite> | null;
    readonly providerInstances: Readonly<Record<string, { readonly driver: string }>>;
  },
>(settings: S): S {
  const records = settings.providerModelPreferences;
  if (records === null) return settings;
  let changed = false;
  const migrated: Record<string, ModelPreferenceRecord> = {};
  for (const [instanceId, record] of Object.entries(records)) {
    const favorites = new Set(
      (settings.favorites ?? []).flatMap((favorite) =>
        favorite.provider === instanceId ? [favorite.model] : [],
      ),
    );
    const next = migrateLegacyModelPreference(
      preferenceInstanceDriver(settings.providerInstances, instanceId),
      record,
      favorites,
    );
    migrated[instanceId] = next;
    changed ||= next !== record;
  }
  return changed ? { ...settings, providerModelPreferences: migrated } : settings;
}
