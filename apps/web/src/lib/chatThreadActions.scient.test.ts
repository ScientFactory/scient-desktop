import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { describe, expect, it } from "vite-plus/test";
import { resolveStaleDraftDefaultModelSelection } from "./chatThreadActions";

// regression: 67ab5e432f fix(settings): keep the default model's reasoning effort as chosen (#394)
describe("resolveStaleDraftDefaultModelSelection", () => {
  const codex = ProviderInstanceId.make("codex");
  const lowDefault: ModelSelection = {
    instanceId: codex,
    model: "gpt-5.6",
    options: [{ id: "reasoningEffort", value: "low" }],
  };
  const seededHigh = {
    activeProvider: codex,
    modelSelectionByProvider: {
      [codex]: { ...lowDefault, options: [{ id: "reasoningEffort", value: "high" }] },
    },
  };

  it("moves an unpicked draft to a default whose effort changed", () => {
    expect(resolveStaleDraftDefaultModelSelection(seededHigh, lowDefault)).toBe(lowDefault);
  });

  it("never overrides a human pick", () => {
    expect(
      resolveStaleDraftDefaultModelSelection(
        { ...seededHigh, modelSelectionExplicit: true },
        lowDefault,
      ),
    ).toBeNull();
  });
});
