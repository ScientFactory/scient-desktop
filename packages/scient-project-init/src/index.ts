// @effect-diagnostics nodeBuiltinImport:off -- This package is the filesystem boundary for project setup.
// @effect-diagnostics globalDate:off -- Project manifests record interoperable ISO timestamps.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  inboxGuidance,
  isStartingPoint,
  renderAgentsTemplate,
  renderProgressTemplate,
  renderProjectTemplate,
  starterFolders,
  starterGuides,
  type StartingPoint,
} from "./templates.ts";

export const SCIENT_INBOX_MARKER = ".scient-inbox";
export const SCIENT_PROJECT_FILE = "PROJECT.md";
export const SCIENT_AGENTS_FILE = "AGENTS.md";
export const SCIENT_PROGRESS_FILE = "PROGRESS.md";
/** Created by agents through the project-memory skill when needed, never by setup. */
export const SCIENT_MEMORY_FILES = ["MEMORY.md", "LESSONS.md"] as const;
export const SCIENT_IDENTITY_FILE = ".scient/project.json";
export const SCIENT_TRANSACTION_FILE = ".scient/project-init.json";
export const SCIENT_PREVIOUS_TRANSACTION_FILE = ".scient/init-transaction.json";

const PROJECT_SCHEMA_VERSION = 1;
const TRANSACTION_SCHEMA_VERSION = 1;
const MAX_IDENTITY_BYTES = 64 * 1024;
const MAX_TRANSACTION_BYTES = 1024 * 1024;
const MAX_GENERATED_FILE_BYTES = 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const initializationByRequest = new Map<string, Promise<ScientProjectInitializationResult>>();
const initializationByRoot = new Map<string, Promise<ScientProjectInitializationResult>>();

export type ScientProjectState = "ordinary" | "initialized" | "recoverable" | "conflicting";

export interface ScientProjectIssue {
  readonly path: string;
  readonly message: string;
}

export interface ScientProjectInspection {
  readonly root: string;
  readonly state: ScientProjectState;
  readonly canInitialize: boolean;
  readonly issues: ReadonlyArray<ScientProjectIssue>;
  readonly existingFiles: ReadonlyArray<string>;
}

export interface ScientProjectInitializationResult extends ScientProjectInspection {
  readonly created: ReadonlyArray<string>;
  readonly preserved: ReadonlyArray<string>;
}

export interface ScientProjectIdentity {
  readonly projectId: string;
  readonly formatVersion: 1;
  /** A lookup hint only. The marker travels with a renamed folder. */
  readonly inboxFolder?: string;
  readonly createdAt: string;
}

interface TransactionFileEntry {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
}

interface ProjectInitializationTransaction {
  readonly schemaVersion: 1;
  readonly operationId: string;
  readonly createdAt: string;
  readonly title: string;
  readonly identity: ScientProjectIdentity;
  readonly startingPoint?: StartingPoint;
  readonly files: ReadonlyArray<TransactionFileEntry>;
}

function sha256(content: string): string {
  return NodeCrypto.createHash("sha256").update(content).digest("hex");
}

function stableJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function projectTitle(root: string, requestedTitle?: string): string {
  const requested = requestedTitle?.trim();
  if (requested) return requested;
  return NodePath.basename(root.replace(/[\\/]+$/u, "")) || "Untitled project";
}

type KnownPathSnapshot =
  | { readonly kind: "missing" }
  | { readonly kind: "file"; readonly size: number }
  | { readonly kind: "directory" }
  | { readonly kind: "symlink" }
  | { readonly kind: "other" };

async function snapshotPath(filePath: string): Promise<KnownPathSnapshot> {
  try {
    const value = await NodeFSP.lstat(filePath);
    if (value.isSymbolicLink()) return { kind: "symlink" };
    if (value.isFile()) return { kind: "file", size: value.size };
    if (value.isDirectory()) return { kind: "directory" };
    return { kind: "other" };
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return { kind: "missing" };
    throw error;
  }
}

