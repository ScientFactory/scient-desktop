import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ScientSkillInventory,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { enabledNativeProviderSkillNamesForCwd } from "@t3tools/shared/agentTools";

import { mergeEffectiveProviderSkills } from "@t3tools/client-runtime/providerSkills";

const inventory: ScientSkillInventory = {
  supportedProviders: [ProviderDriverKind.make("codex")],
  diagnostics: [],
  skills: [
    {
      releaseKey: `scient.review@0.1.0#sha256:${"a".repeat(64)}`,
      id: "scient.review",
      version: "0.1.0",
      name: "review",
      description: "Review the workspace.",
      category: "Workspace readiness",
      categoryDescription: "Review and improve workspace readiness.",
      origin: "scient",
      scope: "user",
      supportedScopes: ["user", "project"],
      defaultInvocationPolicy: "automatic",
      defaultActive: true,
      active: true,
      invocationPolicy: "automatic",
    },
  ],
};

describe("effective provider skill inventory", () => {
  it("appends active Scient skills without changing provider-native entries", () => {
    const native = [{ name: "native", path: "/native", scope: "user", enabled: true }];
    const result = mergeEffectiveProviderSkills({
      provider: ProviderDriverKind.make("codex"),
      providerSkills: native,
      inventory,
    });
    expect(result[0]).toBe(native[0]);
    expect(result[1]).toMatchObject({ name: "review", path: expect.stringMatching(/^scient:/u) });
  });

  it("lets enabled provider-native skills win collisions while disabled native entries do not hide Scient skills", () => {
    const enabledNative = [{ name: "review", path: "/native", scope: "user", enabled: true }];
    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("codex"),
        providerSkills: enabledNative,
        inventory,
      }),
    ).toEqual(enabledNative);

    // Disabled native rows stay out of occupiedNames so Scient's skill remains selectable, matching server list/load.
    const disabledNative = [{ name: "review", path: "/native", scope: "user", enabled: false }];
    const withDisabledNative = mergeEffectiveProviderSkills({
      provider: ProviderDriverKind.make("codex"),
      providerSkills: disabledNative,
      inventory,
    });
    expect(withDisabledNative).toContain(disabledNative[0]);
    expect(
      withDisabledNative.some(
        (skill) => skill.name === "review" && skill.path.startsWith("scient://skills/"),
      ),
    ).toBe(true);

    for (const provider of ["antigravity", "cursor"] as const) {
      expect(
        mergeEffectiveProviderSkills({
          provider: ProviderDriverKind.make(provider),
          providerSkills: [],
          inventory: {
            ...inventory,
            supportedProviders: [ProviderDriverKind.make(provider)],
          },
        }),
      ).toEqual([expect.objectContaining({ name: "review" })]);
    }
  });

  it("uses proven workspace snapshots and ignores pending or non-global fallback skills identically to server", () => {
    const provider: ServerProvider = {
      driver: ProviderDriverKind.make("codex"),
      instanceId: ProviderInstanceId.make("codex"),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-06T00:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [
        { name: "global-enabled", path: "/global/1", scope: "user", enabled: true },
        { name: "global-disabled", path: "/global/2", scope: "user", enabled: false },
        { name: "project-leaked", path: "/other/1", scope: "project", enabled: true },
      ],
      workspaceSnapshots: [
        {
          cwd: "/repo/pending",
          checkedAt: "2026-12-06T00:00:00.000Z",
          models: [],
          slashCommands: [],
          slashCommandsPending: true,
          skills: [
            { name: "review", path: "/repo/pending/review", scope: "project", enabled: true },
          ],
        },
        {
          cwd: "/repo/ready",
          checkedAt: "2026-12-06T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [
            { name: "review", path: "/repo/ready/review", scope: "project", enabled: true },
            {
              name: "disabled-local",
              path: "/repo/ready/disabled",
              scope: "project",
              enabled: false,
            },
          ],
        },
      ],
    };

    // Pending or missing snapshot: only global enabled skills occupy names (unproven pending skills do not suppress).
    expect(enabledNativeProviderSkillNamesForCwd(provider, "/repo/pending")).toEqual([
      "global-enabled",
    ]);
    expect(enabledNativeProviderSkillNamesForCwd(provider, "/repo/missing")).toEqual([
      "global-enabled",
    ]);
    const pendingMerged = mergeEffectiveProviderSkills({
      provider: ProviderDriverKind.make("codex"),
      providerSkills: provider.workspaceSnapshots![0]!.skills,
      inventory,
      includeContextualProviderSkills: true,
      occupiedNativeNames: enabledNativeProviderSkillNamesForCwd(provider, "/repo/pending"),
    });
    expect(
      pendingMerged.some(
        (skill) => skill.name === "review" && skill.path.startsWith("scient://skills/"),
      ),
    ).toBe(true);

    // Complete workspace snapshot: enabled workspace skill suppresses Scient skill; disabled does not.
    expect(enabledNativeProviderSkillNamesForCwd(provider, "/repo/ready")).toEqual(["review"]);
    const readyMerged = mergeEffectiveProviderSkills({
      provider: ProviderDriverKind.make("codex"),
      providerSkills: provider.workspaceSnapshots![1]!.skills,
      inventory,
      includeContextualProviderSkills: true,
      occupiedNativeNames: enabledNativeProviderSkillNamesForCwd(provider, "/repo/ready"),
    });
    expect(
      readyMerged.some(
        (skill) => skill.name === "review" && skill.path.startsWith("scient://skills/"),
      ),
    ).toBe(false);
  });

  it("excludes Scient skills from providers without reviewed MCP transport", () => {
    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("future-provider"),
        providerSkills: [],
        inventory,
      }),
    ).toEqual([]);
  });

  it("keeps project-native skills out of global composer menus", () => {
    const projectSkill = {
      name: "test-t3-app",
      path: "/workspace/.agents/skills/test-t3-app/SKILL.md",
      scope: "project",
      enabled: true,
    };
    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("codex"),
        providerSkills: [projectSkill],
        inventory,
      }).some((skill) => skill.name === projectSkill.name),
    ).toBe(false);
  });

  it("keeps provider-native project skills for an explicitly resolved workspace", () => {
    const projectSkill = {
      name: "test-t3-app",
      path: "/workspace/.agents/skills/test-t3-app/SKILL.md",
      scope: "project",
      enabled: true,
    };
    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("codex"),
        providerSkills: [projectSkill],
        inventory,
        includeContextualProviderSkills: true,
      }),
    ).toContain(projectSkill);
  });

  it("hides disabled Scient and native skills case-insensitively and restores them on re-enable", () => {
    const native = [{ name: "NativeSkill", path: "/native", scope: "user", enabled: true }];
    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("codex"),
        providerSkills: native,
        inventory,
        disabledSkills: ["REVIEW", "nativeskill"],
      }),
    ).toEqual([]);

    expect(
      mergeEffectiveProviderSkills({
        provider: ProviderDriverKind.make("codex"),
        providerSkills: native,
        inventory,
        disabledSkills: [],
      }).map((skill) => skill.name),
    ).toEqual(["NativeSkill", "review"]);
  });
});
