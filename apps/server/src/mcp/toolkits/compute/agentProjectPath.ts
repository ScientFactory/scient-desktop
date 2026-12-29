// oxlint-disable effecttsgo/node-builtin-import -- agents name files by host paths, compared after the host resolves links.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { isNetworkPath } from "@t3tools/shared/path";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { fromGitBashDrive } from "../../../workspace/hostDrivePath.ts";
import { refused, type AgentScope } from "./agentComputeScope.ts";

/**
 * Relative paths start at the chat's workspace root (project folder or the chat's worktree),
 * never at a shell's working directory, which the server cannot see. An absolute path counts
 * when the host resolves it inside that root, whatever links, case or `/var` alias it uses.
 */
export type AgentProjectPath =
  | { readonly _tag: "inside"; readonly relativePath: string }
  | { readonly _tag: "outside"; readonly absolutePath: string };

/** The host's path rules and link resolution; tests pass Windows rules on any host. */
interface PathHost {
  readonly path: NodePath.PlatformPath;
  readonly realpath: (path: string) => Promise<string>;
}
const thisHost: PathHost = { path: NodePath, realpath: (path) => NodeFSP.realpath(path) };

const hasParentSegment = (path: string) => path.split(/[\\/]/u).includes("..");

/** `\\server\share` of a network path, in one spelling. */
const networkShare = (path: string) =>
  NodePath.win32.parse(NodePath.win32.normalize(path)).root.toLowerCase();

/**
 * A plain path under the root is shortened as written. Folding a `..` lexically could pass
 * through a symlink and land on a different file, so other spellings are compared only after
 * the host has resolved them.
 */
export function projectRelativePath(root: string, path: string, separator = NodePath.sep): string {
  const prefix = `${root}${separator}`;
  const inside = path.startsWith(prefix) ? path.slice(prefix.length).split(separator) : null;
  return inside === null || inside.includes("..") ? path : inside.join("/");
}

export async function resolveAgentProjectPath(
  root: string,
  requestedPath: string,
  { path, realpath }: PathHost = thisHost,
): Promise<AgentProjectPath> {
  const windows = path.sep === "\\";
  // Git Bash, where many agents run commands on Windows, names C:\x as /c/x.
  const requested = windows ? fromGitBashDrive(requestedPath) : requestedPath;
  if (!path.isAbsolute(requested)) return { _tag: "inside", relativePath: requested };
  const plain = projectRelativePath(root, requested, path.sep);
  if (!path.isAbsolute(plain)) return { _tag: "inside", relativePath: plain };
  const outside = { _tag: "outside", absolutePath: requestedPath } as const;
  // Resolving a network path signs Windows in to its host, so only the workspace's own share may.
  if (windows && isNetworkPath(requested) && networkShare(requested) !== networkShare(root)) {
    return outside;
  }
  const realpathOrNull = (target: string) => realpath(target).catch(() => null);
  const realRoot = (await realpathOrNull(root)) ?? root;
  // A file not written yet still has a folder the host can resolve.
  const realParent = await realpathOrNull(path.dirname(requested));
  const target =
    (await realpathOrNull(requested)) ??
    (realParent !== null
      ? path.join(realParent, path.basename(requested))
      : hasParentSegment(requested)
        ? null
        : path.resolve(requested));
  if (target === null) return outside;
  const relative = path.relative(realRoot, target);
  const inside =
    relative !== "" &&
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`);
  return inside ? { _tag: "inside", relativePath: relative.split(path.sep).join("/") } : outside;
}

export const outsideWorkspaceMessage = (scope: AgentScope, path: string, what = "") =>
  `${what}'${path}' is outside this chat's workspace (${scope.cwd}). Name a file inside it, relative to that folder.`;

/** A file path from a tool call, project-relative, or a failure that says where it pointed. */
export const projectFilePath = (scope: AgentScope, path: string, what = "") =>
  Effect.promise(() => resolveAgentProjectPath(scope.cwd, path)).pipe(
    Effect.flatMap((located) =>
      located._tag === "inside"
        ? Effect.succeed(located.relativePath)
        : Effect.fail(
            refused("compute_path_outside_workspace", outsideWorkspaceMessage(scope, path, what)),
          ),
    ),
  );

/** Declared inputs follow the script's rule; the run records them project-relative. */
export const declaredInputs = (scope: AgentScope, inputs: ReadonlyArray<string>) =>
  Effect.forEach(inputs, (path) => projectFilePath(scope, path, "Declared input "));

const SUGGESTIONS = 5;
const SEARCH_LIMIT = 200;
const SEARCH_SECONDS = 5;

/** Project files whose path ends with the one asked for, such as `sub/a.py` for `a.py`. */
export const similarProjectFiles = Effect.fn("ScientComputeToolkit.similarProjectFiles")(function* (
  scope: AgentScope,
  requested: string,
) {
  const wanted = requested.replaceAll("\\", "/").replace(/^(\.\/)+/u, "");
  const name = NodePath.posix.basename(wanted);
  if (name.length === 0 || name.length > 256) return [];
  const found = yield* scope.gateway
    .searchEntries({ cwd: scope.cwd, query: name, limit: SEARCH_LIMIT, kind: "file" })
    .pipe(
      Effect.timeoutOption(Duration.seconds(SEARCH_SECONDS)),
      Effect.map(Option.match({ onNone: () => [], onSome: (result) => result.entries })),
      Effect.orElseSucceed(() => []),
    );
  const paths = found.map((entry) => entry.path);
  const endsWith = paths.filter((path) => path.endsWith(`/${wanted}`));
  const sameName =
    endsWith.length > 0 ? [] : paths.filter((path) => NodePath.posix.basename(path) === name);
  return [...endsWith, ...sameName].toSorted((a, b) => a.length - b.length).slice(0, SUGGESTIONS);
});

/** Says where a relative path was looked for, and what would work instead. */
export function missingFileMessage(
  scope: AgentScope,
  requested: string,
  candidates: ReadonlyArray<string>,
): string {
  const looked = `There is no file '${requested}' in this chat's workspace (${scope.cwd}). Paths are relative to that folder, not to a shell's working directory.`;
  if (candidates.length === 1) return `${looked} Did you mean path '${candidates[0]}'?`;
  if (candidates.length > 1)
    return `${looked} Matching files: ${candidates.map((path) => `'${path}'`).join(", ")}.`;
  return `${looked} Pass the path from that folder, or the file's absolute path.`;
}
