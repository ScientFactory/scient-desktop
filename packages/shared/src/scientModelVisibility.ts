/**
 * Curated defaults are published as `hiddenByDefault`. A curated driver's record stores only the
 * person's changes, so later defaults still reach them; one without `shownModels` predates that,
 * lists every hidden model and reads as complete until the server migrates it.
 */
import type { ProviderModelPreference } from "@t3tools/contracts/settings";

type ModelPreferenceRecord = typeof ProviderModelPreference.Type;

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
 * From 2026-10-02 to 2026-11-16 the agent hid every model of three accounts except a short
 * allowlist. These are those accounts' models in the agent's catalog of 2026-11-16, plus GPT-6.1
 * Terra (discovered from 2026-11-02, allowed from 2026-11-09), that the allowlist hid. Older
 * models since dropped stay hidden either way; a hide of any later model was the person's.
 */
const ALLOWLIST_ERA_HIDDEN_AGENT_MODELS: ReadonlySet<string> = new Set([
  ...[
    "gpt-5.6-luna",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-6-sol",
    "gpt-6.1-terra",
    "gpt-daybreak-blue-latest",
    "gpt-image-2",
  ].map((id) => `openai-codex/${id}`),
  ...[
    "claude-fable-5",
    "claude-fable-5-1",
    "claude-fable-5-2",
    "claude-haiku-4-5",
    "claude-haiku-4-5-20251001",
    "claude-haiku-5-5",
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
  ].map((id) => `anthropic/${id}`),
  ...[
    "claude-opus-4-5",
    "claude-opus-5-5",
    "claude-sonnet-4-5",
    "claude-sonnet-4-6",
    "claude-sonnet-5-5",
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.5-pro",
    "gemini-3-pro",
    "gemini-3-pro-image",
    "gemini-3.1-flash-image",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-3.6-flash",
    "gemini-3.7-flash",
    "gemini-4-argon",
    "gpt-oss-120b",
    "tab_flash_lite_preview",
    "tab_jump_flash_lite_preview",
  ].map((id) => `google-antigravity/${id}`),
]);

const accountOf = (slug: string) => slug.split("/", 1)[0] ?? "";
/** The model an agent slug names: decoded, without its account or a bracketed variant. */
const agentModelId = (slug: string) => {
  const slash = slug.indexOf("/");
  const encoded = slash < 0 ? slug : slug.slice(slash + 1);
  let id = encoded;
  try {
    id = decodeURIComponent(encoded);
  } catch {
    // A malformed escape is matched as written.
  }
  return id.split("[", 1)[0] ?? "";
};
/** The family of a standalone Antigravity ID; agy 1.3 listed `-low|-medium|-high` variants. */
const antigravityFamily = (slug: string) => slug.replace(/-(low|medium|high)$/, "");

interface VisibilityModel {
  readonly slug: string;
  readonly isCustom?: boolean | undefined;
  readonly aliases?: ReadonlyArray<string> | undefined;
  readonly hiddenByDefault?: boolean | undefined;
}

/** Featured lists for agent accounts and for standalone drivers, by account or driver kind. */
export interface FeaturedModels {
  readonly accounts: FeaturedAgentModels;
  readonly drivers: FeaturedAgentModels;
}

interface VisibilityModelWithReason extends VisibilityModel {
  readonly unavailableReason?: string | undefined;
}

/**
 * The featured IDs a group offers, first available alternative per entry, or `null` when it has
 * no list or its list names none of the group's usable models. A model the provider reports
 * unavailable doesn't count as offered.
 */
function chooseFeatured(
  entries: FeaturedAgentModels[string] | undefined,
  offered: ReadonlySet<string>,
): ReadonlySet<string> | null {
  if (entries === undefined) return null;
  const shown = new Set<string>();
  for (const entry of entries) {
    const alternatives: ReadonlyArray<string> = typeof entry === "string" ? [entry] : entry;
    const chosen = alternatives.find((id) => offered.has(id));
    if (chosen !== undefined) shown.add(chosen);
  }
  return shown.size === 0 ? null : shown;
}

/**
 * Marks every model of a curated driver with its default. Custom models never hide by default,
 * and drivers without curated defaults are returned unchanged. A group (agent account, or the
 * standalone driver) without a usable featured match keeps the bundled lists, and a group never
 * hides every usable model by default, so a renamed catalog can't empty it.
 */
export function markDefaultHiddenModels<T extends VisibilityModelWithReason>(
  driver: string,
  models: ReadonlyArray<T>,
  featured: FeaturedModels,
): ReadonlyArray<T> {
  const legacy = legacyHiddenModels(driver);
  if (legacy === undefined) return models;
  const agent = isAgentModelDriver(driver);
  const groupOf = (model: T) => (agent ? accountOf(model.slug) : driver);
  const idsOf = (model: T): ReadonlyArray<string> =>
    agent
      ? [model.slug, ...(model.aliases ?? [])]
          .filter((slug) => accountOf(slug) === accountOf(model.slug))
          .map(agentModelId)
      : [antigravityFamily(model.slug)];
  const usable = (model: T) => !model.isCustom && !model.unavailableReason;
  const hiddenInGroup = new Map<string, (model: T) => boolean>();
  const hiderFor = (group: string): ((model: T) => boolean) => {
    const cached = hiddenInGroup.get(group);
    if (cached !== undefined) return cached;
    const members = models.filter((model) => !model.isCustom && groupOf(model) === group);
    const lists = agent ? featured.accounts : driver === "antigravity" ? featured.drivers : {};
    const shown = chooseFeatured(
      Object.hasOwn(lists, group) ? lists[group] : undefined,
      new Set(members.filter(usable).flatMap(idsOf)),
    );
    const curated =
      shown === null
        ? (model: T) => legacy.has(model.slug)
        : (model: T) => !idsOf(model).some((id) => shown.has(id));
    const hider = members.some((model) => usable(model) && !curated(model)) ? curated : () => false;
    hiddenInGroup.set(group, hider);
    return hider;
  };
  return models.map((model) => ({
    ...model,
    hiddenByDefault: !model.isCustom && hiderFor(groupOf(model))(model),
  }));
}

