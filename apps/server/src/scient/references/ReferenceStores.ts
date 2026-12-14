import { listScientProjectPinnedWorks } from "@scientfactory/scient-sources/project-pins";

import { nestedStorage, readNestedLibraries } from "@scientfactory/scient-sources/project-files";
import {
  projectCitationScope,
  createProjectCitationContext,
} from "../sources/documentCitationContext.ts";
import { scanCitationKeyRenameDocuments } from "../sources/LibraryCitation.ts";
import type { ScientSourcesLibraryStore } from "../sources/SourcesBackend.ts";

/**
 * Where a check reads sources on the library backend: the Library's records (none when this
 * computer has no Library yet), and the works this project cites, under its own keys, including
 * those it only keeps as a snapshot. Null keeps the project's own v1 store.
 */
export function referenceCheckSources(library: ScientSourcesLibraryStore | null) {
  if (!library) return {};
  const store = library.exists ? library.library : null;
  return {
    store,
    citable: async (path: string, kind: "markdown" | "latex", text: string) => {
      const root = library.root;
      const nodes = await readNestedLibraries(root).catch(() => []);
      const records = async (projectRoot: string) =>
        (await listScientProjectPinnedWorks({ projectRoot, library: store })).map(
          (work) => work.record,
        );
      if (!nodes.length) return records(root);
      const scan = kind === "latex" ? await scanCitationKeyRenameDocuments(root, "read") : null;
      const scope = scan?.scope ?? (await projectCitationScope(root, nodes));
      const context = createProjectCitationContext({
        root,
        latexPaths: scan?.latexPaths ?? [],
        works: [],
      });
      const doc = await context.document(path, kind, text);
      const ids = scope.owners(path, doc.bibliographyPaths);
      return (await Promise.all([...ids].map((id) => records(nestedStorage(root, id))))).flat();
    },
  };
}
