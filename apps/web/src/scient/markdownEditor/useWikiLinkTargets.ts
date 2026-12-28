import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectListEntriesResult } from "@t3tools/contracts/project";

import { useLocalStorage } from "~/hooks/useLocalStorage";

import { isScientMarkdownDocumentPath } from "./markdownDocumentPaths";
import {
  EMPTY_WIKI_LINK_RECENT_PATHS,
  promoteRecentWikiLinkPath,
  sanitizeRecentWikiLinkPaths,
  WikiLinkRecentPaths,
  wikiLinkRecentsStorageKey,
} from "./wikiLinkPicker";
import { markdownWikiTargetForPath, resolveWikiLinkPath } from "./workspacePaths";

/** The project's Markdown files as targets for one document's wiki links. */
export function useWikiLinkTargets(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The document holding the links. */
  readonly documentPath: string;
  /** The project's file listing, or null while it loads. */
  readonly listing: ProjectListEntriesResult | null;
}) {
  const { environmentId, cwd, documentPath, listing } = input;
  const allMarkdownPaths = (listing?.entries ?? [])
    .filter((entry) => entry.kind === "file" && isScientMarkdownDocumentPath(entry.path))
    .map((entry) => entry.path);
  const markdownPaths = allMarkdownPaths.filter((path) => path !== documentPath);
  const markdownPathSet = new Set(allMarkdownPaths);
  const wikiLinkCandidates = markdownPaths.flatMap((path) => {
    const target = markdownWikiTargetForPath(documentPath, path);
    return target === null ? [] : [{ path, target }];
  });
  const wikiLinkCandidatePathSet = new Set(wikiLinkCandidates.map((candidate) => candidate.path));
  const wikiLinkStorageKey = wikiLinkRecentsStorageKey(String(environmentId), cwd);
  const [storedRecentWikiLinkPaths, setStoredRecentWikiLinkPaths] = useLocalStorage(
    wikiLinkStorageKey,
    EMPTY_WIKI_LINK_RECENT_PATHS,
    WikiLinkRecentPaths,
  );
  const recentWikiLinkPaths = sanitizeRecentWikiLinkPaths(storedRecentWikiLinkPaths).filter(
    (path) => wikiLinkCandidatePathSet.has(path),
  );

  const wikiLinkTargetExists = (target: string): boolean | null => {
    const resolved = resolveWikiLinkPath(documentPath, target);
    if (resolved === null) return false;
    if (markdownPathSet.has(resolved)) return true;
    return (listing?.truncated ?? true) ? null : false;
  };
  const onWikiLinkSelected = (path: string) => {
    setStoredRecentWikiLinkPaths((current) =>
      promoteRecentWikiLinkPath(
        sanitizeRecentWikiLinkPaths(current).filter((candidatePath) =>
          wikiLinkCandidatePathSet.has(candidatePath),
        ),
        path,
      ),
    );
  };
  return { wikiLinkTargetExists, wikiLinkCandidates, recentWikiLinkPaths, onWikiLinkSelected };
}
