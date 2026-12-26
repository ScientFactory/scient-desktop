import { describe, expect, it } from "vite-plus/test";
import type { ServerProviderModel } from "@t3tools/contracts/server";

import { providerModelsForDisplay } from "./providerModels.ts";

describe("providerModelsForDisplay (Scient)", () => {
  it("shows a renamed built-in once while retaining a custom model's availability detail", () => {
    const builtIn: ServerProviderModel = {
      slug: "built-in",
      name: "Renamed built-in",
      isCustom: false,
      capabilities: null,
    };
    const display = providerModelsForDisplay(
      [
        builtIn,
        {
          slug: "custom",
          name: "custom",
          isCustom: true,
          capabilities: null,
          unavailableReason: "Synthetic model unavailable",
        },
      ],
      [
        { slug: "built-in", name: "Renamed built-in", capabilities: null },
        { slug: "custom", name: "My custom model", capabilities: null },
      ],
    );
    expect(display).toEqual([
      builtIn,
      {
        slug: "custom",
        name: "My custom model",
        isCustom: true,
        capabilities: null,
        unavailableReason: "Synthetic model unavailable",
      },
    ]);
  });
});
