import { isLatexManuscript as isLatexPreviewFile } from "~/scient/latex/latexManuscript";
import type { AssetResource } from "@t3tools/contracts/assets";
import type { ProjectReadFileError } from "@t3tools/contracts/project";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
// SCIENT-FORK:START — compute source keeps its scientific surface.
import { computeSourceLanguageForPath } from "~/scient/compute/computeSourceLanguage";
// SCIENT-FORK:END
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskEdits";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export function resolveFilePreviewPath(path: string | null, cwd: string): string | null {
  if (path === null) return null;
  return path === "." || workspaceRelativeFilePath(path, cwd) === "." ? null : path;
}

export const RENDER_MARKDOWN_STORAGE_KEY = "t3code.renderMarkdown";
export const RENDER_MARKDOWN_IN_DIALOG_STORAGE_KEY = "t3code.renderMarkdownInDialog";

export const isMarkdownPreviewFile = (path: string): boolean =>
  /\.(?:md|mdx|markdown|mdown|mkd)$/i.test(path);

export { isLatexPreviewFile };

// SCIENT-FORK:START — streaming is a reader only, never a source for a document session.
export const keepsBoundedSourceView = (
  path: string,
  citationRevealActive: boolean,
  allowLatexReader = false,
): boolean =>
  citationRevealActive ||
  computeSourceLanguageForPath(path) !== null ||
  (isLatexPreviewFile(path) && !allowLatexReader) ||
  /\.bib$/i.test(path);
// SCIENT-FORK:END

export function filePreviewReadErrorMessage(
  error: ProjectReadFileError,
  resolve: MessageResolver = mSource,
): string {
  switch (error.failure) {
    case "path_not_file":
      return resolve(msg("The path is a directory or special file, not a regular file."));
    case "binary_file":
      return resolve(msg("The file is binary and cannot be displayed as text."));
    case "workspace_path_outside_root":
      return resolve(msg("The requested path is outside the workspace."));
    case "resolved_path_outside_root":
      return resolve(msg("The path resolves to a location outside the workspace."));
    case "operation_failed":
      return error.operation === "realpath-workspace-root"
        ? resolve(msg("The workspace folder could not be accessed."))
        : resolve(
            msg("The file could not be accessed or read. It may be missing or inaccessible."),
          );
    default:
      return error.message;
  }
}

export function shouldShowFileExplorer(input: {
  readonly relativePath: string | null;
  readonly explorerOpen: boolean;
  readonly attachmentOpen: boolean;
}): boolean {
  if (input.attachmentOpen || (input.relativePath && isHostPath(input.relativePath))) {
    return false;
  }
  return input.explorerOpen || input.relativePath === null;
}

// SCIENT-FORK:START — rendered task toggles never rewrite a truncated read.
export function resolveMarkdownTaskPreviewUpdate(input: {
  readonly markdown: string;
  readonly markerOffset: number;
  readonly checked: boolean;
  readonly truncated: boolean;
}): string | null {
  if (input.truncated) return null;
  const nextMarkdown = setMarkdownTaskChecked(input.markdown, input.markerOffset, input.checked);
  return nextMarkdown === input.markdown ? null : nextMarkdown;
}
// SCIENT-FORK:END

/**
 * The server only signs `workspace-file` assets below the workspace root, so a
 * file opened from outside it, such as an absolute link in the thread, goes
 * through the host `media-file` resource the direct media viewer uses.
 */
export function workspaceAssetResource(input: {
  readonly kind: "workspace-file" | "media-file";
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly workspaceRoot: string;
  readonly absolutePath: string;
}): Extract<AssetResource, { _tag: "workspace-file" | "media-file" | "draft-workspace-file" }> {
  if (input.draft) {
    return { _tag: "draft-workspace-file", cwd: input.workspaceRoot, path: input.absolutePath };
  }
  const insideWorkspace =
    mediaFileReference(input.absolutePath, input.workspaceRoot).relativePath !== undefined;
  return {
    _tag: insideWorkspace ? input.kind : "media-file",
    threadId: input.threadRef.threadId,
    path: input.absolutePath,
  };
}
