// oxlint-disable effecttsgo/node-builtin-import -- Tests exercise the app-private policy boundary.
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
        const userSkills = updated.skills.filter((skill) => skill.scope === "user");
        expect(userSkills).toHaveLength(24);
        for (const name of ["prepare-workspace", "project-memory"]) {
          expect(userSkills.find((skill) => skill.name === name)).toMatchObject({
            active: true,
            invocationPolicy: "automatic",
          });
        }
        expect(userSkills.find((skill) => skill.name === "scient-guide")).toMatchObject({
          active: true,
          invocationPolicy: "automatic",
        });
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
