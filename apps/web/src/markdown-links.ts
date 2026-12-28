import { isLocalEditorFileUrl } from "@t3tools/contracts/editor";
// SCIENT-FORK:START — file links canonicalize paths, keep `~/` links as authored and copy the
// workspace-relative path (scient-universal-file-opening.md).
import {
  collapseAbsoluteFilePath,
  fileBasename,
  isAbsolutePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";
import {
  parseMarkdownFileLink,
  inlineCodeFilePathCandidate,
  isRelativeFilePath,
  normalizeMarkdownLinkDestination,
  safeDecodeURIComponent,
  resolveMarkdownFileLink,
} from "@t3tools/shared/markdownLinks";
import {
  formatFilePathPosition,
  parseFileUrlHref,
  splitFilePathPosition,
} from "@t3tools/shared/fileLinks";
// SCIENT-FORK:END

import { formatWorkspaceRelativePath } from "./filePathDisplay";
import { isTerminalLinkActivation } from "@t3tools/terminal-ghostty/links";

export interface MarkdownFileLinkMeta {
  filePath: string;
  workspaceLookupPath: string | null;
  targetPath: string;
  displayPath: string;
  workspaceRelativePath: string | null;
  basename: string;
  line?: number;
  column?: number;
  endLine?: number;
  // SCIENT-FORK:START — home-relative links are resolved by the environment that owns the files.
  /**
   * The link as authored when it is written from the home folder
   * (`~/notes.md`). `filePath` holds only the client's guess at where that
   * is; the environment that owns the files is asked with this spelling.
   */
  homeRelativePath?: string;
  // SCIENT-FORK:END
}

export function shouldOpenMarkdownFileLinkInEditor(
  event: Pick<MouseEvent, "metaKey" | "ctrlKey">,
  platform?: string,
): boolean {
  return isTerminalLinkActivation(event, platform);
}

// SCIENT-FORK:START — the browser target follows the canonical workspace-file policy
// (browser/openFileInPreview.ts), so the PDF-only default is gone; links are matched to their
// authored source by a decoded lookup key.
/** Canonical key for matching React Markdown's encoded href to authored source. */
export function markdownLinkLookupKey(href: string): string {
  const normalized = normalizeMarkdownLinkDestination(href);
  return safeDecodeURIComponent(rewriteMarkdownFileUriHref(normalized) ?? normalized);
}
// SCIENT-FORK:END

export function rewriteMarkdownFileUriHref(href: string | undefined): string | null {
  if (!href) return null;
  // SCIENT-FORK:START — Chromium on Windows can parse d:alert as a file URL.
  const normalized = normalizeMarkdownLinkDestination(href);
  if (!/^file:/i.test(normalized)) return null;
  // SCIENT-FORK:END
  const target = parseFileUrlHref(normalized);
  if (!target) return null;
  const rewritten = `${target.path}${target.hash}`;
  // Only the scheme marks some host paths, like `/nix/store/x/bin/tool`, as files.
  return parseMarkdownFileLink(rewritten) || !parseMarkdownFileLink(normalized)
    ? rewritten
    : normalized;
}

const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;

export function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref = rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

export function isLocalEditorFileHref(href: string): boolean {
  try {
    return isLocalEditorFileUrl(new URL(href));
  } catch {
    return false;
  }
}

// Every message resolves its links and code spans more than once while rendering.
const MAX_MEMOIZED = 4_000;
const inlineCodeMetas = new Map<string, MarkdownFileLinkMeta | null>();
const linkMetas = new Map<string, MarkdownFileLinkMeta | null>();

function memoized(
  cache: Map<string, MarkdownFileLinkMeta | null>,
  key: string,
  resolve: () => MarkdownFileLinkMeta | null,
): MarkdownFileLinkMeta | null {
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  if (cache.size >= MAX_MEMOIZED) cache.clear();
  const meta = resolve();
  cache.set(key, meta);
  return meta;
}

export function resolveInlineCodeFileLinkMeta(
  codeText: string,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
  // SCIENT-FORK:START — links resolve against the editable workspace root.
  workspaceRoot: string | null | undefined = cwd,
  // SCIENT-FORK:END
): MarkdownFileLinkMeta | null {
  return memoized(
    inlineCodeMetas,
    // SCIENT-FORK: the workspace root is part of what a code span resolves against.
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${String(workspaceRoot)}\u0000${codeText}`,
    () =>
      resolveInlineCodeFileLinkMetaUncached(codeText, cwd, baseDir, homeDirectory, workspaceRoot),
  );
}

function resolveInlineCodeFileLinkMetaUncached(
  codeText: string,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
  // SCIENT-FORK:START — links resolve against the editable workspace root.
  workspaceRoot: string | null | undefined,
  // SCIENT-FORK:END
): MarkdownFileLinkMeta | null {
  const candidate = inlineCodeFilePathCandidate(codeText);
  if (candidate === null) return null;

  // SCIENT-FORK:START — explicit `./` and `../` paths keep their segments inside the workspace,
  // and a `~/` path keeps its authored spelling.
  const candidateBase = inlineCodePathNamesFromWorkspaceRoot(candidate, cwd, baseDir)
    ? cwd
    : baseDir;
  const targetPath = resolveMarkdownFileLink(
    candidate,
    cwd,
    candidateBase,
    homeDirectory,
  )?.targetPath;
  if (!targetPath) return null;

  const candidatePath = splitFilePathPosition(candidate).path;
  const preserveRelativeSegments = /^(?:\.{1,2})[\\/]/.test(candidatePath);
  const meta = buildFileLinkMetaFromTarget(
    targetPath,
    cwd,
    workspaceRoot,
    preserveRelativeSegments,
  );
  const source = parseMarkdownFileLink(candidate);
  return withAuthoredHomeRelativePath(candidate, {
    ...meta,
    ...(source?.endLine !== undefined ? { endLine: source.endLine } : {}),
    workspaceLookupPath: workspaceLookupPath(candidate, cwd, candidateBase, workspaceRoot),
  });
  // SCIENT-FORK:END
}

function inlineCodePathNamesFromWorkspaceRoot(
  candidate: string,
  cwd: string | undefined,
  baseDir: string | undefined,
): boolean {
  if (!cwd || !baseDir || !isRelativeFilePath(candidate)) return false;
  if (/^(?:~|\.{1,2})\//.test(candidate)) return false;
  if (!splitFilePathPosition(candidate).path.includes("/")) return false;
  return workspaceRelativeFilePath(baseDir, cwd) !== null;
}

export function resolveMarkdownFileLinkMeta(
  href: string | undefined,
  cwd?: string,
  baseDir: string | undefined = cwd,
  homeDirectory?: string,
  // SCIENT-FORK:START — links resolve against the editable workspace root.
  workspaceRoot: string | null | undefined = cwd,
  // SCIENT-FORK:END
): MarkdownFileLinkMeta | null {
  if (href === undefined) return null;
  return memoized(
    linkMetas,
    // SCIENT-FORK: the workspace root is part of what a link resolves against.
    `${cwd ?? ""}\u0000${baseDir ?? ""}\u0000${homeDirectory ?? ""}\u0000${String(workspaceRoot)}\u0000${href}`,
    () => resolveMarkdownFileLinkMetaUncached(href, cwd, baseDir, homeDirectory, workspaceRoot),
  );
}

function resolveMarkdownFileLinkMetaUncached(
  href: string | undefined,
  cwd: string | undefined,
  baseDir: string | undefined,
  homeDirectory: string | undefined,
  // SCIENT-FORK:START — links resolve against the editable workspace root.
  workspaceRoot: string | null | undefined,
  // SCIENT-FORK:END
): MarkdownFileLinkMeta | null {
  const targetPath = resolveMarkdownFileLink(href, cwd, baseDir, homeDirectory)?.targetPath;
  if (!targetPath) return null;
  // SCIENT-FORK:START — a `~/` link keeps its authored spelling. This region runs through
  // buildFileLinkMetaFromTarget: home-relative links, the relative copy path, and canonical
  // file-link paths resolved against the editable workspace root.
  const meta = buildFileLinkMetaFromTarget(targetPath, cwd, workspaceRoot);
  const source = href ? parseMarkdownFileLink(href) : null;
  return withAuthoredHomeRelativePath(href, {
    ...meta,
    ...(source?.endLine !== undefined ? { endLine: source.endLine } : {}),
    workspaceLookupPath: workspaceLookupPath(href, cwd, baseDir, workspaceRoot),
  });
}

function workspaceLookupPath(
  href: string | undefined,
  cwd: string | undefined,
  baseDir: string | undefined,
  workspaceRoot: string | null | undefined,
): string | null {
  const source = href ? parseMarkdownFileLink(href) : null;
  return workspaceRoot !== null &&
    source !== null &&
    !isAbsolutePath(source.path) &&
    !/^~[\\/]/.test(source.path) &&
    baseDir !== undefined &&
    workspaceRelativeFilePath(baseDir, cwd) === "."
    ? source.path
    : null;
}

function withAuthoredHomeRelativePath(
  href: string | undefined,
  meta: MarkdownFileLinkMeta,
): MarkdownFileLinkMeta {
  const authoredPath = href ? parseMarkdownFileLink(href)?.path : undefined;
  return authoredPath !== undefined && /^~[\\/]/.test(authoredPath)
    ? { ...meta, homeRelativePath: authoredPath }
    : meta;
}

function buildFileLinkMetaFromTarget(
  targetPath: string,
  cwd?: string,
  workspaceRoot: string | null | undefined = cwd,
  preserveRelativeSegments = false,
): MarkdownFileLinkMeta {
  const split = splitFilePathPosition(targetPath);
  // Keep explicit inline-code paths as authored when they resolve inside the
  // workspace. This preserves upstream's file-link contract for `./` and
  // `../` references while still canonicalizing any path that escapes it.
  const canonicalPath = collapseAbsoluteFilePath(split.path);
  const path =
    preserveRelativeSegments && workspaceRelativeFilePath(canonicalPath, workspaceRoot) !== null
      ? split.path
      : canonicalPath;
  const { line, column } = split;
  const resolvedTargetPath = formatFilePathPosition({
    path,
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
  });
  return {
    filePath: path,
    workspaceLookupPath: null,
    targetPath: resolvedTargetPath,
    displayPath: formatWorkspaceRelativePath(
      formatFilePathPosition({
        path: canonicalPath,
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
      }),
      cwd,
    ),
    workspaceRelativePath: workspaceRelativeFilePath(canonicalPath, workspaceRoot),
    basename: fileBasename(path),
    ...(line !== undefined ? { line } : {}),
    ...(column !== undefined ? { column } : {}),
  };
}
// SCIENT-FORK:END
