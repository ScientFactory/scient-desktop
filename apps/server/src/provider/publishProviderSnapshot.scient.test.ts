import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { BUNDLED_MODEL_MANIFEST, type ModelManifestData } from "./ModelManifest.ts";
import { publishProviderSnapshot } from "./publishProviderSnapshot.ts";

const model = (slug: string, extra: Partial<ServerProviderModel> = {}): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
  ...extra,
});

const publishedDefault = (
  driver: string,
  models: ReadonlyArray<ServerProviderModel>,
  manifest: ModelManifestData = BUNDLED_MODEL_MANIFEST,
) => {
  const provider: ServerProvider = {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-22T00:00:00.000Z",
    models,
    slashCommands: [],
    skills: [],
  };
  return publishProviderSnapshot(provider, manifest)
    .models.filter((entry) => entry.isDefault)
    .map((entry) => entry.slug);
};

const catalogModels = (driver: string) =>
  BUNDLED_MODEL_MANIFEST.providers![driver]!.models.map((entry) =>
    model(entry.slug, entry.status === "legacy" ? { isLegacy: true } : {}),
  );

describe("published automatic defaults", () => {
  it("starts new chats on each subscription's best model", () => {
    expect(publishedDefault("codex", catalogModels("codex"))).toEqual(["gpt-6.3-astra"]);
    expect(publishedDefault("claudeAgent", catalogModels("claudeAgent"))).toEqual([
      "claude-opus-5-6",
    ]);
    const agent = (account: string, driver: string) =>
      catalogModels(driver).map((entry) => model(`${account}/${entry.slug}`));
    expect(publishedDefault("scient", agent("openai-codex", "codex"))).toEqual([
      "openai-codex/gpt-6.3-astra",
    ]);
    expect(publishedDefault("scient", agent("anthropic", "claudeAgent"))).toEqual([
      "anthropic/claude-opus-5-6",
    ]);
    const gemini = ["gemini-4-neon", "gemini-4-hydrogen", "gemini-helium"];
    expect(
      publishedDefault(
        "antigravity",
        gemini.map((slug) => model(slug)),
      ),
    ).toEqual(["gemini-helium"]);
    expect(
      publishedDefault(
        "scient",
        gemini.map((slug) => model(`google-ai-ultra/${slug}`)),
      ),
    ).toEqual(["google-ai-ultra/gemini-helium"]);
  });

  it("replaces a default saved under an earlier manifest without a new probe", () => {
    const { codex, ...providers } = BUNDLED_MODEL_MANIFEST.providers!;
    const later: ModelManifestData = {
      ...BUNDLED_MODEL_MANIFEST,
      providers: { ...providers, codex: { ...codex!, defaults: { chat: "gpt-6.2-sol" } } },
    };
    const cached = [
      model("gpt-6.3-astra"),
      model("gpt-6.2-sol"),
      model("gpt-6-luna", { isDefault: true }),
    ];
    expect(publishedDefault("codex", cached)).toEqual(["gpt-6.3-astra"]);
    expect(publishedDefault("codex", cached, later)).toEqual(["gpt-6.2-sol"]);
  });

  it("names only current models as manifest defaults", () => {
    for (const driver of ["codex", "claudeAgent"]) {
      const catalog = BUNDLED_MODEL_MANIFEST.providers![driver]!;
      const entry = catalog.models.find((candidate) => candidate.slug === catalog.defaults?.chat);
      expect(entry?.status, driver).toBe("current");
    }
  });

  // Installed apps read this manifest live but have their choice compiled in: Codex goes by
  // GPT-6.1 Sol, GPT-6 Astra, then GPT-6 Luna, skipping legacy models, and Scient Agent by Opus
  // 5.5 among the models shown by default. Making these legacy or hidden moved people to Luna on
  // 2026-12-17, and would move them to Fable. Remove once 0.6.43 and older are rare.
  it("keeps the defaults compiled into releases up to 0.6.43 selectable", () => {
    const sol = BUNDLED_MODEL_MANIFEST.providers!.codex!.models.find(
      (entry) => entry.slug === "gpt-6.1-sol",
    );
    expect(sol?.status).toBe("current");
    expect(BUNDLED_MODEL_MANIFEST.agentFeaturedModels?.["openai-codex"]).toContain("gpt-6.1-sol");
    expect(BUNDLED_MODEL_MANIFEST.agentFeaturedModels?.anthropic).toContain("claude-opus-5-5");
  });
});
