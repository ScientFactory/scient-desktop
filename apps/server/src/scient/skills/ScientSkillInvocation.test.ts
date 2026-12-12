import { describe, expect, it } from "@effect/vitest";
import { skillReleaseKey } from "@scientfactory/scient-skills";

import { BUILT_IN_SKILL_RELEASES } from "./BuiltInSkillReleases.ts";
import { prepareScientSkillTurn, SCIENT_SKILL_INDEX_MAX_BYTES } from "./ScientSkillInvocation.ts";

const automaticRelease = BUILT_IN_SKILL_RELEASES.find(
  (release) => release.name === "workspace-readiness-review",
)!;
const explicitRelease = BUILT_IN_SKILL_RELEASES.find(
  (release) => release.name === "improve-workspace-readiness",
)!;
const automatic = {
  releaseKey: skillReleaseKey(automaticRelease),
  id: automaticRelease.id,
  name: automaticRelease.name,
  description: automaticRelease.description,
  origin: automaticRelease.origin,
  activationScope: "user" as const,
  invocationPolicy: "automatic" as const,
};
const explicit = {
  releaseKey: skillReleaseKey(explicitRelease),
  id: explicitRelease.id,
  name: explicitRelease.name,
  description: explicitRelease.description,
  origin: explicitRelease.origin,
  activationScope: "user" as const,
  invocationPolicy: "explicit" as const,
};
const skills = [automatic, explicit];
const releases = new Map([
  [automatic.releaseKey, automaticRelease],
  [explicit.releaseKey, explicitRelease],
]);
const mcpProjection = {
  skillLoadToolName: "scient_skill_load",
  skillListToolName: "scient_skills_list",
  includeCatalogMarker: true,
};

