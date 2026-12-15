// @effect-diagnostics nodeBuiltinImport:off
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
import type { WorkspaceEntryChange, WorkspaceInboxStatus } from "@t3tools/contracts";
import { workspaceEntryDisposition } from "./WorkspaceEntryPolicy.ts";

type Request = Extract<WorkspaceEntryChange, { _tag: "inbox" }>;
const metadata = new Set([
  SCIENT_AGENTS_FILE,
  SCIENT_INBOX_MARKER,
  ".DS_Store",
  "desktop.ini",
  "Thumbs.db",
]);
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
    !/[\\:\0]/u.test(folder) &&
    folder
      .split("/")
      .every(
        (part) =>
          part &&
          part !== "." &&
          part !== ".." &&
          !/[. ]$/u.test(part) &&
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

async function hint(root: string, projectId: string, original?: string) {
  const file = hintFile(root);
  const info = await stat(file);
  if (!info) return typeof original === "string" ? original : undefined;
  if (info.isFile() && info.size <= 32768) {
    const value = JSON.parse(await NodeFSP.readFile(file, "utf8")) as {
      projectId?: unknown;
      path?: unknown;
    } | null;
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
    count: items.filter((item) => !metadata.has(item)).length,
    suggestions: [],
  };
}

// A valid hint costs one marker check. Search more deeply only to recover a
// moved marker or suggest existing folders on an explicit request.
export async function inspectProjectInbox(
  root: string,
  suggest = false,
): Promise<WorkspaceInboxStatus> {
  const identity = await readScientProjectIdentity(root);
  const preferred = await hint(root, identity.projectId, identity.inboxFolder);
  if (preferred === null && !suggest) return { path: null, count: 0, suggestions: [] };
  if (
    preferred &&
    (await directory(root, preferred)) &&
    (await matches(root, preferred, identity.projectId))
  ) {
    return status(root, preferred);
  }
  const queue = [""];
  const suggestions: string[] = [];
  let checked = 0;
  for (const parent of queue) {
    const children = await NodeFSP.readdir(NodePath.join(root, parent), { withFileTypes: true });
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const folder = parent ? `${parent}/${child.name}` : child.name;
      if (!allowed(folder)) continue;
      if (++checked > 2048) {
        if (preferred)
          throw new Error(
            "Could not locate the previous Inbox. Restore its folder before adding another.",
          );
        return { path: null, count: 0, suggestions };
      }
      if (!(await directory(root, folder))) continue;
      if (preferred !== null && (await matches(root, folder, identity.projectId)))
        return status(root, folder);
      if (
        suggest &&
        /^_?(?:inbox|incoming)(?: - .+)?$/iu.test(child.name) &&
        !(await stat(NodePath.join(root, folder, SCIENT_INBOX_MARKER)))
      )
        suggestions.push(folder);
      if (preferred || (suggest && parent === "")) queue.push(folder);
    }
  }
  return { path: null, count: 0, suggestions: suggestions.sort() };
}

export async function manageProjectInbox(
  cwd: string,
  request: Pick<Request, "action" | "folder">,
): Promise<WorkspaceInboxStatus> {
  const root = await NodeFSP.realpath(cwd);
  if (request.action === "inspect") return inspectProjectInbox(root, true);
  if (changing.has(root)) throw new Error("An Inbox change is already in progress.");
  changing.add(root);
  try {
    const current = await inspectProjectInbox(root);
    const { projectId } = await readScientProjectIdentity(root);
    if (request.action === "remove") {
      if (!current.path || current.path !== request.folder)
        throw new Error("The Inbox changed. Refresh Files and try again.");
      const marker = NodePath.join(root, current.path, SCIENT_INBOX_MARKER);
      if (!(await matches(root, current.path, projectId)))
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
    const folder = creating ? await availableInbox(root, NodePath.basename(root)) : request.folder;
    if (!folder || !allowed(folder) || (!creating && !(await directory(root, folder))))
      throw new Error(
        "Choose an existing project folder outside managed folders and symbolic links.",
      );
    const location = NodePath.join(root, folder);
    if (creating) await NodeFSP.mkdir(location);
    const marker = NodePath.join(location, SCIENT_INBOX_MARKER);
    if (await stat(marker))
      throw new Error("This folder already contains an Inbox marker. It was left unchanged.");
    const rules = NodePath.join(location, SCIENT_AGENTS_FILE);
    const existing = await stat(rules);
    if (existing && !existing.isFile()) throw new Error("AGENTS.md must be a regular file.");
    // Reserve the designation before publishing a marker. Never rewrite project identity or user instructions.
    await saveHint(root, projectId, folder);
    try {
      if (!existing) await NodeFSP.writeFile(rules, inboxGuidance, { flag: "wx" });
      await NodeFSP.writeFile(marker, projectId + "\n", { flag: "wx" });
    } catch (error) {
      await saveHint(root, projectId, null);
      throw error;
    }
    return await status(root, folder);
  } finally {
    changing.delete(root);
  }
}
