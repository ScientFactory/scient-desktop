// oxlint-disable effecttsgo/node-builtin-import -- The tree compares real project folders on this server's disk.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { SCIENT_IDENTITY_FILE } from "@scientfactory/project-init";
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

/** Whether Scient has set the folder up as a project. A read of one that is not finds no list. */
export const isScientProjectFolder = (root: string) =>
  nestedLocation(root)
    ? Promise.resolve(true)
    : NodeFSP.lstat(NodePath.join(root, SCIENT_IDENTITY_FILE)).then(
        () => true,
        (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
      );

/**
 * The registered projects inside this one, from their folders now. `projectId` is the host's for
 * a worktree, which has its registered folder's: a copied folder has the same Scient identity.
 */
export async function childProjects(
  root: string,
  registered: ReadonlyArray<RegisteredProject>,
  projectId?: string,
): Promise<ReadonlyArray<ChildProject>> {
  const owner = await NodeFSP.realpath(nestedLocation(root)?.owner ?? root);
  const projects = (
    await Promise.all(
      registered.map((project) =>
        NodeFSP.realpath(project.workspaceRoot).then(
          (path) => [{ ...project, root: path }],
          () => [],
        ),
      ),
    )
  ).flat();
  const base = projects.some((project) => project.root === owner)
    ? owner
    : (projects.find((project) => project.id === projectId)?.root ?? owner);
  const inside = (
    await Promise.all(
      projects
        .filter(
          (project) =>
            project.archivedAt == null && project.root !== owner && contains(base, project.root),
        )
        .map(async (project) => ((await isScientProjectFolder(project.root)) ? [project] : [])),
    )
  ).flat();
  return inside
    .map((project) => ({
      projectId: project.id,
      title: project.title,
      root: project.root,
      parent:
        inside
          .filter((other) => contains(other.root, project.root))
          .toSorted((left, right) => right.root.length - left.root.length)[0]?.id ?? null,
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
  const read = async (node: LibraryTreeNode) => {
    if (node.id === tree.here && options.direct) return { works: options.direct };
    if (
      node.projectId !== undefined &&
      node.id === childProjectNodeId(node.projectId) &&
      (await projectKeepsOwnStore(node.root, store.exists ? store.library : null))
    )
      return {
        works: [],
        problem: `${node.name} still keeps its papers in its own folder. They are not shown here.`,
      };
    return {
      works: distinctPinnedWorks(
        await listProjectPinnedWorks(
          { ...store, root: node.root, access: "read" },
          actor,
          options.recordsById,
        ),
      ),
    };
  };
  const nodes = tree.nodes.filter((node) => !options.branchOnly || tree.branch.has(node.id));
  // A home folder can hold every other project, so their lists are read together.
  const lists = await Promise.all(
    nodes.map(async (node) => ({
      node,
      ...(await read(node).catch((error: unknown) => {
        if (node.id === tree.here) throw error;
        return { works: [], problem: `Could not read ${node.name}. Its papers are excluded.` };
      })),
    })),
  );
  return {
    lists,
    issues: [
      ...tree.issues,
      ...lists.flatMap(({ node, ...list }) =>
        "problem" in list && list.problem !== undefined && tree.branch.has(node.id)
          ? [{ path: node.name, message: list.problem }]
          : [],
      ),
    ],
  };
}
