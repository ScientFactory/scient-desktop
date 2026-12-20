import { isWorkspacePdfPreviewPath } from "@t3tools/shared/filePreview";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { useState } from "react";

import { workspaceFileHostPath } from "../../components/files/filePath";
import type { RightPanelSurface } from "../../rightPanelStore";

type FileSurface = Extract<RightPanelSurface, { kind: "file" }>;

/**
 * A previously selected PDF can host the shared workspace shelf behind another tool.
 * Remember only open tab paths, independently of T3's Office slots. The shelf and
 * its readers decide which views can stay mounted and when to evict them.
 */
export function useLastWorkspacePdf(
  scope: string,
  root: string | undefined,
  surfaces: readonly RightPanelSurface[],
  selected: RightPanelSurface | null,
) {
  const [seen, setSeen] = useState<{ scope: string; root: string | undefined; paths: string[] }>({
    scope,
    root,
    paths: [],
  });
  const pdf =
    selected?.kind === "file" &&
    !selected.attachment &&
    isWorkspacePdfPreviewPath(selected.relativePath)
      ? selected
      : null;
  if (!pdf && seen.paths.length === 0) return null;

  const sameWorkspace = seen.scope === scope && seen.root === root;
  const open = new Map<string, FileSurface>();
  for (const tab of surfaces) {
    if (tab.kind === "file" && !tab.attachment) {
      open.set(tab.relativePath, tab);
    }
  }
  let paths = sameWorkspace ? seen.paths.filter((path) => open.has(path)) : [];
  if (
    root &&
    pdf &&
    paths[0] !== pdf.relativePath &&
    open.get(pdf.relativePath)?.id === pdf.id &&
    workspaceRelativeFilePath(workspaceFileHostPath(pdf.relativePath, root), root) !== null
  ) {
    paths = [pdf.relativePath, ...paths.filter((path) => path !== pdf.relativePath)];
  }
  if (!sameWorkspace || paths.length !== seen.paths.length || paths[0] !== seen.paths[0]) {
    setSeen({ scope, root, paths });
  }
  return paths[0] === undefined ? null : (open.get(paths[0]) ?? null);
}
