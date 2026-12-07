import { assert, describe, it } from "@effect/vitest";
import type { ServerProviderModel } from "@t3tools/contracts";

import * as ModelCatalog from "./ModelCatalog.ts";

const model = (overrides: Partial<ServerProviderModel>): ServerProviderModel => ({
  slug: "model-test",
  name: "Model Test",
  isCustom: false,
  capabilities: null,
  ...overrides,
});

const catalogModel = (
  slug: string,
  status: ModelCatalog.ProviderCatalogModel["status"],
): ModelCatalog.ProviderCatalogModel => ({
  slug,
  name: slug,
  status,
  capabilities: null,
  adapter: undefined,
  profileAdapter: undefined,
});

const prefixFamily: ModelCatalog.CatalogMatching = {
  family: (slug) => slug.replace(/^vendor\./, ""),
};

describe("classifyCatalogModels (Scient)", () => {
  it("preserves native legacy classifications when no catalog knows the model", () => {
    const native = model({ slug: "native-legacy", isLegacy: true });
    const custom = model({ slug: "custom-legacy", isCustom: true, isLegacy: true });
    assert.deepStrictEqual(ModelCatalog.classifyCatalogModels([native, custom], undefined), [
      native,
      custom,
    ]);
    assert.deepStrictEqual(
      ModelCatalog.classifyCatalogModels([native, custom], {
        models: [],
        defaultChatModel: undefined,
      }),
      [native, custom],
    );
  });

  it("honors legacy current-model families without overriding explicit catalog entries", () => {
    const models = [
      model({ slug: "vendor.current", isLegacy: true }),
      model({ slug: "vendor.old", isLegacy: true }),
      model({ slug: "unknown", isLegacy: true }),
      model({ slug: "current", isCustom: true, isLegacy: true }),
    ] as const;
    assert.deepStrictEqual(
      ModelCatalog.classifyCatalogModels(
        models,
        {
          models: [catalogModel("old", "legacy")],
          currentModels: ["current", "old"],
          defaultChatModel: undefined,
        },
        prefixFamily,
      ),
      [model({ slug: "vendor.current" }), models[1], models[2], models[3]],
    );
  });
});
