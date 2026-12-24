/**
 * The provider snapshot clients receive: Scient's curated picker defaults marked, the automatic
 * default model chosen, and the manifest's compatibility advisories applied. The registry
 * publishes this, and automatic text generation resolves against it so it dispatches the model
 * Settings shows.
 */
import type { ServerProvider } from "@t3tools/contracts/server";
import { applyAutomaticModelDefaults, markDefaultHiddenModels } from "@t3tools/shared/model";

import * as ModelManifest from "./ModelManifest.ts";
import { applyProviderCompatibility } from "./providerCompatibility.ts";

export function publishProviderSnapshot(
  provider: ServerProvider,
  manifest: ModelManifest.ModelManifestData,
): ServerProvider {
  return applyProviderCompatibility(
    {
      ...provider,
      models: applyAutomaticModelDefaults(
        provider.driver,
        markDefaultHiddenModels(
          provider.driver,
          provider.models,
          ModelManifest.featuredModels(manifest),
        ),
        ModelManifest.manifestDefaults(manifest),
      ),
    },
    manifest.compatibility,
    ModelManifest.BUNDLED_MODEL_MANIFEST.compatibility,
  );
}
