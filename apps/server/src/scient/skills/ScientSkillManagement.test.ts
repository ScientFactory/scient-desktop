// @effect-diagnostics nodeBuiltinImport:off -- Tests exercise the app-private policy boundary.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { initializeScientProject } from "@scientfactory/project-init";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../../config.ts";
import * as ScientSkillManagement from "./ScientSkillManagement.ts";
import * as ScientSkillPolicy from "./ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "./ScientSkillRegistry.ts";

const fixtures: string[] = [];

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

describe("Scient skill management", () => {
  it.effect("applies shipping defaults and persists an explicit disabled preference", () =>
    Effect.gen(function* () {
      const baseDir = yield* Effect.promise(async () => {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-skills-manage-"));
        fixtures.push(root);
        return root;
      });
      const configLayer = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const policyLayer = ScientSkillPolicy.layer.pipe(Layer.provide(configLayer));
      const managementLayer = ScientSkillManagement.layer.pipe(
        Layer.provide(Layer.merge(ScientSkillRegistry.layer, policyLayer)),
      );

      yield* Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const initial = yield* management.list();
        expect(initial.skills.map((skill) => skill.name)).toEqual([
          "workspace-readiness-review",
          "improve-workspace-readiness",
          "scient-skill-authoring",
          "connector-authoring",
          "website-account-automation",
          "pdf-authoring",
          "latex-authoring",
          "overleaf-sync",
          "references",
          "systematic-review",
          "literature-watch",
          "compare-sources",
          "statistics-review",
          "check-reported-numbers",
          "reviewer-response",
          "ml-evaluation-audit",
          "reporting-guideline-check",
          "diagnose-analysis",
          "grill-me",
          "to-questionnaire",
          "teach",
          "transcripts",
        ]);
        expect(initial.skills.map((skill) => skill.category)).toEqual([
          "Workspace readiness",
          "Workspace readiness",
          "Skill creation",
          "Connector creation",
          "Connector creation",
          "Document creation",
          "Document creation",
          "Document creation",
          "Research",
          "Research",
          "Research",
          "Research",
          "Analysis",
          "Analysis",
          "Analysis",
          "Analysis",
          "Analysis",
          "Analysis",
          "Planning and learning",
          "Planning and learning",
          "Planning and learning",
          "Document creation",
        ]);
        expect(new Set(initial.skills.map((skill) => skill.categoryDescription))).toEqual(
          new Set([
            "Review and improve a workspace so people and agents can understand it and work safely.",
            "Create and improve reusable guidance for Scient agents.",
            "Make and fix connectors that give agents tools for a service.",
            "Create polished documents and reliable final outputs.",
            "Check, find and cite the literature.",
            "Check research methods, results and manuscript reporting.",
            "Think a plan through, get expert input and learn new methods.",
          ]),
        );
        expect(initial.skills.every((skill) => skill.scope === "user")).toBe(true);
        expect(initial.skills.every((skill) => skill.defaultActive)).toBe(true);
        expect(initial.skills.every((skill) => skill.active)).toBe(true);
        expect(initial.supportedProviders).toContain("antigravity");
        expect(initial.supportedProviders).toContain("cursor");

        const pdf = initial.skills.find((skill) => skill.name === "pdf-authoring")!;
        const document = yield* management.readDocument(pdf.releaseKey);
        expect(document).toMatchObject({ releaseKey: pdf.releaseKey, name: "pdf-authoring" });
        expect(document.description).toContain("PDF");
        expect(document.instructions).toContain("# PDF authoring");

        const selected = initial.skills.find((skill) => skill.name === "scient-skill-authoring")!;
        const updated = yield* management.setUserActivation({
          releaseKey: selected.releaseKey,
          active: false,
          invocationPolicy: "explicit",
        });
        expect(
          updated.skills.find((skill) => skill.releaseKey === selected.releaseKey),
        ).toMatchObject({ defaultActive: true, active: false, invocationPolicy: "explicit" });
      }).pipe(Effect.provide(managementLayer));
    }),
  );

  it.effect("rejects a release that is not part of this build", () =>
    Effect.gen(function* () {
      const management = yield* ScientSkillManagement.ScientSkillManagement;
      const error = yield* Effect.flip(
        management.setUserActivation({
          releaseKey: "scient.missing@0.1.0#sha256:missing",
          active: true,
          invocationPolicy: "explicit",
        }),
      );
      expect(error.message).toContain("not available");
    }).pipe(Effect.provide(ScientSkillManagement.layer)),
  );

  it.effect("does not expose instructions for an unknown managed release", () =>
    Effect.gen(function* () {
      const management = yield* ScientSkillManagement.ScientSkillManagement;
      const error = yield* Effect.flip(
        management.readDocument("scient.missing@0.1.0#sha256:missing"),
      );
      expect(error.message).toContain("not available");
    }).pipe(Effect.provide(ScientSkillManagement.layer)),
  );

  it.effect("lists and controls project-owned skills without importing them", () =>
    Effect.gen(function* () {
      const baseDir = yield* Effect.promise(async () => {
        const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-skills-state-"));
        fixtures.push(root);
        return root;
      });
      const projectRoot = yield* Effect.promise(async () => {
        const root = await NodeFSP.mkdtemp(
          NodePath.join(NodeOS.tmpdir(), "scient-skills-project-"),
        );
        fixtures.push(root);
        await initializeScientProject({ root });
        const skillRoot = NodePath.join(root, ".scient", "skills", "project-method");
        await NodeFSP.mkdir(skillRoot, { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(skillRoot, "SKILL.md"),
          "---\nname: project-method\ndescription: Applies the project method.\n---\n\nFollow project evidence.\n",
          "utf8",
        );
        return root;
      });
      const configLayer = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
        Layer.provide(NodeServices.layer),
      );
      const managementLayer = ScientSkillManagement.layer.pipe(
        Layer.provide(
          Layer.merge(
            ScientSkillRegistry.layer,
            ScientSkillPolicy.layer.pipe(Layer.provide(configLayer)),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const initial = yield* management.list(projectRoot);
        expect(initial.skills.find((skill) => skill.name === "project-method")).toMatchObject({
          scope: "project",
          path: ".scient/skills/project-method/SKILL.md",
          active: true,
          invocationPolicy: "automatic",
        });

        const projectSkill = initial.skills.find((skill) => skill.name === "project-method")!;
        expect(
          (yield* management.readDocument(projectSkill.releaseKey, projectRoot)).instructions,
        ).toBe("Follow project evidence.");
        expect(
          (yield* management.readDocument(projectSkill.releaseKey).pipe(Effect.flip)).operation,
        ).toBe("readDocument");
        expect(
          (yield* management.readDocument(projectSkill.releaseKey, baseDir).pipe(Effect.flip))
            .operation,
        ).toBe("readDocument");

        const updated = yield* management.setProjectPreference({
          projectRoot,
          name: "project-method",
          active: false,
          invocationPolicy: "explicit",
        });
        expect(updated.skills.find((skill) => skill.name === "project-method")).toMatchObject({
          active: false,
          invocationPolicy: "explicit",
        });
        expect(updated.skills.filter((skill) => skill.scope === "user")).toHaveLength(21);
        yield* Effect.promise(() =>
          NodeFSP.appendFile(
            NodePath.join(projectRoot, ".scient", "skills", "project-method", "SKILL.md"),
            "\nChanged since listing.\n",
          ),
        );
        expect(
          (yield* management.readDocument(projectSkill.releaseKey, projectRoot).pipe(Effect.flip))
            .operation,
        ).toBe("readDocument");
      }).pipe(Effect.provide(managementLayer));
    }),
  );
});
