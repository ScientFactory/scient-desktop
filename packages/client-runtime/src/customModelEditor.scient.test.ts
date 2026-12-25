import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { readInstanceCustomModels } from "./customModelEditor.ts";

it("lists an ACP agent's own model IDs, but not those of agents that take none", () => {
  const instance = (driver: string) => ({
    driver: ProviderDriverKind.make(driver),
    config: { customModels: ["hidden-model"] },
  });
  expect(readInstanceCustomModels(instance("acpRegistry")).map(({ slug }) => slug)).toEqual([
    "hidden-model",
  ]);
  expect(readInstanceCustomModels(instance("omp"))).toEqual([]);
});