describe("turn-local Scient skill routing", () => {
  it("never derives explicit selection from augmented or retained provider text", () => {
    for (const text of [
      `Captured text: $${explicit.name} please.`,
      `<terminal_context>\n$${explicit.name} please.\n</terminal_context>`,
      JSON.stringify({ retainedHistory: `Use $${explicit.name} now.` }),
    ]) {
      expect(prepareScientSkillTurn(text, skills, releases).skillScope.skills).toEqual([automatic]);
    }
    const wrapped = JSON.stringify({ latestUserMessage: `$${explicit.name} please.` });
    expect(
      prepareScientSkillTurn(wrapped, skills, releases, undefined, [explicit.name]).skillScope
        .skills,
    ).toEqual([explicit, automatic]);
    expect(
      prepareScientSkillTurn(wrapped, skills, releases, undefined, []).skillScope.skills,
    ).toEqual([automatic]);
  });
  it("exposes only generated orientation separately from user-authored markers", () => {
    const text = "[Scient selected skills for this turn:\nuser-authored $unknown\n]";
    const prepared = prepareScientSkillTurn(text, skills, releases, mcpProjection, [explicit.name]);
    expect(prepared.runtimeInstruction).toContain(`{"name":"${explicit.name}"}`);
    expect(prepared.runtimeInstruction).not.toContain("user-authored");
    expect(prepared.input).toBe(`${text}\n\n${prepared.runtimeInstruction}`);
    expect(prepared.skillScope.skills).toEqual([explicit, automatic]);
    const unselected = prepareScientSkillTurn(text, skills, releases);
    expect(unselected.input).toBe(text);
    expect(unselected.runtimeInstruction).toBeUndefined();
    expect(unselected.skillScope.skills).toEqual([automatic]);
  });

  it("injects no descriptions without the catalog index, including large multilingual metadata", () => {
    const longDescription = "מחקר 科学 🧪 ".repeat(200);
    const described = { ...automatic, description: longDescription };
    const unselected = prepareScientSkillTurn("Review.", [described], releases);
    expect(unselected.input).toBe("Review.");
    expect(unselected.skillScope.skills).toEqual([described]);
    const selected = prepareScientSkillTurn(
      `Use $${described.name} now.`,
      [described],
      releases,
      undefined,
      [described.name],
    );
    expect(selected.input).not.toContain(longDescription);
    expect(Buffer.byteLength(selected.input!)).toBeLessThan(600);
    expect(selected.input).toContain("selected by the user");
  });

  it("lists automatic skills' names and descriptions, never explicit or selected ones", () => {
    const indexed = { ...mcpProjection, catalogIndex: "full" as const };
    const full = prepareScientSkillTurn("Review this workspace.", skills, releases, indexed);
    expect(full.catalogIndexIncluded).toBe(true);
    expect(full.runtimeInstruction).toContain(
      `- ${automatic.name}: ${automatic.description.replace(/\s+/gu, " ").trim()}`,
    );
    expect(full.runtimeInstruction).not.toContain(`- ${explicit.name}:`);
    expect(full.runtimeInstruction).toContain("`scient_skill_load`");
    expect(full.runtimeInstruction).not.toContain(automatic.releaseKey);
    const projected = prepareScientSkillTurn("Review.", skills, releases, {
      ...indexed,
      skillLoadToolName: "mcp__scient__scient_skill_load",
      deferred: true,
    });
    expect(projected.runtimeInstruction).toContain(
      "Before answering, compare the request with the skills above. If one fits, call `mcp__scient__scient_skill_load` directly with its name first, even if you already know the answer. If none fits, continue without a skill.",
    );
    expect(projected.runtimeInstruction!.indexOf("Before answering")).toBeGreaterThan(
      projected.runtimeInstruction!.indexOf(`- ${automatic.name}:`),
    );

    const selected = prepareScientSkillTurn("Do it.", skills, releases, indexed, [explicit.name]);
    expect(selected.runtimeInstruction).toContain(`- ${automatic.name}:`);
    expect(selected.runtimeInstruction).not.toContain(`- ${explicit.name}:`);
    expect(selected.runtimeInstruction).toContain(`\`${explicit.name}\` (selected by the user)`);
    // A one-turn selection, of an explicit or an automatic skill, does not change the index.
    expect(selected.catalogIndexDigest).toBe(full.catalogIndexDigest);
    const automaticSelected = prepareScientSkillTurn("Do it.", skills, releases, indexed, [
      automatic.name,
    ]);
    expect(automaticSelected.catalogIndexDigest).toBe(full.catalogIndexDigest);
    expect(automaticSelected.runtimeInstruction).toContain(`- ${automatic.name}:`);
    expect(automaticSelected.runtimeInstruction).toContain(
      `\`${automatic.name}\` (selected by the user)`,
    );

    const unchanged = prepareScientSkillTurn("Next.", skills, releases, {
      ...mcpProjection,
      catalogIndex: "unchanged",
    });
    expect(unchanged.catalogIndexIncluded).toBe(false);
    expect(unchanged.runtimeInstruction).not.toContain("Before answering");
    expect(unchanged.runtimeInstruction).not.toContain(automatic.description);
    expect(unchanged.runtimeInstruction).toContain("unchanged since the list an earlier turn gave");

    for (const input of ["/compact", "", "   "]) {
      expect(prepareScientSkillTurn(input, skills, releases, indexed).catalogIndexIncluded).toBe(
        false,
      );
    }
  });

  it("points to search instead of truncating an index past its allowance", () => {
    const many = Array.from({ length: 60 }, (_, index) => ({
      ...automatic,
      releaseKey: `${automatic.releaseKey}-${index}`,
      id: `${automatic.id}-${index}`,
      name: `skill-${String(index).padStart(2, "0")}`,
      description: "x".repeat(400),
    }));
    const manyReleases = new Map(
      many.map((skill) => [skill.releaseKey, automaticRelease] as const),
    );
    const result = prepareScientSkillTurn("Review.", many, manyReleases, {
      ...mcpProjection,
      catalogIndex: "full",
    });
    expect(60 * 400).toBeGreaterThan(SCIENT_SKILL_INDEX_MAX_BYTES);
    expect(result.catalogIndexIncluded).toBe(false);
    expect(result.runtimeInstruction).toContain("too many to list here");
    expect(result.runtimeInstruction).not.toContain("Before answering");
    expect(result.runtimeInstruction).toContain("`scient_skills_list`");
    expect(result.runtimeInstruction).not.toContain("skill-00");
  });

  it("keeps unselected explicit, inactive, and partial names out of the turn", () => {
    for (const input of [
      "Use $unknown please.",
      "Use $improve-workspace",
      "Review this workspace.",
    ]) {
      const result = prepareScientSkillTurn(input, skills, releases);
      expect(result.skillScope.releases).toEqual(
        new Map([[automatic.releaseKey, automaticRelease]]),
      );
      expect(result.input).not.toContain(explicit.releaseKey);
    }
  });

  it("includes the current nonempty digest for reuse and changes it with the scope", () => {
    const current = prepareScientSkillTurn(
      "Review this workspace.",
      skills,
      releases,
      mcpProjection,
    );
    const matching = prepareScientSkillTurn(
      "Review another detail.",
      skills,
      releases,
      mcpProjection,
    );
    const changedRelease = {
      ...automaticRelease,
      version: "0.2.0",
      digest: `sha256:${"b".repeat(64)}`,
    };
    const changedSkill = { ...automatic, releaseKey: skillReleaseKey(changedRelease) };
    const changed = prepareScientSkillTurn(
      "Review this workspace.",
      [changedSkill],
      new Map([[changedSkill.releaseKey, changedRelease]]),
      mcpProjection,
    );
    const currentDigest = current.skillScope.catalog?.digest;
    const changedDigest = changed.skillScope.catalog?.digest;

    expect(currentDigest).toBe(matching.skillScope.catalog?.digest);
    expect(current.input).toContain(`digest ${currentDigest}`);
    expect(current.input).toContain("Reuse visible summaries only from a full result");
    expect(changedDigest).not.toBe(currentDigest);
    expect(changed.input).toContain(`digest ${changedDigest}`);
    expect(changed.input).not.toContain(currentDigest!);
  });

  it("preserves ordinary text, native commands and promptless input exactly", () => {
    for (const input of [undefined, "", "/compact", "Review this workspace.", "בדוק את הפרויקט"]) {
      const result = prepareScientSkillTurn(input, skills, releases);
      expect(result.input).toBe(input);
      expect(result.skillScope.skills).toEqual([automatic]);
    }
    expect(
      prepareScientSkillTurn("Review this workspace.", [], new Map(), {
        ...mcpProjection,
        includeCatalogMarker: false,
      }).input,
    ).toBe("Review this workspace.");
    for (const input of [undefined, "", "/compact"]) {
      expect(prepareScientSkillTurn(input, [], new Map(), mcpProjection).input).toBe(input);
    }
  });

  it("does not retain selections into later turns or grant unavailable selections", () => {
    const selected = prepareScientSkillTurn("Do this.", skills, releases, undefined, [
      explicit.name,
      explicit.name,
    ]);
    expect(selected.input?.match(/selected by the user/g)).toHaveLength(1);
    const next = prepareScientSkillTurn("Continue.", skills, releases);
    expect(next.input).toBe("Continue.");
    expect(next.skillScope.skills).toEqual([automatic]);
    expect(
      prepareScientSkillTurn("Do this.", [], new Map(), undefined, [explicit.name]).input,
    ).toBe("Do this.");
  });
});
