import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import { filterVisibleThreadListThreads, partitionThreadList } from "./threadList.ts";

function shell(
  id: string,
  project: string,
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    projectId: ProjectId.make(project),
    title: id,
    createdAt: "2026-04-10T00:00:00.000Z",
    updatedAt: "2026-04-10T00:00:00.000Z",
    archivedAt: null,
    pinnedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    ...overrides,
  };
  return thread as EnvironmentThreadShell;
}

const threads = [
  shell("a1", "project-a"),
  shell("a2", "project-a"),
  shell("b1", "project-b"),
  shell("c1", "project-c"),
  shell("c2", "project-c"),
];
const ids = (list: readonly EnvironmentThreadShell[]) => list.map((thread) => thread.id);
const projects = (...keys: string[]) => new Set(keys.map((key) => `env-a:${key}`));
const starred = (...keys: string[]) => new Set(keys.map((key) => `env-a:${key}`));

describe("filterVisibleThreadListThreads with starred threads (Favorites)", () => {
  it("lists only the starred threads when Favorites is the whole scope", () => {
    expect(
      ids(
        filterVisibleThreadListThreads(threads, {
          scopedProjectKeys: new Set(),
          scopedThreadKeys: starred("a2", "c1"),
        }),
      ),
    ).toEqual(["a2", "c1"]);
  });

  it("lists the chosen projects plus starred threads elsewhere, each once", () => {
    expect(
      ids(
        filterVisibleThreadListThreads(threads, {
          scopedProjectKeys: projects("project-a"),
          // a1 is both in the chosen project and starred; it still appears once.
          scopedThreadKeys: starred("a1", "c2"),
        }),
      ),
    ).toEqual(["a1", "a2", "c2"]);
  });

  it("keeps project subsets without Favorites as before", () => {
    expect(
      ids(filterVisibleThreadListThreads(threads, { scopedProjectKeys: projects("project-b") })),
    ).toEqual(["b1"]);
    expect(
      ids(
        filterVisibleThreadListThreads(threads, {
          scopedProjectKeys: projects("project-b"),
          scopedThreadKeys: null,
        }),
      ),
    ).toEqual(["b1"]);
  });

  it("ignores starred threads when no scope is chosen: All projects lists everything", () => {
    expect(
      ids(
        filterVisibleThreadListThreads(threads, {
          scopedProjectKeys: null,
          scopedThreadKeys: starred("a1"),
        }),
      ),
    ).toEqual(["a1", "a2", "b1", "c1", "c2"]);
  });

  it("keeps archived, other-environment and unfiled starred threads out", () => {
    const list = [
      shell("archived", "project-c", { archivedAt: "2026-04-11T00:00:00.000Z" }),
      shell("elsewhere", "project-c", { environmentId: EnvironmentId.make("env-b") }),
      // Unfiled threads reach the list without a project at runtime.
      shell("unfiled", "project-c", { projectId: null as unknown as ProjectId }),
    ];
    expect(
      ids(
        filterVisibleThreadListThreads(list, {
          environmentId: EnvironmentId.make("env-a"),
          scopedProjectKeys: new Set(),
          scopedThreadKeys: starred("archived", "elsewhere", "unfiled"),
        }),
      ),
    ).toEqual([]);
  });

  it("keeps starred threads in their own shelves: pinned, snoozed and settled", () => {
    const partition = partitionThreadList({
      now: "2026-04-10T12:00:00.000Z",
      threads: [
        shell("pinned", "project-c", { pinnedAt: "2026-04-10T01:00:00.000Z" }),
        shell("snoozed", "project-c", {
          snoozedAt: "2026-04-10T01:00:00.000Z",
          snoozedUntil: "2026-04-12T09:00:00.000Z",
        }),
        shell("settled", "project-c", {
          settledOverride: "settled",
          settledAt: "2026-04-10T02:00:00.000Z",
        }),
        shell("active", "project-c"),
        shell("unstarred", "project-c"),
      ],
      scopedProjectKeys: new Set(),
      scopedThreadKeys: starred("pinned", "snoozed", "settled", "active"),
    });
    expect(ids(partition.pinnedThreads)).toEqual(["pinned"]);
    expect(ids(partition.snoozedThreads)).toEqual(["snoozed"]);
    expect(ids(partition.settledThreads)).toEqual(["settled"]);
    expect(ids(partition.activeThreads)).toEqual(["active"]);
  });
});
