// oxlint-disable effecttsgo/node-builtin-import -- reason not recorded before the move to Oxlint
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  availableInbox,
  inboxGuidance,
  readScientProjectIdentity,
  SCIENT_AGENTS_FILE,
  SCIENT_INBOX_MARKER,
} from "@scientfactory/project-init";
import type {
  WorkspaceEntryChange,
  WorkspaceInboxStatus,
} from "@t3tools/contracts/scient/workspaceEntryChanges";
import { isProtectedGitPath, isGitMetadataName } from "./ProtectedGitPath.ts";
import { workspaceEntryDisposition } from "./WorkspaceEntryPolicy.ts";

type Request = Extract<WorkspaceEntryChange, { _tag: "inbox" }>;
const metadata = new Set(
  [SCIENT_AGENTS_FILE, SCIENT_INBOX_MARKER, ".DS_Store", "desktop.ini", "Thumbs.db"].map((name) =>
    name.toLowerCase(),
  ),
);
const changing = new Set<string>();
const hintFile = (root: string) => NodePath.join(root, ".scient", "inbox.json");

async function stat(file: string) {
  try {
    return await NodeFSP.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function allowed(folder: string) {
  return (
    folder.length <= 4096 &&
    !/[\\\0]/u.test(folder) &&
    folder
      .split("/")
      .every(
        (part) =>
          part &&
          part !== "." &&
          part !== ".." &&
          !isGitMetadataName(part) &&
          !/^(?:cvs|\.ds_store)$/iu.test(part) &&
          (NodePath.sep !== "\\" || !/:|[. ]$/u.test(part)) &&
          !/^\.scient(?:-next)?$/iu.test(part),
      ) &&
    workspaceEntryDisposition(folder.toLowerCase()).mutation === "files" &&
    workspaceEntryDisposition(folder).mutation === "files"
  );
}

// Both stored hints and tool arguments are untrusted. Never cross a link or a child project.
async function directory(root: string, folder: string) {
  if (!allowed(folder)) return false;
  let current = root;
  for (const part of folder.split("/")) {
    current = NodePath.join(current, part);
    if (!(await stat(current))?.isDirectory() || (await stat(NodePath.join(current, ".scient"))))
      return false;
  }
  return true;
}

async function matches(root: string, folder: string, id: string) {
  const file = NodePath.join(root, folder, SCIENT_INBOX_MARKER);
  const info = await stat(file);
  return (
    !!info?.isFile() && info.size <= 64 && (await NodeFSP.readFile(file, "utf8")).trim() === id
  );
}

// A duplicate must not inherit this project's designation. Keep unrelated
// files of the same name, including markers inside separate child projects.
export async function isProjectInboxMarker(root: string, file: string) {
  const folder = NodePath.relative(root, NodePath.dirname(file)).split(NodePath.sep).join("/");
  if (!(await directory(root, folder))) return false;
  const identity = await readScientProjectIdentity(root).catch(() => null);
  return !!identity && matches(root, folder, identity.projectId);
}

async function hint(root: string, projectId: string, original?: string) {
  const file = hintFile(root);
  const info = await stat(file);
  if (!info) return typeof original === "string" ? original : undefined;
  if (info.isFile() && info.size <= 32768) {
    const contents = await NodeFSP.readFile(file, "utf8");
    let value: {
      projectId?: unknown;
      path?: unknown;
    } | null;
    try {
      value = JSON.parse(contents);
    } catch {
      throw new Error("Invalid Inbox location in .scient/inbox.json.");
    }
    if (
      value?.projectId === projectId &&
      (value.path === null || (typeof value.path === "string" && allowed(value.path)))
    )
      return value.path;
  }
  throw new Error("Invalid Inbox location in .scient/inbox.json.");
}

// Replace only a validated Scient hint. A null path records deliberate removal,
// so the original setup hint will no longer trigger a full search on refresh.
async function saveHint(root: string, projectId: string, folder: string | null) {
  await hint(root, projectId);
  const file = hintFile(root);
  const temporary = `${file}.${NodeCrypto.randomUUID()}`;
  await NodeFSP.writeFile(temporary, JSON.stringify({ projectId, path: folder }) + "\n", {
    flag: "wx",
  });
  try {
    await NodeFSP.rename(temporary, file);
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
}

async function status(root: string, folder: string): Promise<WorkspaceInboxStatus> {
  const items = await NodeFSP.readdir(NodePath.join(root, folder));
  return {
    path: folder,
    count: items.filter((item) => !metadata.has(item.toLowerCase())).length,
    suggestions: [],
  };
}

// A read never edits project metadata. Remember rediscovered locations, checking
// the marker again each time. Briefly suppress repeated misses on passive refresh.
const recovered = new Map<string, { folder: string | null; at: number }>();
function remember(key: string, folder: string | null) {
  if (recovered.size >= 64) recovered.delete(recovered.keys().next().value!);
  recovered.set(key, { folder, at: performance.now() });
}

export async function inspectProjectInbox(
  root: string,
  mode: "list" | "inspect" | "change" = "list",
): Promise<WorkspaceInboxStatus> {
  const identity = await readScientProjectIdentity(root);
  const preferred = await hint(root, identity.projectId, identity.inboxFolder);
  const key = JSON.stringify([root, identity.projectId, preferred]);
  const cached = recovered.get(key);
  const suggestions: string[] = [];
  const empty = { path: null, count: 0, suggestions };
  if (preferred === null && mode !== "inspect") return empty;
  for (const candidate of new Set([preferred, cached?.folder])) {
    if (
      candidate &&
      (await directory(root, candidate)) &&
      (await matches(root, candidate, identity.projectId))
    ) {
      return status(root, candidate);
    }
  }
  if (mode === "list" && cached?.folder === null && performance.now() - cached.at < 5000)
    return empty;
  // Explicit changes can still replace a missing Inbox when the recovery
  // window is exhausted. The newly saved hint takes precedence over old copies.
  let remaining = mode === "list" ? 256 : 2048;
  const queue = [""];
  scan: for (const parent of queue) {
    const location = NodePath.join(root, parent);
    const children = await NodeFSP.readdir(location, { withFileTypes: true }).catch(
      (error: NodeJS.ErrnoException) => {
        if (parent && ["ENOENT", "EPERM", "EACCES"].includes(error.code ?? "")) return [];
        throw error;
      },
    );
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const folder = parent ? `${parent}/${child.name}` : child.name;
      if (!allowed(folder)) continue;
      if (remaining-- === 0) break scan;
      const childPath = NodePath.join(root, folder);
      if (await stat(NodePath.join(childPath, ".scient"))) continue;
      if (
        preferred !== null &&
        (await matches(root, folder, identity.projectId)) &&
        (await directory(root, folder))
      ) {
        remember(key, folder);
        return status(root, folder);
      }
      if (
        mode === "inspect" &&
        /^_?(?:inbox|incoming)(?: - .+)?$/iu.test(child.name) &&
        !(await stat(NodePath.join(childPath, SCIENT_INBOX_MARKER))) &&
        !(await isProtectedGitPath(NodePath.join(childPath, SCIENT_AGENTS_FILE)))
      )
        suggestions.push(folder);
      if (preferred || (mode === "inspect" && !parent)) queue.push(folder);
    }
  }
  remember(key, null);
  suggestions.sort();
  return empty;
}

export async function manageProjectInbox(
  cwd: string,
  request: Pick<Request, "action" | "folder" | "title">,
): Promise<WorkspaceInboxStatus> {
  const root = await NodeFSP.realpath(cwd);
  if (request.action === "inspect") return inspectProjectInbox(root, "inspect");
  if (changing.has(root)) throw new Error("An Inbox change is already in progress.");
  changing.add(root);
  try {
    const current = await inspectProjectInbox(root, "change");
    const { projectId } = await readScientProjectIdentity(root);
    if (request.action === "remove") {
      if (!current.path || current.path !== request.folder)
        throw new Error("The Inbox changed. Refresh Files and try again.");
      const marker = NodePath.join(root, current.path, SCIENT_INBOX_MARKER);
      if (
        (await isProtectedGitPath(marker)) ||
        !(await directory(root, current.path)) ||
        !(await matches(root, current.path, projectId))
      )
        throw new Error("The Inbox marker changed.");
      await NodeFSP.unlink(marker);
      await saveHint(root, projectId, null);
      return { path: null, count: 0, suggestions: [] };
    }
    if (current.path) {
      if (request.action === "assign" && current.path !== request.folder)
        throw new Error(`The project already has an Inbox at ${current.path}.`);
      return current;
    }
    const creating = request.action === "create";
    const folder = creating
      ? await availableInbox(root, request.title ?? NodePath.basename(root))
      : request.folder;
    if (!folder || !allowed(folder) || (!creating && !(await directory(root, folder))))
      throw new Error(
        "Choose an existing project folder outside managed folders and symbolic links.",
      );
    const location = NodePath.join(root, folder);
    const marker = NodePath.join(location, SCIENT_INBOX_MARKER);
    const rules = NodePath.join(location, SCIENT_AGENTS_FILE);
    if (await isProtectedGitPath(marker)) throw new Error("Choose a folder outside Git metadata.");
    if (creating) await NodeFSP.mkdir(location);
    let addedRules = false;
    let reserved = false;
    try {
      const hasMarker = await stat(marker);
      if (hasMarker && !(await matches(root, folder, projectId)))
        throw new Error("This folder already contains an Inbox marker. It was left unchanged.");
      const existing = await stat(rules);
      if (existing && !existing.isFile()) throw new Error("AGENTS.md must be a regular file.");
      await saveHint(root, projectId, folder);
      reserved = true;
      if (!existing) {
        await NodeFSP.writeFile(rules, inboxGuidance, { flag: "wx" });
        addedRules = true;
      }
      if (!hasMarker) await NodeFSP.writeFile(marker, projectId + "\n", { flag: "wx" });
    } catch (error) {
      if (reserved) await saveHint(root, projectId, null).catch(() => undefined);
      if (creating) {
        if (
          addedRules &&
          (await NodeFSP.readFile(rules, "utf8").catch(() => null)) === inboxGuidance
        )
          await NodeFSP.unlink(rules).catch(() => undefined);
        await NodeFSP.rmdir(location).catch(() => undefined);
      }
      throw error;
    }
    return await status(root, folder);
  } finally {
    changing.delete(root);
  }
}
