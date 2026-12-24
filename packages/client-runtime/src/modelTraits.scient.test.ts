import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { createModelCapabilities, createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";
import {
  getPromptControlledTraits,
  getTraitSelectChange,
  isReasoningSelect,
} from "./modelTraits.ts";
import { formatModelSelectionEffort } from "./state/threadExecution.ts";

it("recognizes legacy native-agent reasoning without changing its selection identity", () => {
  const reasoning: ProviderOptionDescriptor = {
    id: "thinkingLevel",
    label: "Reasoning",
    type: "select",
    options: [
      { id: "medium", label: "Medium", isDefault: true },
      { id: "high", label: "High" },
    ],
  };
  expect(isReasoningSelect(reasoning)).toBe(true);
  expect(isReasoningSelect({ ...reasoning, id: "sessionMode", label: "Mode" })).toBe(false);
  expect(isReasoningSelect({ ...reasoning, id: "agent_effort", role: "reasoning" })).toBe(true);
  const selection = createModelSelection(
    ProviderInstanceId.make("scient"),
    "openai-codex/gpt-6-luna",
    [{ id: "thinkingLevel", value: "high" }],
  );
  const models = [
    {
      slug: selection.model,
      name: "GPT-6 Luna",
      isCustom: false,
      capabilities: createModelCapabilities({ optionDescriptors: [reasoning] }),
    },
  ];
  expect(formatModelSelectionEffort(selection, models)).toBe("High");
  expect(formatModelSelectionEffort({ ...selection, options: [] }, models)).toBeNull();
});

const effort: Extract<ProviderOptionDescriptor, { type: "select" }> = {
  id: "effort",
  label: "Effort",
  type: "select",
  options: [
    { id: "low", label: "Low" },
    { id: "high", label: "High" },
    { id: "ultrathink", label: "Ultrathink" },
  ],
  currentValue: "high",
  promptInjectedValues: ["ultrathink"],
};

describe("prompt-controlled traits", () => {
  it("requires admission by the primary descriptor and the prompt-injection gate", () => {
    const regular = { ...effort, promptInjectedValues: [] };
    for (const selected of [
      getPromptControlledTraits([], "Ultrathink: solve it"),
      getPromptControlledTraits([regular, effort], "Ultrathink: solve it"),
      getPromptControlledTraits([effort], "please ultrathink", false),
    ]) {
      expect(selected.ultrathinkPromptControlled).toBe(false);
      expect(selected.ultrathinkInBodyText).toBe(false);
    }
  });

  it("edits the live prompt rather than replacing it with its render snapshot", () => {
    const selected = {
      ...getPromptControlledTraits([effort], "Ultrathink:\nold draft"),
      descriptors: [effort],
    };
    expect(getTraitSelectChange(selected, effort, "Ultrathink:\nnew draft", "low")).toEqual({
      prompt: "new draft",
      modelOptions: [{ id: "effort", value: "low" }],
    });
  });

  it.each(["please ultrathink", "Ultrathink:\nplease ultrathink"])(
    "does not remove body-controlled reasoning from %s",
    (prompt) => {
      const selected = {
        ...getPromptControlledTraits([effort], prompt),
        descriptors: [effort],
      };
      expect(getTraitSelectChange(selected, effort, prompt, "low")).toBeNull();
    },
  );
});
