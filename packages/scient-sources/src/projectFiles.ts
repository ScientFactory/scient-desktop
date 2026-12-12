// @effect-diagnostics nodeBuiltinImport:off -- Project files are resolved with native filesystem realpath checks.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { readScientProjectIdentity } from "@scientfactory/project-init";

import { isScientLibraryLocation, type ScientSourceStoreLocation } from "./libraryRoot.ts";
import { isNodeError } from "./storeFiles.ts";

export const SCIENT_SOURCE_TEXT_DIRECTORY = ".scient/sources/text/sha256";

/** Persisted PDF-derived material stays beside Sources in a Library, inside .scient in a project. */
export function scientSourceMaterialDirectories(location: ScientSourceStoreLocation) {
  const library = isScientLibraryLocation(location);
  const root = library ? location.root : location;
  return {
    text: NodePath.join(
      root,
      ...(library ? "text/sha256" : SCIENT_SOURCE_TEXT_DIRECTORY).split("/"),
    ),
    annotations: NodePath.join(
      root,
      ...(library ? "annotations/v1" : ".scient/annotations/v1").split("/"),
    ),
  };
}

export function scientSourcePdfMaterialPaths(location: ScientSourceStoreLocation, sha256: string) {
  if (!/^[0-9a-f]{64}$/u.test(sha256)) throw new Error("The PDF hash is not a SHA-256 digest.");
  const directories = scientSourceMaterialDirectories(location);
  return {
    text: NodePath.join(directories.text, sha256.slice(0, 2), `${sha256}.json`),
    annotations: NodePath.join(directories.annotations, `${sha256}.json`),
  };
}

export {
  publishScientProjectFile,
  scientProjectFilePublicationHooks,
  ScientProjectFilePublicationError,
  type ScientProjectFilePublication,
} from "./projectFilePublication.ts";

function insideRoot(root: string, path: string): boolean {
  const relative = NodePath.relative(root, path);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
}

/** Scient's own storage; compared without regard to case, as macOS and Windows volumes do. */
function insideScientStorage(root: string, path: string): boolean {
  return NodePath.relative(root, path)
    .split(NodePath.sep)
    .some((part) => part.toLowerCase() === ".scient");
}

/**
 * Resolves a slash-separated project-relative path to a regular file that stays inside the
 * project after symlinks are followed, and outside any `.scient` folder unless
 * `allowScientStorage` is set. Messages never contain absolute paths.
 */
/** The largest PDF annotation file a reader accepts; every writer of one stays under it. */
export const SCIENT_ANNOTATION_FILE_MAX_BYTES = 32 * 1024 * 1024;

export async function resolveScientProjectFile(
  root: string,
  relativePath: string,
  options: {
    readonly extensions: ReadonlyArray<string>;
    readonly description: string;
    readonly allowScientStorage?: boolean;
  },
): Promise<{
  readonly absolutePath: string;
  readonly relativePath: string;
  readonly fileName: string;
}> {
  const requested = relativePath.trim();
  if (
    requested.length === 0 ||
    requested.includes("\0") ||
    requested.includes("\\") ||
    NodePath.posix.isAbsolute(requested) ||
    !options.extensions.some((extension) => requested.toLowerCase().endsWith(extension))
  ) {
    throw new Error(
      `The ${options.description} path must be a relative project path ending in ${options.extensions.join(", ")}.`,
    );
  }
  const canonicalRoot = await NodeFSP.realpath(root);
  const lexicalPath = NodePath.resolve(canonicalRoot, ...requested.split("/"));
  if (!insideRoot(canonicalRoot, lexicalPath)) {
    throw new Error(`The ${options.description} path must remain inside the project.`);
  }
  const scientStorageError = `The ${options.description} path must stay outside .scient, where Scient keeps its own files.`;
  if (!options.allowScientStorage && insideScientStorage(canonicalRoot, lexicalPath)) {
    throw new Error(scientStorageError);
  }
  const absolutePath = await NodeFSP.realpath(lexicalPath).catch(() => {
    throw new Error(`The ${options.description} ${requested} was not found.`);
  });
  if (!insideRoot(canonicalRoot, absolutePath)) {
    throw new Error(`The ${options.description} path must remain inside the project.`);
  }
  if (!options.allowScientStorage && insideScientStorage(canonicalRoot, absolutePath)) {
    throw new Error(scientStorageError);
  }
  const stats = await NodeFSP.lstat(absolutePath);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`The selected ${options.description} is not a safe regular file.`);
  }
  return {
    absolutePath,
    relativePath: NodePath.relative(canonicalRoot, absolutePath).split(NodePath.sep).join("/"),
    fileName: NodePath.basename(absolutePath),
  };
}

/** The project folder's real path and project ID; throws when it is not an initialized project. */
export async function scientProjectRootFor(
  projectRoot: string,
): Promise<{ readonly root: string; readonly projectId: string }> {
  const root = await NodeFSP.realpath(projectRoot);
  const { projectId } = await readScientProjectIdentity(root);
  return { root, projectId };
}

/**
 * Checks each directory from the canonical project root down to `directory`, optionally
 * creating missing ones, and never through a symlink. A missing directory throws ENOENT.
 */
export async function assertScientProjectDirectory(
  canonicalRoot: string,
  directory: string,
  options: { readonly create?: boolean } = {},
): Promise<void> {
  const relative = NodePath.relative(canonicalRoot, directory);
  if (relative !== "" && !insideRoot(canonicalRoot, directory)) {
    throw new Error("The directory must remain inside the project.");
  }
  let current = canonicalRoot;
  for (const segment of relative.split(NodePath.sep).filter(Boolean)) {
    current = NodePath.join(current, segment);
    let stats;
    try {
      stats = await NodeFSP.lstat(current);
    } catch (error) {
      if (!options.create || !isNodeError(error, "ENOENT")) throw error;
      await NodeFSP.mkdir(current).catch((mkdirError: unknown) => {
        if (!isNodeError(mkdirError, "EEXIST")) throw mkdirError;
      });
      stats = await NodeFSP.lstat(current);
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) {
      throw new Error(`${segment} is not a safe directory.`);
    }
  }
}
