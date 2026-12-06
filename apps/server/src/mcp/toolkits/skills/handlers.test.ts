// @effect-diagnostics nodeBuiltinImport:off -- Tests exercise verified skill resources.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { loadSkillCatalog, skillReleaseKey, type SkillRelease } from "@scientfactory/scient-skills";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as ScientSkillRegistry from "../../../scient/skills/ScientSkillRegistry.ts";
import * as AgentInvocationContext from "../../../scient/operations/AgentInvocationContext.ts";
import {
  listScientSkillsForInvocation,
  loadedSkillFacts,
  loadScientSkillForInvocation,
  readPersonalSkillForInvocation,
  readScientSkillResourceForInvocation,
  savePersonalSkillForInvocation,
} from "./handlers.ts";
import { type PersonalSkillFailure, ScientSkillManagementError } from "@t3tools/contracts";
import type * as PersonalSkills from "../../../scient/skills/PersonalSkills.ts";

const fixtures: string[] = [];

async function makeCatalogFixture() {
  const parent = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-skill-mcp-"));
  fixtures.push(parent);
  const root = NodePath.join(parent, "evidence-review");
  await NodeFSP.mkdir(NodePath.join(root, "references"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(root, "SKILL.md"),
    "---\nname: evidence-review\ndescription: Reviews evidence without widening authority.\n---\n\n# Evidence review\n\nLoad the rubric when needed.\n",
    "utf8",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "scient.skill.json"),
    `${JSON.stringify({
      apiVersion: "scient.skills/v1alpha1",
      id: "scient.evidence-review",
      version: "0.1.0",
      category: "Evidence",
      categoryDescription: "Review evidence carefully.",
      displayOrder: 100,
      supportedScopes: ["user", "project"],
      defaultInvocationPolicy: "automatic",
      origin: { kind: "scient" },
    })}\n`,
    "utf8",
  );
  await NodeFSP.writeFile(
    NodePath.join(root, "references", "rubric.md"),
    "Distinguish findings from inference.\n",
    "utf8",
  );
  return loadSkillCatalog([root]);
}

const makeInvocation = (
  releases: ReadonlyArray<SkillRelease>,
  capabilities: ReadonlySet<AgentInvocationContext.OperationCapability> = new Set(["skills:read"]),
  invocationPolicy: "automatic" | "explicit" = "automatic",
  catalogStatus: "pending" | "complete" | "incomplete" = "complete",
) =>
  AgentInvocationContext.AgentInvocationContext.of({
    environmentId: EnvironmentId.make("environment-skills-test"),
    threadId: ThreadId.make("thread-skills-test"),
    providerSessionId: "session-skills-test",
    providerInstanceId: ProviderInstanceId.make("codex"),
    capabilities,
    skillScope: {
      catalog: {
        status: catalogStatus,
        ...(catalogStatus === "pending" ? {} : { digest: `sha256:${"c".repeat(64)}` }),
      },
      releases: new Map(releases.map((release) => [skillReleaseKey(release), release] as const)),
      skills: releases.map((release) => ({
        releaseKey: skillReleaseKey(release),
        id: release.id,
        name: release.name,
        description: release.description,
        origin: release.origin,
        activationScope: "user" as const,
        invocationPolicy,
      })),
    },
    issuedAt: 1,
  });