type PreferenceInput = {
  readonly hiddenModels: ReadonlyArray<string>;
  readonly shownModels?: ReadonlyArray<string> | undefined;
};

/**
 * The rows saved favorites sit on. Older mobile builds saved a favorite under an alias, such as
 * Antigravity's default; an exact slug wins over an alias (as `resolveModelFavoriteSlug`).
 */
function favoriteRowSlugs(
  models: ReadonlyArray<VisibilityModel>,
  favoriteSlugs: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (favoriteSlugs.length === 0) return favoriteSlugs;
  const rows = new Map<string, string>();
  for (const model of models) {
    for (const alias of model.aliases ?? []) if (!rows.has(alias)) rows.set(alias, model.slug);
  }
  for (const model of models) rows.set(model.slug, model.slug);
  return favoriteSlugs.map((slug) => rows.get(slug) ?? slug);
}

/**
 * Every model the picker hides: the person's own choices over the curated defaults. A favorite
 * is never hidden by default, only by the person.
 */
export function resolveHiddenModels(
  driver: string,
  models: ReadonlyArray<VisibilityModel>,
  preferences: PreferenceInput | undefined,
  favoriteSlugs: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  // A record from before change-only storage already lists every hidden model.
  if (preferences !== undefined && preferences.shownModels === undefined) {
    return preferences.hiddenModels;
  }
  const shown = new Set([
    ...(preferences?.shownModels ?? []),
    ...favoriteRowSlugs(models, favoriteSlugs),
  ]);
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
 * Drops hidden entries that may have been defaults. A complete list can't show which visible
 * default was turned on rather than added or reordered after it froze, so where the defaults
 * changed (agent, Antigravity) the new ones apply; Muse keeps every default it does not hide.
 */
function migrateLegacyModelPreference(
  driver: string,
  record: ModelPreferenceRecord,
): ModelPreferenceRecord {
  const legacy = legacyHiddenModels(driver);
  if (record.shownModels !== undefined || legacy === undefined) return record;
  const mayBeDefault = (slug: string) =>
    legacy.has(slug) || (isAgentModelDriver(driver) && ALLOWLIST_ERA_HIDDEN_AGENT_MODELS.has(slug));
  const savedHidden = new Set(record.hiddenModels);
  return {
    ...record,
    hiddenModels: record.hiddenModels.filter((slug) => !mayBeDefault(slug)),
    shownModels: driver === "muse" ? [...legacy].filter((slug) => !savedHidden.has(slug)) : [],
  };
}

interface ModelPreferenceSettings {
  readonly providerModelPreferences: Readonly<Record<string, ModelPreferenceRecord>> | null;
  readonly providerInstances: Readonly<Record<string, { readonly driver: string }>>;
}

/**
 * A write that changes a model's visibility before the same write adds its provider creates the
 * record for a driver it can't know yet. Once that driver turns out curated, the new record is
 * change-only: the models the write turned on become `shownModels`. Imported records stay
 * complete lists for the migration.
 */
export function adoptCreatedModelPreference<S extends ModelPreferenceSettings>(
  before: Pick<ModelPreferenceSettings, "providerModelPreferences">,
  after: S,
  instanceId: string,
  write: {
    readonly setModelsHidden?:
      | ReadonlyArray<{
          readonly provider: string;
          readonly model: string;
          readonly hidden: boolean;
        }>
      | undefined;
    readonly providerModelPreferences?: Readonly<Record<string, unknown>> | undefined;
    readonly migrateModelPreferences?:
      | { readonly providerModelPreferences?: Readonly<Record<string, unknown>> | undefined }
      | undefined;
  },
): S {
  const record = after.providerModelPreferences?.[instanceId];
  if (
    record === undefined ||
    record.shownModels !== undefined ||
    Object.hasOwn(before.providerModelPreferences ?? {}, instanceId) ||
    Object.hasOwn(write.providerModelPreferences ?? {}, instanceId) ||
    Object.hasOwn(write.migrateModelPreferences?.providerModelPreferences ?? {}, instanceId) ||
    !hasCuratedModelDefaults(preferenceInstanceDriver(after.providerInstances, instanceId))
  ) {
    return after;
  }
  let shownModels: string[] = [];
  for (const change of write.setModelsHidden ?? []) {
    if (change.provider !== instanceId) continue;
    shownModels = shownModels.filter((model) => model !== change.model);
    if (!change.hidden) shownModels.push(change.model);
  }
  return {
    ...after,
    providerModelPreferences: {
      ...after.providerModelPreferences,
      [instanceId]: { ...record, shownModels },
    },
  };
}

/** Migrate every record saved before change-only storage; unchanged settings keep their identity. */
export function migrateLegacyModelPreferences<S extends ModelPreferenceSettings>(settings: S): S {
  const records = settings.providerModelPreferences;
  if (records === null) return settings;
  let changed = false;
  const migrated: Record<string, ModelPreferenceRecord> = {};
  for (const [instanceId, record] of Object.entries(records)) {
    const next = migrateLegacyModelPreference(
      preferenceInstanceDriver(settings.providerInstances, instanceId),
      record,
    );
    migrated[instanceId] = next;
    changed ||= next !== record;
  }
  return changed ? { ...settings, providerModelPreferences: migrated } : settings;
}
