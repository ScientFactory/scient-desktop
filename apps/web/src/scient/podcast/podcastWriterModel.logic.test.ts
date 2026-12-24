import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vitest";
import { resolvePodcastWriter } from "./podcastWriterModel";

const projectId = ProjectId.make("writer-project");
const provider = (driver: string, supportsPodcastTextGeneration?: boolean): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  checkedAt: "2026-01-01T00:00:00Z",
  models: [
    { slug: driver + "/writer", name: "Writer", isCustom: false, capabilities: {} },
    {
      slug: driver + "/chat-only",
      name: "Chat only",
      isCustom: false,
      capabilities: {},
      supportsTextGeneration: false,
    },
  ],
  slashCommands: [],
  skills: [],
  ...(supportsPodcastTextGeneration === undefined ? {} : { supportsPodcastTextGeneration }),
});

const droid = provider("droid");
const legacyAntigravity = provider("antigravity");
const openCode = provider("opencode", true);
const muse = provider("muse", true);
const providers = [droid, legacyAntigravity, openCode, muse];
const settings = {
  ...DEFAULT_UNIFIED_SETTINGS,
  providerInstances: Object.fromEntries(
    providers.map(({ instanceId, driver }) => [instanceId, { driver, enabled: true, config: {} }]),
  ),
  textGenerationModelSelection: { instanceId: droid.instanceId, model: "droid/writer" },
};

it("keeps saved and chat writers that only Scient's curated default hides", () => {
  const curatedMuse: ServerProvider = {
    ...muse,
    models: [
      { slug: "muse/writer", name: "Writer", isCustom: false, capabilities: {} },
      {
        slug: "muse/curated",
        name: "Curated",
        isCustom: false,
        capabilities: {},
        hiddenByDefault: true,
      },
    ],
  };
  const curatedProviders = [droid, legacyAntigravity, openCode, curatedMuse];
  const curated = { instanceId: muse.instanceId, model: "muse/curated" };
  expect(resolvePodcastWriter(settings, curatedProviders, projectId, curated, null).model).toEqual(
    curated,
  );
  expect(
    resolvePodcastWriter(settings, curatedProviders, projectId, undefined, curated).model,
  ).toEqual(curated);
  // The picker lists the writer in use, and keeps its provider when the person hid the rest.
  const hidWriter = {
    ...settings,
    textGenerationModelSelection: curated,
    providerModelPreferences: {
      [muse.instanceId]: { hiddenModels: ["muse/writer"], modelOrder: [], shownModels: [] },
    },
  };
  for (const [saved, chat] of [
    [undefined, curated],
    [undefined, null],
  ] as const) {
    const result = resolvePodcastWriter(hidWriter, curatedProviders, projectId, saved, chat);
    expect(result.model).toEqual(curated);
    expect(result.writerEntries.map(({ instanceId }) => instanceId)).toContain(muse.instanceId);
    expect(result.writerOptions.get(muse.instanceId)?.map(({ slug }) => slug)).toEqual([
      "muse/curated",
    ]);
  }
  // Not offered as a writer without a choice that names it.
  expect(
    resolvePodcastWriter(settings, curatedProviders, projectId, undefined, null)
      .writerOptions.get(muse.instanceId)
      ?.map(({ slug }) => slug),
  ).toEqual(["muse/writer"]);
});

it("skips unsupported saved, chat and default writers and omits their models from the picker", () => {
  const result = resolvePodcastWriter(
    settings,
    providers,
    projectId,
    settings.textGenerationModelSelection,
    { instanceId: legacyAntigravity.instanceId, model: "antigravity/writer" },
  );
  expect(result.model).toMatchObject({ instanceId: openCode.instanceId, model: "opencode/writer" });
  expect(result.writerEntries.map(({ instanceId }) => instanceId)).toEqual([
    openCode.instanceId,
    muse.instanceId,
  ]);
  expect([...result.writerOptions.keys()]).toEqual([openCode.instanceId, muse.instanceId]);
  expect(result.writerOptions.get(openCode.instanceId)?.map(({ slug }) => slug)).toEqual([
    "opencode/writer",
  ]);
});

it("retains the supported writer and its options ahead of a supported chat model", () => {
  const writer = {
    instanceId: muse.instanceId,
    model: "muse/writer",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const result = resolvePodcastWriter(settings, providers, projectId, writer, {
    instanceId: openCode.instanceId,
    model: "opencode/writer",
  });
  expect(result.model).toBe(writer);
  expect(resolvePodcastWriter(settings, [droid], projectId, writer, null).model.model).toBe("");
});
