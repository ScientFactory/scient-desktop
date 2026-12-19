// @effect-diagnostics nodeBuiltinImport:off -- Project setup tests use temporary folders on disk.
import * as NodeCrypto from "node:crypto";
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
        [".scient", "PROJECT.md", "PROGRESS.md", "AGENTS.md", "Inbox - Spring", ...folders].sort(),
      );
      for (const folder of folders)
        expect(await NodeFSP.readdir(NodePath.join(root, folder))).toEqual(
          folder === "Courses" ? ["AGENTS.md"] : [],
        );
      const overview = await NodeFSP.readFile(NodePath.join(root, "PROJECT.md"), "utf8");
      const progress = await NodeFSP.readFile(NodePath.join(root, "PROGRESS.md"), "utf8");
      const agents = await NodeFSP.readFile(NodePath.join(root, "AGENTS.md"), "utf8");
      expect(overview.startsWith("# Spring\n")).toBe(true);
      expect(overview + progress + agents).not.toContain("<!--");
      expect(overview.includes("## Study goals")).toBe(startingPoint === "study");
      expect(overview.includes("## Research question")).toBe(startingPoint === "research");
      // Where the work stands lives in PROGRESS.md, so the overview stays stable.
      for (const section of ["## Current focus", "## Next steps", "## Where to resume"]) {
        expect(progress).toContain(section);
        expect(overview).not.toContain(section);
      }
      expect(progress.includes("## Upcoming deadlines")).toBe(startingPoint === "study");
      expect(agents.includes("Courses/AGENTS.md")).toBe(startingPoint === "study");
      expect(agents.includes("research questions")).toBe(startingPoint === "research");
      expect(agents).toContain("Actively develop");
      expect(agents).toContain("For questions, reviews or advice alone, leave files unchanged");
      expect(agents).toContain("project-memory skill");
      expect(agents).toContain("Memory and lessons are working knowledge");
      expect(agents).toContain("reason from first principles");
      expect(agents).toContain(".scient-inbox");
      if (startingPoint === "study") {
        const courses = await NodeFSP.readFile(NodePath.join(root, "Courses", "AGENTS.md"), "utf8");
        expect(courses).toContain("Course.md");
        expect(courses).toContain("prepare-workspace skill");
      }
      expect(
        await NodeFSP.readFile(NodePath.join(root, "Inbox - Spring", "AGENTS.md"), "utf8"),
      ).toContain("Leave uncertain items here");
    },
  );

  it("uses a portable, unclaimed name and respects removal", async () => {
    const root = await fixture();
    const prior = NodePath.join(root, "Inbox - Spring");
    await NodeFSP.mkdir(prior);
    await initializeScientProject({ root, title: "Sp/r:ing." });
    expect(await NodeFSP.readdir(prior)).toEqual([]);
    const inbox = NodePath.join(root, "Inbox - Spring (2)");
    expect(await NodeFSP.readdir(inbox)).toContain(".scient-inbox");
    await NodeFSP.rm(inbox, { recursive: true });
    await initializeScientProject({ root, title: "Spring" });
    expect(await NodeFSP.readdir(root)).not.toContain("Inbox - Spring (2)");
  });

  it("keeps the user's progress, course and memory notes and honors their removal", async () => {
    const root = await fixture();
    const progress = NodePath.join(root, "PROGRESS.md");
    const courses = NodePath.join(root, "Courses", "AGENTS.md");
    const memory = NodePath.join(root, "MEMORY.md");
    await NodeFSP.mkdir(NodePath.join(root, "Courses"));
    await NodeFSP.writeFile(progress, "Week 3 of 12\n");
    await NodeFSP.writeFile(courses, "One folder per term\n");
    await NodeFSP.writeFile(memory, "Team decisions\n");

    const result = await initializeScientProject({ root, startingPoint: "study" });
    expect(result.state).toBe("initialized");
    expect(result.preserved).toEqual(expect.arrayContaining(["PROGRESS.md", "Courses/AGENTS.md"]));
    expect(result.created).not.toContain("PROGRESS.md");
    expect(result.created).not.toContain("Courses/AGENTS.md");
    expect(await NodeFSP.readFile(progress, "utf8")).toBe("Week 3 of 12\n");
    expect(await NodeFSP.readFile(courses, "utf8")).toBe("One folder per term\n");
    expect(await NodeFSP.readFile(memory, "utf8")).toBe("Team decisions\n");
    expect(await NodeFSP.readdir(root)).not.toContain("LESSONS.md");

    for (const file of [progress, courses]) await NodeFSP.unlink(file);
    await initializeScientProject({ root, startingPoint: "study" });
    expect(await NodeFSP.readdir(root)).not.toContain("PROGRESS.md");
    expect(await NodeFSP.readdir(NodePath.join(root, "Courses"))).toEqual([]);
  });

  it.each(["file", "looping link"])(
    "leaves the folder untouched when Courses is a %s",
    async (kind) => {
      const root = await fixture();
      const courses = NodePath.join(root, "Courses");
      if (kind === "file") await NodeFSP.writeFile(courses, "Keep this.");
      else await NodeFSP.symlink(courses, courses);
      const result = await initializeScientProject({ root, startingPoint: "study" });
      expect(result).toMatchObject({
        state: "conflicting",
        created: [],
        issues: [{ path: "Courses" }],
      });
      expect(await NodeFSP.readdir(root)).toEqual(["Courses"]);
    },
  );

  // Projects and pending records from before PROGRESS.md and Courses/AGENTS.md never owned them.
  it("keeps older projects and pending setups recognized when new setup paths are taken", async () => {
    const initialized = await fixture();
    await initializeScientProject({ root: initialized });
    await NodeFSP.rm(NodePath.join(initialized, "PROGRESS.md"));
    await NodeFSP.mkdir(NodePath.join(initialized, "PROGRESS.md"));
    expect((await inspectScientProject(initialized)).state).toBe("initialized");

    const pending = await fixture();
    await pendingSetup(pending);
    await NodeFSP.mkdir(NodePath.join(pending, "PROGRESS.md"));
    await NodeFSP.mkdir(NodePath.join(pending, "Courses", "AGENTS.md"), { recursive: true });
    const result = await initializeScientProject({ root: pending, startingPoint: "study" });
    expect(result.state).toBe("initialized");
    expect(result.created).not.toContain("PROGRESS.md");
    expect((await NodeFSP.lstat(NodePath.join(pending, "PROGRESS.md"))).isDirectory()).toBe(true);
  });

  it("resumes a starter's own guide and refuses another starter's", async () => {
    const guide = [{ path: "Courses/AGENTS.md", content: "Recorded rules" }];
    const study = await fixture();
    await pendingSetup(study, "study", undefined, guide);
    expect((await initializeScientProject({ root: study })).state).toBe("initialized");
    expect(await NodeFSP.readFile(NodePath.join(study, "Courses", "AGENTS.md"), "utf8")).toBe(
      "Recorded rules",
    );

    const research = await fixture();
    await pendingSetup(research, "research", undefined, guide);
    expect((await initializeScientProject({ root: research })).state).toBe("conflicting");
    expect(await NodeFSP.readdir(research)).toEqual([".scient"]);
  });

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

  it.each(["file", "link"])("leaves the folder untouched when Writing is a %s", async (kind) => {
    const root = await fixture();
    const other = await fixture();
    const obstacle = NodePath.join(root, "Writing");
    if (kind === "file") await NodeFSP.writeFile(obstacle, "Keep this.");
    else await NodeFSP.symlink(other, obstacle, "junction");

    const result = await initializeScientProject({ root, startingPoint: "research" });
    expect(result).toMatchObject({
      state: "conflicting",
      created: [],
      issues: [{ path: "Writing" }],
    });
    expect(await NodeFSP.readdir(root)).toEqual(["Writing"]);
    if (kind === "file") expect(await NodeFSP.readFile(obstacle, "utf8")).toBe("Keep this.");
    else expect((await NodeFSP.lstat(obstacle)).isSymbolicLink()).toBe(true);
    expect(await NodeFSP.readdir(other)).toEqual([]);
    expect((await initializeScientProject({ root, startingPoint: "blank" })).state).toBe(
      "initialized",
    );
    expect((await initializeScientProject({ root, startingPoint: "research" })).state).toBe(
      "initialized",
    );
  });

  it("preserves an existing overview while adding missing starter files and folders", async () => {
    const root = await fixture();
    const overview = NodePath.join(root, "PROJECT.md");
    await NodeFSP.writeFile(overview, "# My semester");
    await initializeScientProject({ root, startingPoint: "study" });
    expect(await NodeFSP.readFile(overview, "utf8")).toBe("# My semester");
    expect(await NodeFSP.readdir(NodePath.join(root, "Courses"))).toEqual(["AGENTS.md"]);
    expect(await NodeFSP.readFile(NodePath.join(root, "AGENTS.md"), "utf8")).toContain(
      "Courses/AGENTS.md",
    );
    expect(await NodeFSP.readdir(root)).toContain("PROGRESS.md");
  });

  it("resumes only the recorded starter after a link appears during setup", async () => {
    const root = await fixture();
    const other = await fixture();
    const obstacle = NodePath.join(root, "Writing");
    await pendingSetup(root, "research");
    await NodeFSP.symlink(other, obstacle, "junction");
    expect((await initializeScientProject({ root })).state).toBe("conflicting");
    expect(await NodeFSP.readdir(other)).toEqual([]);
    await NodeFSP.unlink(obstacle);
    expect((await inspectScientProject(root)).state).toBe("recoverable");
    expect((await initializeScientProject({ root, startingPoint: "study" })).state).toBe(
      "initialized",
    );
    expect(await NodeFSP.readdir(obstacle)).toEqual([]);
    expect(await NodeFSP.readdir(NodePath.join(root, "Notes"))).toEqual([]);
    expect(await NodeFSP.readdir(root)).not.toContain("Courses");
    await expect(NodeFSP.stat(NodePath.join(root, SCIENT_TRANSACTION_FILE))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("resumes the recorded Inbox without following a substituted folder link", async () => {
    const root = await fixture();
    const outside = await fixture();
    const folder = NodePath.join(root, "Inbox - Spring");
    await pendingSetup(root, "study", "Inbox - Spring");
    await NodeFSP.symlink(outside, folder, "junction");
    expect((await initializeScientProject({ root })).state).toBe("conflicting");
    expect(await NodeFSP.readdir(outside)).toEqual([]);
    await NodeFSP.unlink(folder);
    expect((await initializeScientProject({ root, title: "Other" })).state).toBe("initialized");
    expect(await NodeFSP.readFile(NodePath.join(folder, "AGENTS.md"), "utf8")).toBe(
      "Original rules",
    );
    expect(await NodeFSP.readdir(root)).not.toContain("Inbox - Other");
  });

  it("rejects an Inbox path outside the pending project's root", async () => {
    const root = await fixture();
    await pendingSetup(root, "study", "Inbox - Spring/../../outside");
    expect((await initializeScientProject({ root })).state).toBe("conflicting");
    expect(await NodeFSP.readdir(root)).toEqual([".scient"]);
  });

  it("does not add a starter to a pending setup that predates starter choices", async () => {
    const root = await fixture();
    await pendingSetup(root);
    await NodeFSP.writeFile(NodePath.join(root, "Writing"), "Original file");
    expect((await initializeScientProject({ root, startingPoint: "research" })).state).toBe(
      "initialized",
    );
    expect(await NodeFSP.readdir(root)).not.toContain("Notes");
  });

  it("refuses an unknown starter in a pending record without writing anything", async () => {
    const root = await fixture();
    await pendingSetup(root, "constructor");
    expect((await initializeScientProject({ root })).state).toBe("conflicting");
    expect(await NodeFSP.readdir(root)).toEqual([".scient"]);
    expect(await NodeFSP.readdir(NodePath.join(root, ".scient"))).toEqual(["project-init.json"]);
  });
});

async function pendingSetup(
  root: string,
  startingPoint?: string,
  inboxFolder?: string,
  extraFiles: ReadonlyArray<{ path: string; content: string }> = [],
) {
  const createdAt = "2026-08-07T08:00:00.000Z";
  const record = {
    schemaVersion: 1,
    operationId: "6da0c02a-d740-4601-9f91-f285df4663f6",
    createdAt,
    title: "Spring",
    startingPoint,
    identity: {
      projectId: "8ea269ae-77fe-4325-bbb5-7a674e84412b",
      formatVersion: 1,
      createdAt,
      inboxFolder,
    },
    files: [
      ...(inboxFolder ? [{ path: `${inboxFolder}/AGENTS.md`, content: "Original rules" }] : []),
      ...extraFiles,
    ].map((file) => ({
      ...file,
      sha256: NodeCrypto.createHash("sha256").update(file.content).digest("hex"),
    })),
  };
  await NodeFSP.mkdir(NodePath.join(root, ".scient"));
  await NodeFSP.writeFile(
    NodePath.join(root, SCIENT_TRANSACTION_FILE),
    JSON.stringify(record, null, 2) + "\n",
  );
}
