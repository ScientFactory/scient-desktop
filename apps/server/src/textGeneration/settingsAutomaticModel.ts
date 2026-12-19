/**
 * The automatic text-generation model Settings shows for a Pi, Oh My Pi or Scient Agent instance,
 * from the catalog the registry publishes for it: the web resolver's choice
 * (`resolveAppModelSelectionState` in apps/web) over the person's visibility, favorites and the
 * picker's order.
 */
import type { ProviderDriverKind, ServerProviderModel } from "@t3tools/contracts";
import { resolveAutomaticModel, resolveProviderModelPreferences } from "@t3tools/shared/model";

export function settingsAutomaticModel(input: {
  readonly driver: ProviderDriverKind;
  /** The published catalog: curated defaults marked and the automatic default chosen. */
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly preferences:
    | {
        readonly hiddenModels: ReadonlyArray<string>;
        readonly modelOrder: ReadonlyArray<string>;
        readonly shownModels?: ReadonlyArray<string> | undefined;
      }
    | undefined;
  readonly favoriteSlugs: ReadonlyArray<string>;
}): string | undefined {
  const { driver, models } = input;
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
    .filter((model) => model.supportsTextGeneration !== false);
  return options.length > 0 ? resolveAutomaticModel(driver, options) : undefined;
}
