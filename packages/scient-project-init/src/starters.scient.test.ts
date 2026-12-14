// @effect-diagnostics nodeBuiltinImport:off -- Project setup tests use temporary folders on disk.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { initializeScientProject, inspectScientProject, SCIENT_TRANSACTION_FILE } from "./index.ts";

const roots: string[] = [];

async function fixture() {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-starter-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await NodeFSP.rm(root, { recursive: true, force: true });
});

describe("prepared projects", () => {
  it.each(["blank", "study", "research"] as const)(
    "initializes a %s project",
    async (startingPoint) => {
      const root = await fixture();
      const result = await initializeScientProject({ root, title: "Spring", startingPoint });
      expect(result.state).toBe("initialized");
      const folders =
        startingPoint === "study"
          ? ["Courses"]
          : startingPoint === "research"
            ? ["Notes", "Writing"]
            : [];
      expect((await NodeFSP.readdir(root)).sort()).toEqual(
        [".scient", "PROJECT.md", "AGENTS.md", ...folders].sort(),
      );
      for (const folder of folders)
        expect(await NodeFSP.readdir(NodePath.join(root, folder))).toEqual([]);
      const overview = await NodeFSP.readFile(NodePath.join(root, "PROJECT.md"), "utf8");
      const agents = await NodeFSP.readFile(NodePath.join(root, "AGENTS.md"), "utf8");
      expect(overview.startsWith("# Spring\n")).toBe(true);
      expect(overview + agents).not.toContain("<!--");
      expect(overview.includes("## Study goals")).toBe(startingPoint === "study");
      expect(overview.includes("## Research question")).toBe(startingPoint === "research");
      expect(agents.includes("Course.md")).toBe(startingPoint === "study");
      expect(agents.includes("research questions")).toBe(startingPoint === "research");
      expect(agents).toContain("Actively develop");
    },
  );

  it("preserves guidance and existing material and honors deleted folders on reopen", async () => {
    const root = await fixture();
    await NodeFSP.mkdir(NodePath.join(root, "Notes"));
    const note = NodePath.join(root, "Notes", "outline.md");
    const guidance = NodePath.join(root, "AGENTS.md");
    for (const file of [note, guidance]) await NodeFSP.writeFile(file, "Keep this.\n");
    await initializeScientProject({ root, startingPoint: "research" });
    await NodeFSP.rmdir(NodePath.join(root, "Writing"));
    await initializeScientProject({ root, startingPoint: "study" });
    for (const file of [note, guidance])
      expect(await NodeFSP.readFile(file, "utf8")).toBe("Keep this.\n");
    expect(await NodeFSP.readdir(root)).not.toContain("Writing");
    expect(await NodeFSP.readdir(root)).not.toContain("Courses");
  });

  it("resumes the recorded starter after a folder collision without following a link", async () => {
    const root = await fixture();
    const other = await fixture();
    const obstacle = NodePath.join(root, "Writing");
    await NodeFSP.symlink(other, obstacle, "junction");
    await expect(
      initializeScientProject({ root, startingPoint: "research" }),
    ).rejects.toMatchObject({ code: "EEXIST" });
    expect((await inspectScientProject(root)).state).toBe("conflicting");
    expect(await NodeFSP.readdir(other)).toEqual([]);
    await NodeFSP.unlink(obstacle);
    expect((await inspectScientProject(root)).state).toBe("recoverable");
    expect((await initializeScientProject({ root })).state).toBe("initialized");
    expect(await NodeFSP.readdir(obstacle)).toEqual([]);
    expect(await NodeFSP.readFile(NodePath.join(root, "PROJECT.md"), "utf8")).toContain(
      "Research question",
    );
    await expect(NodeFSP.stat(NodePath.join(root, SCIENT_TRANSACTION_FILE))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});
