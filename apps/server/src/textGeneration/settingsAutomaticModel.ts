/**
 * The automatic text-generation model Settings shows for a Pi, Oh My Pi or Scient Agent instance,
 * computed from live discovery the way the web resolver computes it from the published catalog:
 * Scient's curated defaults, the registry's published default, the person's visibility and
 * favorites, and the picker's order (`resolveAppModelSelectionState` in apps/web).
 */
import type { ProviderDriverKind, ServerProviderModel } from "@t3tools/contracts";
import {
  applyAutomaticModelDefaults,
  type FeaturedModels,
  markDefaultHiddenModels,
  resolveAutomaticModel,
  resolveProviderModelPreferences,
} from "@t3tools/shared/model";

export function settingsAutomaticModel(input: {
  readonly driver: ProviderDriverKind;
  /** Discovery's current catalog: availability and capabilities as they are now. */
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly featured: FeaturedModels;
  /**
   * The default the registry published for the instance, which can outlast a refresh; `null`
   * when the registry published no catalog for it, so the default is chosen as it would be.
   */
  readonly publishedDefault: string | undefined | null;
  readonly preferences:
    | {
        readonly hiddenModels: ReadonlyArray<string>;
        readonly modelOrder: ReadonlyArray<string>;
        readonly shownModels?: ReadonlyArray<string> | undefined;
      }
    | undefined;
  readonly favoriteSlugs: ReadonlyArray<string>;
}): string | undefined {
  const { driver } = input;
  const marked = applyAutomaticModelDefaults(
    driver,
    markDefaultHiddenModels(driver, input.models, input.featured),
  );
  // A published default discovery no longer offers is a publication still pending: until it
  // lands, the default is chosen from the live catalog as that publication will choose it.
  const publishedStillOffered =
    typeof input.publishedDefault === "string" &&
    input.models.some((model) => model.slug === input.publishedDefault && !model.unavailableReason);
  const published =
    input.publishedDefault === null ||
    (input.publishedDefault !== undefined && !publishedStillOffered)
      ? marked
      : marked.map(({ isDefault: _chosen, ...model }) =>
          model.slug === input.publishedDefault ? { ...model, isDefault: true } : model,
        );
  const { hiddenModels, modelOrder } = resolveProviderModelPreferences(
    driver,
    published,
    input.preferences,
    input.favoriteSlugs,
  );
  const hidden = new Set(hiddenModels);
  const rank = new Map(modelOrder.map((slug, index) => [slug, index] as const));
  // The picker lists available built-ins, then custom models, in the saved or account order.
  const options = [
    ...published.filter((model) => !model.isCustom && !model.unavailableReason),
    ...published.filter((model) => model.isCustom),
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
    .filter((model) => model.supportsTextGeneration !== false);
  return options.length > 0 ? resolveAutomaticModel(driver, options) : undefined;
}
