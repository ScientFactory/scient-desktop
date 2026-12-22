// oxlint-disable effecttsgo/node-builtin-import -- The tree compares real project folders on this server's disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { readScientProjectIdentity } from "@scientfactory/project-init";
import type { ScientSourceActor, ScientSourceRecord } from "@scientfactory/scient-sources";
import {
  nestedLocation,
  nestedStorage,
  readNestedLibraries,
  type NestedLibrary,
} from "@scientfactory/scient-sources/project-files";

import { distinctPinnedWorks, listProjectPinnedWorks } from "./LibraryProjectSources.ts";
import { projectKeepsOwnStore, type ScientSourcesLibraryStore } from "./SourcesBackend.ts";

/** What the tree needs of a project in the host's registry. */
interface RegisteredProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
}

/** A registered project whose folder is inside another project's. */
export interface ChildProject {
  readonly projectId: string;
  readonly title: string;
  readonly root: string;
  /** The child project that holds this one; null directly under the project asked about. */
  readonly parent: string | null;
}

const contains = (root: string, path: string) => {
  const relative = NodePath.relative(root, path);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
};

const identityOf = (root: string) =>
  readScientProjectIdentity(root).then(
    ({ projectId }) => projectId,
    () => null,
  );

/**
 * The registered projects inside this one, worked out from their folders each time: nothing is
 * saved, so moving or removing a project never leaves a stale link. In a worktree, a project has
 * the children of its registered folder: those are the lists their own threads use. A folder
 * Scient has not set up as a project holds no Library, so it is left out.
 */
export async function childProjects(
  root: string,
  registered: ReadonlyArray<RegisteredProject>,
): Promise<ReadonlyArray<ChildProject>> {
  const owner = await NodeFSP.realpath(nestedLocation(root)?.owner ?? root);
  const projects = (
    await Promise.all(
      registered
        .filter((project) => project.archivedAt == null)
        .map((project) =>
          NodeFSP.realpath(project.workspaceRoot).then(
            (path) => [{ projectId: project.id, title: project.title, root: path }],
            () => [],
          ),
        ),
    )
  ).flat();
  let base = owner;
  if (!projects.some((project) => project.root === owner)) {
    const identity = await identityOf(owner);
    if (identity !== null) {
      for (const project of projects) {
        if ((await identityOf(project.root)) !== identity) continue;
        base = project.root;
        break;
      }
    }
  }
  const inside: (typeof projects)[number][] = [];
  for (const project of projects)
    if (
      project.root !== owner &&
      contains(base, project.root) &&
      (await identityOf(project.root)) !== null
    )
      inside.push(project);
  return inside
    .map((project) => ({
      ...project,
      parent:
        inside
          .filter((other) => contains(other.root, project.root))
          .toSorted((left, right) => right.root.length - left.root.length)[0]?.projectId ?? null,
    }))
    .toSorted((left, right) => left.title.localeCompare(right.title));
}

/** One paper list: the project's own (`.`), a sublibrary, or a child project's and its own. */
export interface LibraryTreeNode extends NestedLibrary {
  readonly root: string;
  /** The child project this list belongs to. */
  readonly projectId?: string;
}

export interface LibraryTree {
  readonly nodes: ReadonlyArray<LibraryTreeNode>;
  /** The node the store reads. */
  readonly here: string;
  /** `here` and every node below it. */
  readonly branch: ReadonlySet<string>;
  readonly issues: ReadonlyArray<{ readonly path: string; readonly message: string }>;
}

/** Two copies of a project hold sublibraries with the same IDs, so a child's carry its own. */
export const childProjectNodeId = (projectId: string, libraryId = ".") =>
  libraryId === "." ? `project:${projectId}` : `project:${projectId}/${libraryId}`;

/** The project's sublibraries, then its child projects with theirs. Reads no papers. */
export async function readLibraryTree(
  root: string,
  children: ReadonlyArray<ChildProject> = [],
): Promise<LibraryTree> {
  const location = nestedLocation(root);
  const owner = location?.owner ?? root;
  const here = location?.id ?? ".";
  const issues: { path: string; message: string }[] = [];
  const own = await readNestedLibraries(owner).catch((error: unknown) => {
    if (location) throw error;
    issues.push({
      path: ".scient/library/libraries.json",
      message: "Cannot read sublibraries. Showing direct project papers only.",
    });
    return [];
  });
  const nodes: LibraryTreeNode[] = [
    { id: ".", parent: ".", name: ".", root: owner },
    ...own.map((node) => ({ ...node, root: nestedStorage(owner, node.id) })),
  ];
  for (const child of children) {
    const { projectId } = child;
    nodes.push({
      id: childProjectNodeId(projectId),
      parent: child.parent === null ? "." : childProjectNodeId(child.parent),
      name: child.title,
      root: child.root,
      projectId,
    });
    const libraries = await readNestedLibraries(child.root).catch(() => {
      if (here === ".")
        issues.push({
          path: child.title,
          message: `Could not read the sublibraries of ${child.title}. Their papers are excluded.`,
        });
      return [];
    });
    for (const node of libraries)
      nodes.push({
        ...node,
        id: childProjectNodeId(projectId, node.id),
        parent: childProjectNodeId(projectId, node.parent),
        root: nestedStorage(child.root, node.id),
        projectId,
      });
  }
  const branch = new Set([here]);
  for (let size = -1; size !== branch.size;) {
    size = branch.size;
    for (const node of nodes) if (branch.has(node.parent)) branch.add(node.id);
  }
  return { nodes, here, branch, issues };
}

type PinnedWorks = ReturnType<typeof distinctPinnedWorks>;

/**
 * Each node's papers, in tree order. A list that cannot be read is empty and, inside the branch,
 * says so in `issues`; the store's own list still fails, since nothing would be left to show.
 */
export async function readLibraryTreeWorks(
  store: ScientSourcesLibraryStore,
  tree: LibraryTree,
  actor: ScientSourceActor,
  options: {
    readonly recordsById?: ReadonlyMap<string, ScientSourceRecord>;
    /** The store's own papers, when the caller has read them. */
    readonly direct?: PinnedWorks;
    /** Reads only `here` and below. */
    readonly branchOnly?: boolean;
  } = {},
): Promise<{
  readonly lists: ReadonlyArray<{ readonly node: LibraryTreeNode; readonly works: PinnedWorks }>;
  readonly issues: LibraryTree["issues"];
}> {
  const issues = [...tree.issues];
  const lists: { node: LibraryTreeNode; works: PinnedWorks }[] = [];
  for (const node of tree.nodes) {
    const inBranch = tree.branch.has(node.id);
    if (options.branchOnly && !inBranch) continue;
    if (node.id === tree.here && options.direct) {
      lists.push({ node, works: options.direct });
      continue;
    }
    const report = (message: string) => {
      if (inBranch) issues.push({ path: node.name, message });
      return [];
    };
    const read = async () => {
      if (
        node.projectId !== undefined &&
        node.id === childProjectNodeId(node.projectId) &&
        (await projectKeepsOwnStore(node.root, store.exists ? store.library : null))
      )
        return report(
          `${node.name} still keeps its papers in its own folder. They are not shown here.`,
        );
      return distinctPinnedWorks(
        await listProjectPinnedWorks(
          { ...store, root: node.root, access: "read" },
          actor,
          options.recordsById,
        ),
      );
    };
    lists.push({
      node,
      works: await read().catch((error: unknown) => {
        if (node.id === tree.here) throw error;
        return report(`Could not read ${node.name}. Its papers are excluded.`);
      }),
    });
  }
  return { lists, issues };
}
