// @effect-diagnostics nodeBuiltinImport:off -- Project promotion preserves the existing Library folder.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { initializeScientProject, readScientProjectIdentity } from "@scientfactory/project-init";
import {
  assertScientProjectDirectory,
  linkedLibraryFolder,
  nestedLocation,
  nestedStorage,
  readNestedLibraries,
  scientProjectRootFor,
} from "@scientfactory/scient-sources/project-files";
import {
  pinScientLibrarySource,
  unpinScientProjectPinIfUnchanged,
  withScientProjectPinsLock,
  detachPromotedLibrary,
} from "@scientfactory/scient-sources/project-pins";
import { registerScientLibraryInstance } from "@scientfactory/scient-sources/library-root";
import type { ScientSourceActor } from "@scientfactory/scient-sources";
import type { ScientSourcesLibraryStore } from "./SourcesBackend.ts";
import { listSourceUses } from "./SourceUses.ts";
import { listProjectPinnedWorks, syncProjectBibliography } from "./LibraryProjectSources.ts";

export async function transferPapers(
  store: ScientSourcesLibraryStore,
  change: { destination: string; sourceIds: readonly string[] },
  actor: ScientSourceActor,
) {
  const owner = nestedLocation(store.root)?.owner ?? store.root;
  const root = nestedStorage(owner, change.destination);
  if (root === store.root) throw new Error("Choose another library.");
  await scientProjectRootFor(root);
  const to = { ...store, root };
  const fromWorks = await listProjectPinnedWorks(store, actor);
  const planned = [];
  for (const id of new Set(change.sourceIds)) {
    const matches = fromWorks.filter((w) => w.record.sourceId === id);
    const work = matches[0];
    if (!work || matches.length !== 1 || work.from !== "library")
      throw new Error(
        "Move one direct membership per paper. Shared keys and snapshots must be resolved first.",
      );
    const uses = await listSourceUses({ root: store.root, sourceId: id, library: store.library });
    if (!uses.complete || uses.occurrences.length > 0)
      throw new Error("This paper may still be cited. Add it to the destination instead.");
    planned.push(work);
  }
  // The original is kept whenever copying, syncing or the compare-and-remove fails.
  try {
    for (const work of planned) {
      const target = await pinScientLibrarySource({
        projectRoot: root,
        library: store.library,
        sourceId: work.record.sourceId,
        actor,
        note: work.projectNote,
      });
      if (target.outcome === "not-found" || (target.pin.note ?? null) !== work.projectNote)
        throw new Error("Resolve different destination notes first.");
    }
    await syncProjectBibliography(to, actor);
    for (const work of planned) {
      const outcome = await unpinScientProjectPinIfUnchanged({
        projectRoot: store.root,
        sourceId: work.projectSourceId,
        citationKey: work.citationKey,
        note: work.projectNote,
        actor,
      });
      if (outcome !== "unpinned")
        throw new Error("A source changed while moving. Recheck the memberships.");
    }
  } finally {
    await syncProjectBibliography(store, actor);
  }
}

/** Keep the old storage as a recovery copy. Never overwrite an existing project. */
export async function promoteLibrary(store: ScientSourcesLibraryStore, id: string) {
  if (nestedLocation(store.root)) throw new Error("Select the parent project.");
  return withScientProjectPinsLock(store.root, async () => {
    const nodes = await readNestedLibraries(store.root);
    const node = nodes.find((n) => n.id === id);
    if (
      !node?.folder ||
      nodes.some((n) => n.parent === id || n.folder?.startsWith(node.folder + "/"))
    )
      throw new Error("Choose a linked library without child libraries.");
    const folder = await linkedLibraryFolder(store.root, node);
    const storage = nestedStorage(store.root, id);
    await scientProjectRootFor(storage);
    return withScientProjectPinsLock(storage, async () => {
      const directory = NodePath.join(folder, ".scient");
      await assertScientProjectDirectory(folder, directory, { create: true });
      const dest = NodePath.join(directory, "library");
      await assertScientProjectDirectory(folder, dest, { create: true });
      // A linked folder can already contain the last managed bibliography.
      for (const entry of await NodeFSP.readdir(dest)) {
        if (entry !== "bibliography") throw new Error("This folder already has Library data.");
        await assertScientProjectDirectory(folder, NodePath.join(dest, entry));
      }
      const src = NodePath.join(storage, ".scient/library");
      await assertScientProjectDirectory(storage, src);
      for (const entry of await NodeFSP.readdir(src))
        await NodeFSP.cp(NodePath.join(src, entry), NodePath.join(dest, entry), {
          recursive: true,
          force: false,
          errorOnExist: true,
          filter: async (path) => {
            if (NodePath.basename(path) === "pins.lock") return false;
            const stat = await NodeFSP.lstat(path);
            if (!stat.isDirectory() && !stat.isFile())
              throw new Error("Cannot promote linked files.");
            return true;
          },
        });
      const result = await initializeScientProject({ root: folder, title: node.name });
      if (result.state !== "initialized")
        throw new Error("Resolve the project setup conflict first.");
      const { projectId } = await readScientProjectIdentity(folder);
      await registerScientLibraryInstance({
        library: store.library,
        projectRoot: folder,
        projectId,
      });
      await detachPromotedLibrary(store.root, id);
      return folder;
    });
  });
}
