import { render } from "../../../test/render";
import "../../index.css";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { CustomModelSaveInput } from "@t3tools/contracts/customModels";

import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";

import { ModelConnectionEditor } from "./ModelConnectionEditor";

const droid = ProviderInstanceId.make("droid");

it("adds a local endpoint model: its required limits are visible and submit", async () => {
  const onSave = vi.fn(async (_input: CustomModelSaveInput) => {});
  await using _screen = await render(
    <ModelConnectionEditor
      settings={{ revision: 4, connections: [] }}
      target={{}}
      agents={[{ id: droid, name: "Droid", driver: ProviderDriverKind.make("droid") }]}
      defaultInstanceIds={[droid]}
      onSave={onSave}
      onClose={() => {}}
    />,
    // The editor saves through onSave without routing.
    { router: false },
  );

  await userEvent.selectOptions(
    page.getByRole("combobox", { name: "Model provider" }),
    "Local / custom endpoint",
  );
  await userEvent.fill(page.getByRole("textbox", { name: "Base URL" }), "http://127.0.0.1:8080/v1");
  await userEvent.fill(page.getByRole("textbox", { name: "Model ID" }), "local-model");

  // A new custom endpoint needs manual limits; they must be reachable, not in a closed panel.
  const contextWindow = page.getByRole("spinbutton", { name: "Context window" });
  const maxOutput = page.getByRole("spinbutton", { name: "Max output tokens" });
  await expect.element(contextWindow).toBeVisible();
  await expect.element(maxOutput).toBeVisible();
  await userEvent.fill(contextWindow, "32768");
  await userEvent.fill(maxOutput, "4096");

  await userEvent.click(page.getByRole("button", { name: "Save model" }));
  await expect.poll(() => onSave.mock.calls.length).toBe(1);
  const input = onSave.mock.calls[0]![0];
  expect(input.revision).toBe(4);
  expect(input.connection).toMatchObject({
    baseUrl: "http://127.0.0.1:8080/v1",
    protocol: "openai-completions",
  });
  expect(input.connection.models[0]).toMatchObject({
    modelId: "local-model",
    configurationMode: "manual",
    contextWindow: 32768,
    maxOutputTokens: 4096,
    instanceIds: [droid],
  });
});
