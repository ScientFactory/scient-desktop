// @effect-diagnostics nodeBuiltinImport:off -- Project promotion preserves the existing Library folder.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  initializeScientProject,
  readScientProjectIdentity,
  SCIENT_IDENTITY_FILE,
} from "@scientfactory/project-init";
import {
  assertScientProjectDirectory,
  linkedLibraryFolder,
  nestedLocation,
  nestedStorage,
  readNestedLibraries,
  scientProjectRootFor,
} from "@scientfactory/scient-sources/project-files";
import {
  moveScientProjectPins,
  withScientProjectPinsLock,
  detachPromotedLibrary,
} from "@scientfactory/scient-sources/project-pins";
import { registerScientLibraryInstance } from "@scientfactory/scient-sources/library-root";
import type { ScientSourceActor } from "@scientfactory/scient-sources";
import type { ScientSourcesLibraryStore } from "./SourcesBackend.ts";
import { listSourceUses } from "./SourceUses.ts";
import { syncProjectBibliography } from "./LibraryProjectSources.ts";

export async function transferPapers(
  store: ScientSourcesLibraryStore,
  change: { destination: string; sourceIds: readonly string[] },
  actor: ScientSourceActor,
) {
  const owner = nestedLocation(store.root)?.owner ?? store.root;
  const root = nestedStorage(owner, change.destination);
  await moveScientProjectPins({
    from: store.root,
    to: root,
    library: store.library,
    actor,
    sourceIds: change.sourceIds,
    async checkCitations() {
      for (const id of new Set(change.sourceIds)) {
        const uses = await listSourceUses({
          root: store.root,
          sourceId: id,
          library: store.library,
        });
        if (!uses.complete || uses.occurrences.length)
          throw new Error("This paper may still be cited. Add it to the destination instead.");
      }
    },
    sync: (root) => syncProjectBibliography({ ...store, root }, actor),
  });
}

/** Keep the old storage as a recovery copy. Never overwrite an existing project. */
export async function promoteLibrary(store: ScientSourcesLibraryStore, id: string) {
  if (nestedLocation(store.root)) throw new Error("Select the parent project.");
  const owner = await NodeFSP.realpath(store.root);
  return withScientProjectPinsLock(owner, async () => {
    const nodes = await readNestedLibraries(owner);
    const node = nodes.find((n) => n.id === id);
    if (
      !node?.folder ||
      nodes.some((n) => n.parent === id || n.folder?.startsWith(node.folder + "/"))
    )
      throw new Error("Choose a linked library without child libraries.");
    const folder = await linkedLibraryFolder(owner, node);
    const storage = nestedStorage(owner, id);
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
      const staging = await NodeFSP.mkdtemp(NodePath.join(directory, ".promoting-"));
      const published: string[] = [];
      let createdIdentity = false;
      let keepStaging = false;
      try {
        for (const entry of await NodeFSP.readdir(src))
          await NodeFSP.cp(NodePath.join(src, entry), NodePath.join(staging, entry), {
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
        for (const entry of await NodeFSP.readdir(staging)) {
          const path = NodePath.join(dest, entry);
          if (
            await NodeFSP.lstat(path).then(
              () => true,
              (e: NodeJS.ErrnoException) => {
                if (e.code === "ENOENT") return false;
                throw e;
              },
            )
          )
            throw new Error("This folder already has Library data.");
          await NodeFSP.rename(NodePath.join(staging, entry), path);
          published.push(entry);
        }
        const result = await initializeScientProject({ root: folder, title: node.name });
        if (result.state !== "initialized")
          throw new Error("Resolve the project setup conflict first.");
        createdIdentity = result.created.includes(SCIENT_IDENTITY_FILE);
        if (!createdIdentity) throw new Error("This folder is already a project.");
        const { projectId } = await readScientProjectIdentity(folder);
        await registerScientLibraryInstance({
          library: store.library,
          projectRoot: folder,
          projectId,
        });
        await detachPromotedLibrary(owner, id);
        return folder;
      } catch (error) {
        // Keep a recovery copy after publication. Never discard pre-existing bibliography files.
        keepStaging = createdIdentity || published.length > 0;
        if (createdIdentity)
          await NodeFSP.rename(
            NodePath.join(folder, SCIENT_IDENTITY_FILE),
            NodePath.join(staging, "project.json.bak"),
          );
        for (const entry of published)
          await NodeFSP.rename(NodePath.join(dest, entry), NodePath.join(staging, entry));
        throw error;
      } finally {
        if (!keepStaging)
          await NodeFSP.rm(staging, { recursive: true, force: true }).catch(() => undefined);
      }
    });
  });
}