const provideContext = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: {
    readonly catalog: Awaited<ReturnType<typeof makeCatalogFixture>>;
    readonly invocation: AgentInvocationContext.AgentInvocationScope;
  },
) =>
  effect.pipe(
    Effect.provideService(AgentInvocationContext.AgentInvocationContext, input.invocation),
    Effect.provide(ScientSkillRegistry.layerFromCatalog(input.catalog)),
  );

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("Scient skills MCP handlers", () => {
  it.effect("lists and loads only the exact releases bound to the bearer scope", () =>
    Effect.gen(function* () {
      const catalog = yield* Effect.promise(makeCatalogFixture);
      const release = catalog.releases[0]!;
      const invocation = makeInvocation([release]);

      const listed = yield* provideContext(listScientSkillsForInvocation(), {
        catalog,
        invocation,
      });
      expect(listed.skills).toHaveLength(1);
      expect(listed.skills[0]).toEqual({
        name: release.name,
        description: release.description,
        origin: release.origin,
        invocationPolicy: "automatic",
      });

      const releaseRoot = NodePath.join(fixtures[0]!, "evidence-review");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(releaseRoot, "references", "rubric.md"),
          "mutated after the turn snapshot\n",
          "utf8",
        ),
      );
      const currentCatalog = yield* Effect.promise(() => loadSkillCatalog([releaseRoot]));

      const loaded = yield* provideContext(loadScientSkillForInvocation({ name: release.name }), {
        catalog: currentCatalog,
        invocation,
      });
      expect(loaded.instructions).toContain("Load the rubric");
      expect(loaded.resources).toEqual([
        { path: "references/rubric.md", bytes: 37, kind: "reference" },
      ]);

      const resource = yield* provideContext(
        readScientSkillResourceForInvocation({
          name: release.name,
          path: "references/rubric.md",
        }),
        { catalog: currentCatalog, invocation },
      );
      expect(resource).toEqual({
        path: "references/rubric.md",
        encoding: "utf8",
        content: "Distinguish findings from inference.\n",
      });
    }),
  );

  it.effect(
    "recovers from keyword misses through browsing without restricting direct loading",
    () =>
      Effect.gen(function* () {
        const catalog = yield* Effect.promise(makeCatalogFixture);
        const release = catalog.releases[0]!;
        const invocation = makeInvocation([release]);
        for (const query of ["prepare a manuscript", "בדוק את הראיות", "evidence nonexistent"]) {
          const missed = yield* provideContext(listScientSkillsForInvocation({ query }), {
            catalog,
            invocation,
          });
          expect(missed).toEqual({
            skills: [
              {
                name: release.name,
                description: release.description,
                origin: release.origin,
                invocationPolicy: "automatic",
              },
            ],
            total: 1,
            nextOffset: null,
            scope: {
              status: "complete",
              digest: `sha256:${"c".repeat(64)}`,
              includesAllSkills: false,
            },
            hint: "No keyword matches; showing available skills to browse instead. Load any applicable skill by name. Pagination uses this browse order.",
          });
        }
        const browsed = yield* provideContext(listScientSkillsForInvocation({}), {
          catalog,
          invocation,
        });
        expect(browsed.skills.map((skill) => skill.name)).toEqual([release.name]);
        expect(browsed.scope).toEqual({
          status: "complete",
          digest: `sha256:${"c".repeat(64)}`,
          includesAllSkills: true,
        });
        const loaded = yield* provideContext(loadScientSkillForInvocation({ name: release.name }), {
          catalog,
          invocation,
        });
        expect(loaded.instructions).toBe(release.instructions);
        const empty = yield* provideContext(listScientSkillsForInvocation({}), {
          catalog,
          invocation: makeInvocation([]),
        });
        expect(empty).toEqual({
          skills: [],
          total: 0,
          nextOffset: null,
          scope: {
            status: "complete",
            digest: `sha256:${"c".repeat(64)}`,
            includesAllSkills: true,
          },
          hint: "No Scient skills are available in this prepared turn scope.",
        });
      }),
  );

  it.effect("does not report pending or incomplete discovery as an empty catalog", () =>
    Effect.gen(function* () {
      const catalog = yield* Effect.promise(makeCatalogFixture);
      const pending = yield* provideContext(listScientSkillsForInvocation(), {
        catalog,
        invocation: makeInvocation([], new Set(["skills:read"]), "automatic", "pending"),
      });
      expect(pending.scope).toEqual({ status: "pending", includesAllSkills: false });
      expect(pending.hint).toContain("not evidence that no skills are available");
      expect(pending.hint).not.toContain("No Scient skills are available");

      const incomplete = yield* provideContext(listScientSkillsForInvocation(), {
        catalog,
        invocation: makeInvocation([], new Set(["skills:read"]), "automatic", "incomplete"),
      });
      expect(incomplete.scope).toEqual({
        status: "incomplete",
        digest: `sha256:${"c".repeat(64)}`,
        includesAllSkills: false,
      });
      expect(incomplete.hint).toContain("discovery was incomplete");
      expect(incomplete.hint).not.toContain("No Scient skills are available");

      const incompleteMiss = yield* provideContext(
        listScientSkillsForInvocation({ query: "nonexistent" }),
        {
          catalog,
          invocation: makeInvocation(
            [catalog.releases[0]!],
            new Set(["skills:read"]),
            "automatic",
            "incomplete",
          ),
        },
      );
      expect(incompleteMiss.skills).toHaveLength(1);
      expect(incompleteMiss.hint).toContain("discovery was incomplete");
      expect(incompleteMiss.hint).toContain("No keyword matches");
    }),
  );

  it.effect("denies catalog entries and paths outside the exact turn scope", () =>
    Effect.gen(function* () {
      const catalog = yield* Effect.promise(makeCatalogFixture);
      const releaseKey = skillReleaseKey(catalog.releases[0]!);
      const emptyScope = makeInvocation([]);

      const unavailable = yield* provideContext(
        loadScientSkillForInvocation({ name: catalog.releases[0]!.name }),
        {
          catalog,
          invocation: emptyScope,
        },
      ).pipe(Effect.flip);
      expect(unavailable.code).toBe("not-found");

      const disabledScope = AgentInvocationContext.AgentInvocationContext.of({
        ...emptyScope,
        skillScope: {
          ...emptyScope.skillScope!,
          disabledSkillNames: new Set([catalog.releases[0]!.name.toLowerCase()]),
        },
      });
      const turnedOff = yield* provideContext(
        loadScientSkillForInvocation({ name: catalog.releases[0]!.name }),
        {
          catalog,
          invocation: disabledScope,
        },
      ).pipe(Effect.flip);
      expect(turnedOff.code).toBe("not-found");
      expect(turnedOff.message).toBe(
        `${catalog.releases[0]!.name} is turned off for this project.`,
      );

      const traversal = yield* provideContext(
        readScientSkillResourceForInvocation({
          name: catalog.releases[0]!.name,
          path: "../SKILL.md",
        }),
        { catalog, invocation: makeInvocation([catalog.releases[0]!]) },
      ).pipe(Effect.flip);
      expect(traversal.code).toBe("resource-unavailable");

      const invocation = makeInvocation([catalog.releases[0]!]);
      const descriptor = invocation.skillScope!.skills[0]!;
      const ambiguous = AgentInvocationContext.AgentInvocationContext.of({
        ...invocation,
        skillScope: {
          releases: invocation.skillScope!.releases,
          skills: [descriptor, { ...descriptor, releaseKey: `${releaseKey}-other` }],
        },
      });
      const nameConflict = yield* provideContext(
        loadScientSkillForInvocation({ name: descriptor.name }),
        { catalog, invocation: ambiguous },
      ).pipe(Effect.flip);
      expect(nameConflict.code).toBe("ambiguous-name");
    }),
  );

  it.effect("exposes an explicit skill only when the exact turn scope includes it", () =>
    Effect.gen(function* () {
      const catalog = yield* Effect.promise(makeCatalogFixture);
      const selectedInvocation = makeInvocation(
        [catalog.releases[0]!],
        new Set(["skills:read"]),
        "explicit",
      );

      const listed = yield* provideContext(listScientSkillsForInvocation(), {
        catalog,
        invocation: selectedInvocation,
      });
      expect(listed.skills.map((skill) => [skill.name, skill.invocationPolicy])).toEqual([
        [catalog.releases[0]!.name, "explicit"],
      ]);
      expect(listed.scope.includesAllSkills).toBe(true);

      const loaded = yield* provideContext(
        loadScientSkillForInvocation({ name: catalog.releases[0]!.name }),
        {
          catalog,
          invocation: selectedInvocation,
        },
      );
      expect(loaded.skill.invocationPolicy).toBe("explicit");

      const hidden = yield* provideContext(
        loadScientSkillForInvocation({ name: catalog.releases[0]!.name }),
        {
          catalog,
          invocation: makeInvocation([]),
        },
      ).pipe(Effect.flip);
      expect(hidden.code).toBe("not-found");
    }),
  );
});

