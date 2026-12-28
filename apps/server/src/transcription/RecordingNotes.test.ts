import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";
import { resolveRecordingNotesModel } from "./RecordingNotes.ts";

it("prefers the project model, falls back to the chat default, and requests a picker when no usable model exists", () => {
  const project = { id: ProjectId.make("lecture") };
  const instanceId = ProviderInstanceId.make("codex");
  const defaultModelSelection = { instanceId, model: "default" };
  const projectModel = { instanceId, model: "project" };
  const settings = { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection };
  const provider = {
    instanceId,
    driver: "codex",
    enabled: true,
    models: [
      { slug: "default", name: "Default" },
      { slug: "project", name: "Project" },
    ],
  } as unknown as ServerProvider;
  expect(resolveRecordingNotesModel(settings, project, [provider], 0)).toEqual(
    defaultModelSelection,
  );
  expect(
    resolveRecordingNotesModel(
      settings,
      { ...project, defaultModelSelection: projectModel },
      [provider],
      0,
    ),
  ).toEqual(projectModel);
  expect(resolveRecordingNotesModel(settings, project, [], 0)).toBeNull();
});

it("replaces a retired stored model with the provider's actual default and never submits an empty catalog", () => {
  const instanceId = ProviderInstanceId.make("codex");
  const project = { id: ProjectId.make("lecture") };
  const stored = { instanceId, model: "anthropic/claude-opus-5-5" };
  const settings = { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: stored };
  const provider = {
    instanceId,
    driver: "codex",
    enabled: true,
    models: [{ slug: "listed", name: "Listed", isDefault: true }],
  } as unknown as ServerProvider;
  expect(resolveRecordingNotesModel(settings, project, [provider], 0)).toEqual({
    instanceId,
    model: "listed",
  });
  expect(
    resolveRecordingNotesModel(settings, project, [{ ...provider, models: [] }], 0),
  ).toBeNull();
  expect(
    resolveRecordingNotesModel(settings, project, [{ ...provider, enabled: false }], 0),
  ).toBeNull();
  expect(resolveRecordingNotesModel(settings, project, [provider], 0, stored)).toBeNull();
});

it("replaces a retired model with the one a new chat would start on", () => {
  const notes = (
    driver: string,
    slugs: ReadonlyArray<string>,
    published: string,
    preferences: { hiddenModels: ReadonlyArray<string>; modelOrder: ReadonlyArray<string> },
    model = "retired",
  ) => {
    const instanceId = ProviderInstanceId.make(driver);
    const provider = {
      instanceId,
      driver,
      enabled: true,
      models: slugs.map((slug) => ({
        slug,
        name: slug,
        isCustom: false,
        isDefault: slug === published,
      })),
    } as unknown as ServerProvider;
    return resolveRecordingNotesModel(
      {
        ...DEFAULT_SERVER_SETTINGS,
        defaultModelSelection: { instanceId, model },
        providerModelPreferences: { [instanceId]: preferences },
      },
      { id: ProjectId.make("lecture") },
      [provider],
      0,
    )?.model;
  };
  const codex = ["gpt-6.3-astra", "gpt-6.2-sol"];
  const hidden = { hiddenModels: ["gpt-6.3-astra"], modelOrder: [] };
  expect(notes("codex", codex, "gpt-6.3-astra", hidden)).toBe("gpt-6.2-sol");
  // A saved model stays, even one hidden from the picker.
  expect(notes("codex", codex, "gpt-6.3-astra", hidden, "gpt-6.3-astra")).toBe("gpt-6.3-astra");
  const [opus, astra] = ["anthropic/claude-opus-5-6", "openai-codex/gpt-6.3-astra"] as const;
  expect(
    notes("scient", [opus, astra], opus, { hiddenModels: [], modelOrder: [astra, opus] }),
  ).toBe(astra);
});