async function readBoundedFile(filePath: string, maximumBytes: number): Promise<string> {
  const snapshot = await snapshotPath(filePath);
  if (snapshot.kind !== "file") {
    throw new Error(`${NodePath.basename(filePath)} is not a regular file.`);
  }
  if (snapshot.size > maximumBytes) {
    throw new Error(`${NodePath.basename(filePath)} exceeds the safe setup size limit.`);
  }
  return NodeFSP.readFile(filePath, "utf8");
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

function parseIdentity(content: string): ScientProjectIdentity | null {
  try {
    const value: unknown = JSON.parse(content);
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as Record<string, unknown>;
    if (
      candidate.formatVersion !== PROJECT_SCHEMA_VERSION ||
      typeof candidate.projectId !== "string" ||
      !UUID_PATTERN.test(candidate.projectId) ||
      typeof candidate.createdAt !== "string" ||
      !Number.isFinite(Date.parse(candidate.createdAt))
    ) {
      return null;
    }
    return candidate as unknown as ScientProjectIdentity;
  } catch {
    return null;
  }
}

function inboxName(title: string) {
  const safe = Array.from(title)
    .filter((c) => c.charCodeAt(0) >= 32 && !/[<>:"/\\|?*]/u.test(c))
    .slice(0, 48)
    .join("")
    .trim()
    .replace(/[. ]+$/u, "");
  return `Inbox - ${safe || "Project"}`;
}

export { inboxGuidance };

export async function availableInbox(root: string, title: string) {
  const base = inboxName(title);
  let name = base;
  for (let index = 2; (await snapshotPath(NodePath.join(root, name))).kind !== "missing"; index++) {
    if (index > 10000) throw new Error("No available Inbox name. Choose an existing folder.");
    name = `${base} (${index})`;
  }
  return name;
}

function setupFolders(starter?: StartingPoint, inbox?: string) {
  return [...starterFolders(starter), ...(inbox ? [inbox] : [])];
}

function parseTransaction(content: string): ProjectInitializationTransaction | null {
  try {
    const value: unknown = JSON.parse(content);
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as Record<string, unknown>;
    if (
      candidate.schemaVersion !== TRANSACTION_SCHEMA_VERSION ||
      typeof candidate.operationId !== "string" ||
      !UUID_PATTERN.test(candidate.operationId) ||
      typeof candidate.createdAt !== "string" ||
      !Number.isFinite(Date.parse(candidate.createdAt)) ||
      typeof candidate.title !== "string" ||
      candidate.title.trim().length === 0 ||
      !parseIdentity(stableJson(candidate.identity)) ||
      (candidate.startingPoint !== undefined && !isStartingPoint(candidate.startingPoint)) ||
      !Array.isArray(candidate.files)
    ) {
      return null;
    }
    const inbox = (candidate.identity as ScientProjectIdentity).inboxFolder;
    const allowed = new Set([
      SCIENT_PROJECT_FILE,
      SCIENT_AGENTS_FILE,
      SCIENT_PROGRESS_FILE,
      ...starterGuides(candidate.startingPoint as StartingPoint | undefined).map(
        (guide) => guide.path,
      ),
    ]);
    if (inbox !== undefined) {
      const base = inboxName(candidate.title);
      if (
        typeof inbox !== "string" ||
        !inbox.startsWith(base) ||
        !/^(?: \([0-9]+\))?$/u.test(inbox.slice(base.length))
      )
        return null;
      allowed.add(`${inbox}/${SCIENT_AGENTS_FILE}`);
      allowed.add(`${inbox}/${SCIENT_INBOX_MARKER}`);
    }
    const paths = new Set<string>();
    for (const entry of candidate.files) {
      if (typeof entry !== "object" || entry === null) return null;
      const file = entry as Record<string, unknown>;
      if (
        typeof file.path !== "string" ||
        !allowed.has(file.path) ||
        typeof file.content !== "string" ||
        typeof file.sha256 !== "string" ||
        file.sha256 !== sha256(file.content) ||
        paths.has(file.path)
      ) {
        return null;
      }
      paths.add(file.path);
    }
    return candidate as unknown as ProjectInitializationTransaction;
  } catch {
    return null;
  }
}

/** The folder a path names, with `~` expanded, before anything on disk is read. */
function requestedRoot(root: string): string {
  const trimmedRoot = root.trim();
  const expandedRoot =
    trimmedRoot === "~"
      ? NodeOS.homedir()
      : trimmedRoot.startsWith("~/") || trimmedRoot.startsWith("~\\")
        ? NodePath.join(NodeOS.homedir(), trimmedRoot.slice(2))
        : trimmedRoot;
  return NodePath.resolve(expandedRoot);
}

async function validateRoot(root: string, createIfMissing: boolean): Promise<string> {
  if (root.trim().length === 0) throw new Error("Enter a project folder path.");
  const normalized = requestedRoot(root);
  if (createIfMissing) await NodeFSP.mkdir(normalized, { recursive: true });
  let rootStat;
  try {
    rootStat = await NodeFSP.stat(normalized);
  } catch (error) {
    if (!createIfMissing && isNodeError(error, "ENOENT")) return normalized;
    throw error;
  }
  if (!rootStat.isDirectory()) throw new Error("The project path is not a directory.");
  return await NodeFSP.realpath(normalized);
}

async function inspectResolvedRoot(
  root: string,
  requestedStarter?: StartingPoint,
): Promise<ScientProjectInspection> {
  const [projectFile, agentsFile, metadataDirectory] = await Promise.all([
    snapshotPath(NodePath.join(root, SCIENT_PROJECT_FILE)),
    snapshotPath(NodePath.join(root, SCIENT_AGENTS_FILE)),
    snapshotPath(NodePath.join(root, ".scient")),
  ]);
  const [identityFile, transactionFile, previousTransactionFile] =
    metadataDirectory.kind === "directory"
      ? await Promise.all([
          snapshotPath(NodePath.join(root, SCIENT_IDENTITY_FILE)),
          snapshotPath(NodePath.join(root, SCIENT_TRANSACTION_FILE)),
          snapshotPath(NodePath.join(root, SCIENT_PREVIOUS_TRANSACTION_FILE)),
        ])
      : ([{ kind: "missing" }, { kind: "missing" }, { kind: "missing" }] as const);
  const knownPaths = [
    [SCIENT_PROJECT_FILE, projectFile],
    [SCIENT_AGENTS_FILE, agentsFile],
    [SCIENT_IDENTITY_FILE, identityFile],
    [SCIENT_TRANSACTION_FILE, transactionFile],
    [SCIENT_PREVIOUS_TRANSACTION_FILE, previousTransactionFile],
  ] as const;
  const existingFiles: string[] = knownPaths
    .filter(([, snapshot]) => snapshot.kind !== "missing")
    .map(([relativePath]) => relativePath);
  const issues: ScientProjectIssue[] = [];
  let identity: ScientProjectIdentity | null = null;
  let identityContents: string | null = null;
  let transaction: ProjectInitializationTransaction | null = null;

  if (metadataDirectory.kind !== "missing" && metadataDirectory.kind !== "directory") {
    issues.push({
      path: ".scient",
      message: "The Scient metadata path is not a real directory and will not be modified.",
    });
  }

  for (const [relativePath, snapshot] of knownPaths) {
    if (snapshot.kind !== "missing" && snapshot.kind !== "file") {
      issues.push({
        path: relativePath,
        message: "This setup path is not a regular file and will not be modified.",
      });
    }
  }

  if (identityFile.kind === "file") {
    try {
      identityContents = await readBoundedFile(
        NodePath.join(root, SCIENT_IDENTITY_FILE),
        MAX_IDENTITY_BYTES,
      );
      identity = parseIdentity(identityContents);
    } catch {
      identity = null;
    }
    if (identity === null) {
      issues.push({
        path: SCIENT_IDENTITY_FILE,
        message: "The existing Scient project identity is not valid and will not be replaced.",
      });
    }
  }

  if (transactionFile.kind === "file") {
    try {
      transaction = parseTransaction(
        await readBoundedFile(NodePath.join(root, SCIENT_TRANSACTION_FILE), MAX_TRANSACTION_BYTES),
      );
    } catch {
      transaction = null;
    }
    if (transaction === null) {
      issues.push({
        path: SCIENT_TRANSACTION_FILE,
        message: "The interrupted setup record is not valid and cannot be resumed automatically.",
      });
    }
  }

  if (previousTransactionFile.kind === "file") {
    issues.push({
      path: SCIENT_PREVIOUS_TRANSACTION_FILE,
      message:
        "An unfinished setup from the previous Scient app must be recovered or rolled back there before this app writes project files.",
    });
  }

  // Only a new setup can choose a starter. Older pending records have no starter.
  const starterFolderKinds = new Map<string, KnownPathSnapshot["kind"]>();
  if (transaction || !identity) {
    const starter = transaction ? transaction.startingPoint : requestedStarter;
    for (const folder of setupFolders(starter, transaction?.identity.inboxFolder)) {
      const { kind } = await snapshotPath(NodePath.join(root, folder));
      starterFolderKinds.set(folder, kind);
      if (kind !== "missing" && kind !== "directory") {
        issues.push({ path: folder, message: "A file or link is in the way of a starter folder." });
      }
    }
  }

  // Files added after the first setup format. Initialized projects and pending records never owned
  // them, so only a new setup inspects them; a pending record's own files are checked below.
  if (!transaction && !identity) {
    const addedPaths = [
      SCIENT_PROGRESS_FILE,
      ...starterGuides(requestedStarter)
        .map(({ path }) => path)
        .filter((path) => starterFolderKinds.get(path.split("/")[0]!) === "directory"),
    ];
    for (const relativePath of addedPaths) {
      const { kind } = await snapshotPath(NodePath.join(root, relativePath));
      if (kind === "missing") continue;
      existingFiles.push(relativePath);
      if (kind !== "file") {
        issues.push({
          path: relativePath,
          message: "This setup path is not a regular file and will not be modified.",
        });
      }
    }
  }

  if (transaction && issues.length === 0) {
    for (const file of transaction.files) {
      const currentPath = NodePath.join(root, file.path);
      const currentSnapshot = await snapshotPath(currentPath);
      if (currentSnapshot.kind === "missing") continue;
      let matches = false;
      if (currentSnapshot.kind === "file" && currentSnapshot.size <= MAX_GENERATED_FILE_BYTES) {
        matches =
          sha256(await readBoundedFile(currentPath, MAX_GENERATED_FILE_BYTES)) === file.sha256;
      }
      if (!matches) {
        issues.push({
          path: file.path,
          message:
            "This file changed after setup began, so Scient will preserve it and stop recovery.",
        });
      }
    }
    if (identity && identityContents !== stableJson(transaction.identity)) {
      issues.push({
        path: SCIENT_IDENTITY_FILE,
        message: "The project identity does not exactly match the interrupted setup record.",
      });
    }
  }

  if (issues.length > 0) {
    return { root, state: "conflicting", canInitialize: false, issues, existingFiles };
  }
  if (transaction) {
    return { root, state: "recoverable", canInitialize: true, issues: [], existingFiles };
  }
  if (identity) {
    return { root, state: "initialized", canInitialize: false, issues: [], existingFiles };
  }
  return { root, state: "ordinary", canInitialize: true, issues: [], existingFiles };
}

export async function inspectScientProject(root: string): Promise<ScientProjectInspection> {
  return inspectResolvedRoot(await validateRoot(root, false));
}

export async function readScientProjectIdentity(root: string): Promise<ScientProjectIdentity> {
  const resolvedRoot = await validateRoot(root, false);
  const inspection = await inspectResolvedRoot(resolvedRoot);
  if (inspection.state !== "initialized") {
    throw new Error("This folder is not an initialized Scient project.");
  }
  const identity = parseIdentity(
    await readBoundedFile(NodePath.join(resolvedRoot, SCIENT_IDENTITY_FILE), MAX_IDENTITY_BYTES),
  );
  if (identity === null) {
    throw new Error("The Scient project identity is invalid.");
  }
  return identity;
}

async function writeMissingFile(
  filePath: string,
  content: string,
): Promise<"created" | "preserved"> {
  try {
    await NodeFSP.writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
    return "created";
  } catch (error) {
    if (!isNodeError(error, "EEXIST")) throw error;
    const current = await readBoundedFile(filePath, MAX_GENERATED_FILE_BYTES);
    if (current === content) return "preserved";
    throw new Error(
      `${NodePath.basename(filePath)} changed while the project was being initialized.`,
      {
        cause: error,
      },
    );
  }
}

async function initializeResolvedRoot(
  root: string,
  requestedTitle?: string,
  startingPoint?: StartingPoint,
): Promise<ScientProjectInitializationResult> {
  const initialInspection = await inspectResolvedRoot(root, startingPoint);
  if (initialInspection.state === "conflicting") {
    return { ...initialInspection, created: [], preserved: initialInspection.existingFiles };
  }
  if (initialInspection.state === "initialized") {
    return { ...initialInspection, created: [], preserved: initialInspection.existingFiles };
  }

  const metadataPath = NodePath.join(root, ".scient");
  try {
    await NodeFSP.mkdir(metadataPath);
  } catch (error) {
    if (!isNodeError(error, "EEXIST")) throw error;
  }
  const metadataSnapshot = await snapshotPath(metadataPath);
  if (
    metadataSnapshot.kind !== "directory" ||
    (await NodeFSP.realpath(metadataPath)) !== metadataPath
  ) {
    throw new Error("The Scient metadata path is not a safe project directory.");
  }
  const existingTransactionSnapshot = await snapshotPath(
    NodePath.join(root, SCIENT_TRANSACTION_FILE),
  );
  const existingTransaction =
    existingTransactionSnapshot.kind === "file"
      ? parseTransaction(
          await readBoundedFile(
            NodePath.join(root, SCIENT_TRANSACTION_FILE),
            MAX_TRANSACTION_BYTES,
          ),
        )
      : null;
  const title = existingTransaction?.title ?? projectTitle(root, requestedTitle);
  const now = new Date().toISOString();
  const identity: ScientProjectIdentity = existingTransaction?.identity ?? {
    projectId: NodeCrypto.randomUUID(),
    inboxFolder: await availableInbox(root, title),
    formatVersion: PROJECT_SCHEMA_VERSION,
    createdAt: now,
  };
  const candidateFiles = [
    { path: SCIENT_PROJECT_FILE, content: renderProjectTemplate(title, startingPoint) },
    { path: SCIENT_AGENTS_FILE, content: renderAgentsTemplate(startingPoint) },
    { path: SCIENT_PROGRESS_FILE, content: renderProgressTemplate(startingPoint) },
    ...starterGuides(startingPoint),
  ];
  if (identity.inboxFolder) {
    candidateFiles.push(
      { path: `${identity.inboxFolder}/${SCIENT_AGENTS_FILE}`, content: inboxGuidance },
      {
        path: `${identity.inboxFolder}/${SCIENT_INBOX_MARKER}`,
        content: `${identity.projectId}\n`,
      },
    );
  }
  const files: ReadonlyArray<TransactionFileEntry> =
    existingTransaction?.files ??
    candidateFiles
      .filter((file) => !initialInspection.existingFiles.includes(file.path))
      .map((file) => ({ ...file, sha256: sha256(file.content) }));
  const transaction: ProjectInitializationTransaction = existingTransaction ?? {
    schemaVersion: TRANSACTION_SCHEMA_VERSION,
    operationId: NodeCrypto.randomUUID(),
    createdAt: now,
    title,
    identity,
    ...(startingPoint && startingPoint !== "blank" ? { startingPoint } : {}),
    files,
  };
  const transactionContents = stableJson(transaction);
  if (!existingTransaction) {
    await NodeFSP.writeFile(NodePath.join(root, SCIENT_TRANSACTION_FILE), transactionContents, {
      encoding: "utf8",
      flag: "wx",
    });
  }

  // A resumed setup must use the original choice, even when Finish setup has no starter.
  for (const folder of setupFolders(transaction.startingPoint, transaction.identity.inboxFolder)) {
    const path = NodePath.join(root, folder);
    try {
      await NodeFSP.mkdir(path);
    } catch (error) {
      if (!isNodeError(error, "EEXIST") || (await snapshotPath(path)).kind !== "directory") {
        throw error;
      }
    }
  }

  const created: string[] = [];
  const preserved = initialInspection.existingFiles.filter(
    (file) => file !== SCIENT_TRANSACTION_FILE,
  );
  for (const file of transaction.files) {
    const outcome = await writeMissingFile(NodePath.join(root, file.path), file.content);
    (outcome === "created" ? created : preserved).push(file.path);
  }
  const identityOutcome = await writeMissingFile(
    NodePath.join(root, SCIENT_IDENTITY_FILE),
    stableJson(transaction.identity),
  );
  (identityOutcome === "created" ? created : preserved).push(SCIENT_IDENTITY_FILE);
  const currentTransactionContents = await readBoundedFile(
    NodePath.join(root, SCIENT_TRANSACTION_FILE),
    MAX_TRANSACTION_BYTES,
  );
  if (currentTransactionContents !== transactionContents) {
    throw new Error("The project setup record changed before completion and will be preserved.");
  }
  await NodeFSP.rm(NodePath.join(root, SCIENT_TRANSACTION_FILE));

  return {
    root,
    state: "initialized",
    canInitialize: false,
    issues: [],
    existingFiles: [...new Set([...preserved, ...created])],
    created,
    preserved: [...new Set(preserved)],
  };
}

/**
 * Calls for one folder share one setup. The path is claimed before the folder is checked, since a
 * second call that waited for the check could start after the first had finished.
 */
export function initializeScientProject(input: {
  readonly root: string;
  readonly title?: string;
  readonly startingPoint?: StartingPoint;
}): Promise<ScientProjectInitializationResult> {
  const requested = requestedRoot(input.root);
  const running = initializationByRequest.get(requested);
  if (running) return running;
  const operation = validateRoot(input.root, true)
    .then((root) => {
      // Two paths for one folder, such as through a link, share it too.
      const sameFolder = initializationByRoot.get(root);
      if (sameFolder) return sameFolder;
      const setup = initializeResolvedRoot(root, input.title, input.startingPoint).finally(() => {
        initializationByRoot.delete(root);
      });
      initializationByRoot.set(root, setup);
      return setup;
    })
    .finally(() => {
      initializationByRequest.delete(requested);
    });
  initializationByRequest.set(requested, operation);
  return operation;
}