describe("the user's own skills", () => {
  const failing = (reason: PersonalSkillFailure, operation: string) =>
    ({
      save: () =>
        Effect.fail(new ScientSkillManagementError({ operation, message: "No.", reason })),
      read: () =>
        Effect.fail(
          new ScientSkillManagementError({
            operation,
            message: "You have no skill named 'evidence-review'.",
            reason,
          }),
        ),
    }) as unknown as PersonalSkills.PersonalSkillsShape;

  it.effect.each([
    ["write-failed", "storage-failed"],
    ["name-taken", "name-taken"],
    ["unsafe", "invalid-skill"],
  ] as const)("a save that fails with %s reports %s", ([reason, code]) =>
    Effect.gen(function* () {
      const error = yield* savePersonalSkillForInvocation(failing(reason, "save"), {
        name: "evidence-review",
        files: [{ path: "SKILL.md", content: "---\nname: evidence-review\n---\n" }],
      }).pipe(Effect.flip);
      expect(error.code).toBe(code);
    }),
  );

  it.effect.each([
    ["project:project-1", ".scient/skills/evidence-review/ in the project"],
    ["scient", "can't be edited"],
  ] as const)("a read miss on a %s skill says how it can change", ([origin, guidance]) =>
    Effect.gen(function* () {
      const catalog = yield* Effect.promise(makeCatalogFixture);
      const release = { ...catalog.releases[0]!, origin } as SkillRelease;
      const error = yield* readPersonalSkillForInvocation(failing("not-found", "read"), {
        name: release.name,
      }).pipe(
        Effect.provideService(
          AgentInvocationContext.AgentInvocationContext,
          makeInvocation([release]),
        ),
        Effect.flip,
      );
      expect(error.code).toBe("not-found");
      expect(error.message).toContain(guidance);
    }),
  );
});

describe("loadedSkillFacts", () => {
  it("names only skills built into Scient", () => {
    expect(loadedSkillFacts({ name: "latex-paper", origin: "scient" })).toEqual({
      feature: "skills.load",
      variant: "scient",
      skill: "latex-paper",
    });
    expect(loadedSkillFacts({ name: "my-lab", origin: "personal" })).toEqual({
      feature: "skills.load",
      variant: "personal",
    });
    expect(loadedSkillFacts({ name: "x", origin: "addon:acme@1.0.0" })).toEqual({
      feature: "skills.load",
      variant: "addon",
    });
    expect(loadedSkillFacts({ name: "x", origin: "project:p1" })).toEqual({
      feature: "skills.load",
      variant: "project",
    });
  });
});
