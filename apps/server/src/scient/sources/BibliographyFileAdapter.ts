// @effect-diagnostics nodeBuiltinImport:off -- This owned Promise-based Sources adapter reads bounded reference files from the project filesystem boundary.
import {
  nestedLocation,
  readNestedLibraries,
  libraryDocumentsRoot,
} from "@scientfactory/scient-sources/project-files";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  bibliographyExportItems,
  detectBibliographyFormat,
  exportBibliographyFile,
  parseBibliography,
  planBibliographyImport,
  withLinkedFileReport,
  BIBLIOGRAPHY_FILE_EXTENSIONS,
  BIBLIOGRAPHY_FILE_MAX_BYTES,
  type BibliographyFormat,
  type BibliographyImportPlan,
  type BibliographyImportReport,
} from "@scientfactory/scient-sources/bibliography";
import {
  normalizePersistentIdentifier,
  scientCreatorRoleIncomplete,
  SCIENT_SOURCE_IMPORT_ITEM_LIMIT,
  type ScientSourceActor,
  type ScientSourceCandidate,
  type ScientSourceCreator,
  type ScientSourceImportOperation,
  type ScientSourceRecord,
  type ScientSourceVerification,
} from "@scientfactory/scient-sources";
import {
  canonicalizeScientSourceRoot,
  createSourceImportOperation,
  listScientSourceRecords,
  readScientSourceIntakeExclusions,
  readScientSourceStagedFileImport,
  readSourceImportOperation,
  removeScientSourceStagedFileImport,
  scientSourceIdFor,
  writeScientSourceStagedFileImport,
  SCIENT_SOURCE_LINKED_PDF_LIMIT,
} from "@scientfactory/scient-sources/store";
import { resolveScientProjectFile } from "@scientfactory/scient-sources/project-files";
import {
  isScientLibraryLocation,
  readScientLibraryManifest,
  type ScientSourceStoreLocation,
} from "@scientfactory/scient-sources/library-root";
import {
  bindLibraryImportKeys,
  libraryImportPinInstance,
  syncLibraryImportBibliography,
} from "./LibraryImportPins.ts";
import { titlesAgree, type ResolveSourceIdentifier } from "./SourceIdentifierResolver.ts";
import { canonicalScientSourceLocation, scientSourceStoreKey } from "./SourcesBackend.ts";

export interface BibliographyFileImportResult {
  readonly operation: ScientSourceImportOperation | null;
  readonly report: BibliographyImportReport;
}

/** Adapter errors are written for people; filesystem errors can carry host paths and are replaced. */
export function bibliographyFileErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const code = "code" in error ? error.code : undefined;
  if (code === "ENOENT") return "The file was not found in this project.";
  if (code !== undefined) return fallback;
  return error.message;
}

const FORMAT_HELP = "Use a BibTeX (.bib), RIS (.ris), CSL-JSON (.json) or EndNote XML (.xml) file.";

function fileImportSourceKey(identity: string): string {
  return `file_${NodeCrypto.createHash("sha256").update(identity).digest("hex").slice(0, 40)}`;
}

function decodeText(bytes: Uint8Array): string {
  if (bytes.byteLength > BIBLIOGRAPHY_FILE_MAX_BYTES) {
    throw new Error("This reference file is larger than 32 MB. Split it and import the parts.");
  }
  const utf8 = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  // Older EndNote and Windows exports are often Windows-1252, not UTF-8.
  return utf8.includes("�") ? new TextDecoder("windows-1252").decode(bytes) : utf8;
}

export async function readBibliographyFile(filePath: string): Promise<string> {
  const stats = await NodeFSP.stat(filePath);
  if (stats.size > BIBLIOGRAPHY_FILE_MAX_BYTES) {
    throw new Error("This reference file is larger than 32 MB. Split it and import the parts.");
  }
  return decodeText(await NodeFSP.readFile(filePath));
}

/**
 * The folder of an uploaded reference file, when the client named the path it came
 * from on this computer and that file holds exactly the uploaded bytes.
 */
export async function verifiedUploadFolder(
  sourcePath: string | undefined,
  uploadedPath: string,
): Promise<string | undefined> {
  if (!sourcePath || !NodePath.isAbsolute(sourcePath)) return undefined;
  const [claimed, uploaded] = await Promise.all([
    NodeFSP.stat(sourcePath).catch(() => null),
    NodeFSP.stat(uploadedPath),
  ]);
  if (
    !claimed?.isFile() ||
    claimed.size !== uploaded.size ||
    claimed.size > BIBLIOGRAPHY_FILE_MAX_BYTES
  ) {
    return undefined;
  }
  const [claimedBytes, uploadedBytes] = await Promise.all([
    NodeFSP.readFile(sourcePath).catch(() => null),
    NodeFSP.readFile(uploadedPath),
  ]);
  return claimedBytes?.equals(uploadedBytes) ? NodePath.dirname(sourcePath) : undefined;
}

const REFERENCE_FILE_EXTENSIONS = [".bib", ".bibtex", ".biblatex", ".ris", ".json", ".xml", ".txt"];

/** A project reference file; Library storage and the rest of `.scient` are refused. */
export async function resolveProjectBibliographyFile(root: string, relativePath: string) {
  return resolveScientProjectFile(root, relativePath, {
    extensions: REFERENCE_FILE_EXTENSIONS,
    description: "reference file",
  });
}

function insideFolder(folder: string, path: string): boolean {
  const relative = NodePath.relative(folder, path);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(relative)
  );
}

interface LinkedPdf {
  readonly path: string;
  readonly fileName: string;
}

const LINKED_FILE_REASONS = {
  web: "a web link",
  missing: "not found",
  outside: "outside the project and the reference file's folder",
  outsideProject: "outside the project",
  scient: "in Scient's own folder",
  notPdf: "not a PDF",
  tooMany: `more than ${SCIENT_SOURCE_LINKED_PDF_LIMIT} PDFs for one entry`,
} as const;

async function startsAsPdf(path: string): Promise<boolean> {
  const handle = await NodeFSP.open(path, "r");
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await handle.read(header, 0, 5, 0);
    return bytesRead === 5 && header.toString("ascii") === "%PDF-";
  } finally {
    await handle.close();
  }
}

/** EndNote names its PDFs relative to the `PDF` folder inside the library's `.Data` folder. */
async function endnoteInternalPdf(folder: string, rest: string): Promise<string | null> {
  const entries = await NodeFSP.readdir(folder, { withFileTypes: true }).catch(() => []);
  const parts = rest.split("/").filter(Boolean);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.toLowerCase().endsWith(".data")) continue;
    const candidate = NodePath.join(folder, entry.name, "PDF", ...parts);
    const found = await NodeFSP.lstat(candidate).catch(() => null);
    if (found) return candidate;
  }
  return null;
}

/**
 * Finds the PDF a reference file names for an entry. Only a PDF inside the project
 * (outside `.scient`) or inside the reference file's own folder is used; relative
 * paths start from that folder, else from the project.
 */
async function resolveLinkedPdf(
  link: string,
  bases: { readonly root: string; readonly folder: string | null },
): Promise<LinkedPdf | { readonly reason: string }> {
  const value = link.trim();
  if (/^https?:\/\//iu.test(value)) return { reason: LINKED_FILE_REASONS.web };
  const start = bases.folder ?? bases.root;
  let lexical: string | null;
  const internal = value.match(/^internal-pdf:\/\/(.+)$/iu)?.[1];
  if (internal) {
    lexical = await endnoteInternalPdf(start, safeDecodeUri(internal));
  } else if (/^file:/iu.test(value)) {
    lexical = fileUrlPath(value);
  } else {
    lexical = NodePath.isAbsolute(value)
      ? value
      : NodePath.resolve(start, ...value.split(/[\\/]/u).filter(Boolean));
  }
  const real = lexical ? await NodeFSP.realpath(lexical).catch(() => null) : null;
  if (!real) return { reason: LINKED_FILE_REASONS.missing };
  const inProject = insideFolder(bases.root, real);
  if (!inProject && !(bases.folder && insideFolder(bases.folder, real))) {
    return {
      reason: bases.folder ? LINKED_FILE_REASONS.outside : LINKED_FILE_REASONS.outsideProject,
    };
  }
  if (
    inProject &&
    NodePath.relative(bases.root, real)
      .split(NodePath.sep)
      .some((part) => part.toLowerCase() === ".scient")
  ) {
    return { reason: LINKED_FILE_REASONS.scient };
  }
  const stats = await NodeFSP.lstat(real).catch(() => null);
  if (!stats?.isFile()) return { reason: LINKED_FILE_REASONS.missing };
  if (!(await startsAsPdf(real).catch(() => false))) return { reason: LINKED_FILE_REASONS.notPdf };
  return { path: real, fileName: NodePath.basename(real) };
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function fileUrlPath(value: string): string | null {
  try {
    return NodeURL.fileURLToPath(value);
  } catch {
    return null;
  }
}

/** A filesystem root as "the file's folder" would admit every file on the volume. */
async function referenceFileFolder(folder: string | undefined): Promise<string | null> {
  if (!folder) return null;
  const real = await NodeFSP.realpath(folder).catch(() => null);
  return real && NodePath.parse(real).root !== real ? real : null;
}

async function resolveLinkedPdfs(
  root: string,
  sourceFolder: string | undefined,
  linkedFiles: BibliographyImportPlan["linkedFiles"],
) {
  const bases = { root, folder: await referenceFileFolder(sourceFolder) };
  const pdfs: Record<string, LinkedPdf[]> = {};
  const losses: { field: string; reason: string; label: string }[] = [];
  let pdfCount = 0;
  for (const entry of linkedFiles) {
    const found: LinkedPdf[] = [];
    for (const file of entry.files) {
      const resolved = await resolveLinkedPdf(file.path, bases);
      const reason =
        "reason" in resolved
          ? resolved.reason
          : found.length >= SCIENT_SOURCE_LINKED_PDF_LIMIT
            ? LINKED_FILE_REASONS.tooMany
            : null;
      if (reason) losses.push({ field: file.field, reason, label: entry.label });
      else if ("path" in resolved && !found.some((pdf) => pdf.path === resolved.path)) {
        found.push(resolved);
      }
    }
    if (found.length > 0) {
      pdfs[entry.sourceKey] = found;
      pdfCount += found.length;
    }
  }
  return { pdfs, pdfCount, losses };
}

/** The ID the store gives a source key, so entries imported before count as present. */
async function storeSourceIdFor(
  root: ScientSourceStoreLocation,
  existing: ReadonlyArray<ScientSourceRecord>,
): Promise<(sourceKey: string) => string> {
  if (isScientLibraryLocation(root)) {
    const { libraryId } = await readScientLibraryManifest(root.root);
    return (sourceKey) => scientSourceIdFor(libraryId, sourceKey);
  }
  // Every listed record belongs to this project, so any one carries its ID.
  const projectId = existing[0]?.projectId;
  return (sourceKey) => (projectId ? scientSourceIdFor(projectId, sourceKey) : sourceKey);
}

async function plan(
  root: ScientSourceStoreLocation,
  projectRoot: string,
  input: {
    readonly fileName: string;
    readonly text: string;
    readonly format?: BibliographyFormat;
    readonly sourceFolder?: string;
    readonly batchLimit?: number;
  },
) {
  const format = input.format ?? detectBibliographyFormat(input.fileName, input.text);
  if (!format) {
    throw new Error(`Scient could not tell what kind of reference file this is. ${FORMAT_HELP}`);
  }
  const existing = await listScientSourceRecords(root);
  const exclusions = await readScientSourceIntakeExclusions(root, existing);
  const planned = planBibliographyImport({
    parse: parseBibliography(input.text, format),
    existing,
    sourceKeyFor: fileImportSourceKey,
    sourceIdFor: await storeSourceIdFor(root, existing),
    ...(exclusions ? { exclusions } : {}),
    limit: input.batchLimit ?? SCIENT_SOURCE_IMPORT_ITEM_LIMIT,
  });
  const linked = await resolveLinkedPdfs(projectRoot, input.sourceFolder, planned.linkedFiles);
  return {
    candidates: planned.candidates,
    report: withLinkedFileReport(planned.report, linked),
    pdfs: linked.pdfs,
    citationKeys: planned.citationKeys,
    presentPastBatch: planned.presentPastBatch,
  };
}

/**
 * Reads a reference file into candidates, stages the next batch (new works and works the Library
 * has, so the import adds those to the project under the file's keys) and starts the ordinary
 * durable import operation for them. Replaying the same operation ID returns that operation.
 */
export async function beginBibliographyFileImport(input: {
  readonly root: ScientSourceStoreLocation;
  /** The project linked PDFs may come from; a project store's own root when omitted. */
  readonly projectRoot?: string;
  /** Library stores: the project the file's sources, new or already present, are pinned in. */
  readonly pinInto?: string;
  readonly operationId: string;
  readonly fileName: string;
  readonly text: string;
  readonly format?: BibliographyFormat;
  /** The folder the reference file came from on this computer; PDFs it names inside it are attached. */
  readonly sourceFolder?: string;
  readonly actor: ScientSourceActor;
  /** Tests only: entries per import, below the store's limit. */
  readonly batchLimit?: number;
}): Promise<BibliographyFileImportResult> {
  const root = await canonicalScientSourceLocation(input.root);
  const projectRoot = input.projectRoot ?? (isScientLibraryLocation(root) ? null : root);
  if (projectRoot === null) throw new Error("A library import needs the project it came from.");
  const existingOperation = await readSourceImportOperation(root, input.operationId);
  if (existingOperation) {
    if (existingOperation.adapter !== "file") {
      throw new Error("This operation ID already belongs to another import.");
    }
    const staged = await readScientSourceStagedFileImport(root, input.operationId);
    return {
      operation: existingOperation,
      report: staged?.report ?? (await plan(root, projectRoot, input)).report,
    };
  }
  const { candidates, report, pdfs, citationKeys, presentPastBatch } = await plan(
    root,
    projectRoot,
    input,
  );
  const pin =
    input.pinInto && isScientLibraryLocation(root)
      ? { library: root, instanceId: await libraryImportPinInstance(root, input.pinInto) }
      : null;
  // Works past the batch never become operation items, so their keys are bound here.
  if (pin && presentPastBatch.length > 0) {
    for (const present of presentPastBatch) {
      await bindLibraryImportKeys({ ...pin, ...present, actor: input.actor });
    }
    if (candidates.length === 0) {
      await syncLibraryImportBibliography({ ...pin, actor: input.actor }).catch(() => undefined);
    }
  }
  if (candidates.length === 0) return { operation: null, report };
  await writeScientSourceStagedFileImport(root, {
    formatVersion: 1,
    operationId: input.operationId,
    fileName: NodePath.basename(input.fileName),
    report,
    candidates: [...candidates],
    ...(Object.keys(pdfs).length > 0 ? { pdfs } : {}),
    ...(Object.keys(citationKeys).length > 0
      ? {
          citationKeys: Object.fromEntries(
            Object.entries(citationKeys).map(([sourceKey, keys]) => [sourceKey, [...keys]]),
          ),
        }
      : {}),
  });
  try {
    const operation = await createSourceImportOperation({
      root,
      operationId: input.operationId,
      adapter: "file",
      intake: "file",
      actor: input.actor,
      itemKeys: candidates.map((candidate) => candidate.sourceKey),
      ...(pin ? { pinInstanceId: pin.instanceId } : {}),
    });
    return { operation, report };
  } catch (error) {
    await removeScientSourceStagedFileImport(root, input.operationId);
    throw error;
  }
}

let cachedStage: {
  readonly key: string;
  readonly candidates: ReadonlyMap<string, ScientSourceCandidate>;
  readonly pdfs: Readonly<Record<string, ReadonlyArray<LinkedPdf>>>;
  readonly citationKeys: Readonly<Record<string, ReadonlyArray<string>>>;
} | null = null;

/**
 * The staged candidate for one operation item, with its linked PDFs and every key the file cites
 * its work by; the parsed stage is reused across items.
 */
export async function getBibliographyFileImportMaterial(
  root: ScientSourceStoreLocation,
  operationId: string,
  itemKey: string,
): Promise<{
  readonly candidate: ScientSourceCandidate;
  readonly pdfs: ReadonlyArray<LinkedPdf>;
  readonly citationKeys: ReadonlyArray<string>;
}> {
  const key = `${scientSourceStoreKey(root)}\0${operationId}`;
  if (cachedStage?.key !== key) {
    const staged = await readScientSourceStagedFileImport(root, operationId);
    if (!staged) throw new Error("The reference file for this import is no longer staged.");
    cachedStage = {
      key,
      candidates: new Map(staged.candidates.map((candidate) => [candidate.sourceKey, candidate])),
      pdfs: staged.pdfs ?? {},
      citationKeys: staged.citationKeys ?? {},
    };
  }
  const candidate = cachedStage.candidates.get(itemKey);
  if (!candidate) throw new Error("This entry is not part of the staged reference file.");
  // A linked PDF is used only where it was found at staging, never through a path swapped in since.
  const pdfs: LinkedPdf[] = [];
  for (const pdf of cachedStage.pdfs[itemKey] ?? []) {
    if ((await NodeFSP.realpath(pdf.path).catch(() => null)) === pdf.path) pdfs.push(pdf);
  }
  return { candidate, pdfs, citationKeys: cachedStage.citationKeys[itemKey] ?? [] };
}

/** A name's letters alone, without case or accents, for comparing a file's name with a registry's. */
const nameLetters = (value: string | null) =>
  (value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}]+/gu, "");

/** The registry names the same person: the family name, and the given name or its initial. */
function samePerson(given: ScientSourceCreator, registry: ScientSourceCreator): boolean {
  if (given.literalName || registry.literalName) {
    return (
      nameLetters(given.literalName ?? given.familyName) ===
      nameLetters(registry.literalName ?? registry.familyName)
    );
  }
  if (nameLetters(given.familyName) !== nameLetters(registry.familyName)) return false;
  const [mine, theirs] = [nameLetters(given.givenName), nameLetters(registry.givenName)];
  return !mine || !theirs || mine[0] === theirs[0];
}

/**
 * Fills in an author list the file ended with "and others" from the DOI's registry record, when
 * that record is the same work (same DOI, a title that agrees) and begins with the authors the
 * file names. Only the authors change; anything else in the entry stays as the file gave it.
 * Null when the entry's list is not marked short.
 */
export async function completeFileAuthorList(
  candidate: ScientSourceCandidate,
  resolve: ResolveSourceIdentifier | undefined,
): Promise<{
  readonly candidate: ScientSourceCandidate;
  readonly authorList: "completed" | "incomplete";
} | null> {
  if (!scientCreatorRoleIncomplete(candidate.incompleteCreatorRoles, "author")) return null;
  const kept = { candidate, authorList: "incomplete" as const };
  const doi = candidate.identifiers.find((identifier) => identifier.scheme === "doi");
  if (!doi || !resolve) return kept;
  const resolution = await resolve([doi]).catch(() => null);
  if (
    resolution?.status !== "found" ||
    resolution.identifier.scheme !== "doi" ||
    normalizePersistentIdentifier("doi", resolution.identifier.value) !==
      normalizePersistentIdentifier("doi", doi.value) ||
    (candidate.title !== null &&
      resolution.metadata.title !== null &&
      !titlesAgree(candidate.title, resolution.metadata.title))
  ) {
    return kept;
  }
  const named = candidate.creators.filter((creator) => creator.creatorType === "author");
  const registry = resolution.metadata.creators.filter(
    (creator) => creator.creatorType === "author",
  );
  if (
    registry.length <= named.length ||
    !named.every((creator, index) => samePerson(creator, registry[index]!))
  ) {
    return kept;
  }
  const firstAuthor = candidate.creators.findIndex((creator) => creator.creatorType === "author");
  const others = candidate.creators.filter((creator) => creator.creatorType !== "author");
  return {
    authorList: "completed",
    candidate: {
      ...candidate,
      creators: [...others.slice(0, firstAuthor), ...registry, ...others.slice(firstAuthor)],
      incompleteCreatorRoles: (candidate.incompleteCreatorRoles ?? []).filter(
        (role) => role.toLowerCase() !== "author",
      ),
      fieldProvenance: [
        ...candidate.fieldProvenance.filter((entry) => entry.field !== "creators"),
        {
          field: "creators",
          origin: "doi",
          sourceField: "author",
          sourceIdentifier: resolution.identifier,
          retrievedAt: resolution.retrievedAt,
        },
      ],
    },
  };
}

export async function discardBibliographyFileImport(
  root: ScientSourceStoreLocation,
  operationId: string,
) {
  if (cachedStage?.key === `${scientSourceStoreKey(root)}\0${operationId}`) cachedStage = null;
  await removeScientSourceStagedFileImport(root, operationId);
}

const VERIFYING_SCHEMES = ["doi", "pmid"] as const;

/** A file's identifiers are recorded as given; the Library has not checked them yet. */
export function fileImportVerification(candidate: ScientSourceCandidate): ScientSourceVerification {
  for (const scheme of VERIFYING_SCHEMES) {
    const identifier = candidate.identifiers.find((entry) => entry.scheme === scheme);
    if (identifier) return { state: "unchecked", identifier };
  }
  return { state: "unverified" };
}

export async function exportBibliography(input: {
  readonly root: string;
  readonly format: BibliographyFormat;
  readonly sourceIds?: ReadonlyArray<string>;
  readonly includeNotes?: boolean;
  /** The records to export from, under the keys to write; the project store's when absent. */
  readonly records?: ReadonlyArray<ScientSourceRecord>;
}) {
  const records = input.records ?? (await listScientSourceRecords(input.root));
  const wanted = input.sourceIds ? new Set(input.sourceIds) : null;
  const selected = wanted ? records.filter((record) => wanted.has(record.sourceId)) : records;
  const missing = wanted
    ? [...wanted].filter((sourceId) => !selected.some((record) => record.sourceId === sourceId))
    : [];
  const ordered = selected.toSorted((left, right) =>
    (left.citationKey ?? left.sourceId).localeCompare(right.citationKey ?? right.sourceId),
  );
  const { content, notKept } = exportBibliographyFile(
    bibliographyExportItems(ordered),
    input.format,
    { includeNotes: input.includeNotes ?? false },
  );
  return {
    format: input.format,
    fileName: `references${BIBLIOGRAPHY_FILE_EXTENSIONS[input.format]}`,
    content,
    sourceCount: ordered.length,
    missingSourceIds: missing,
    notKept,
  };
}

/** Written only by the managed bibliography service. */
const MANAGED_BIBLIOGRAPHY_PATHS = new Set(["references.bib", "references.json"]);

/** Default macOS and Windows volumes treat names that differ only in case as one file. */
export function caseInsensitiveFileSystem(platform: NodeJS.Platform): boolean {
  return platform === "darwin" || platform === "win32";
}

function protectedExportPathError(relativePath: string, caseInsensitive: boolean): string | null {
  const path = caseInsensitive ? relativePath.toLowerCase() : relativePath;
  if (path === ".scient" || path.startsWith(".scient/")) {
    return "The export path must stay inside the project, outside .scient.";
  }
  if (MANAGED_BIBLIOGRAPHY_PATHS.has(path)) {
    return "references.bib and references.json are kept up to date from the Library by Scient. Choose another file name.";
  }
  return null;
}

/**
 * Writes an export inside the project, never into Library storage, replacing
 * an existing file only when asked. The write is atomic. Protected paths are
 * checked on the requested spelling and again after resolving the folder, so
 * a symlinked folder cannot reach them.
 */
export async function writeProjectBibliographyFile(input: {
  readonly root: string;
  readonly relativePath: string;
  readonly content: string;
  readonly overwrite: boolean;
  readonly caseInsensitive: boolean;
}): Promise<{ readonly outcome: "written" | "exists"; readonly relativePath: string }> {
  const requested = input.relativePath.trim();
  if (
    !requested ||
    requested.includes("\0") ||
    requested.includes("\\") ||
    NodePath.posix.isAbsolute(requested) ||
    NodePath.win32.isAbsolute(requested)
  ) {
    throw new Error("The export path must be a relative project path.");
  }
  const storage = await canonicalizeScientSourceRoot(input.root);
  const owner = nestedLocation(storage)?.owner ?? storage;
  const canonicalRoot = (await libraryDocumentsRoot(storage, "export")) ?? owner;
  const normalized = NodePath.posix.normalize(requested);
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error("The export path must stay inside the project, outside .scient.");
  }
  const requestedError = protectedExportPathError(normalized, input.caseInsensitive);
  if (requestedError) throw new Error(requestedError);
  const target = NodePath.join(canonicalRoot, ...normalized.split("/"));
  const directory = await NodeFSP.realpath(NodePath.dirname(target));
  const finalPath = NodePath.join(directory, NodePath.basename(target));
  if (MANAGED_BIBLIOGRAPHY_PATHS.has(NodePath.basename(finalPath).toLowerCase())) {
    for (const library of await readNestedLibraries(owner)) {
      if (
        library.folder &&
        library.bibliography &&
        NodePath.join(owner, library.folder).normalize().toLowerCase() ===
          directory.normalize().toLowerCase()
      )
        throw new Error("This bibliography is managed by a sublibrary.");
    }
  }
  const relative = NodePath.relative(canonicalRoot, finalPath);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${NodePath.sep}`) ||
    NodePath.isAbsolute(relative)
  ) {
    throw new Error("The export path must stay inside the project.");
  }
  const resolvedError = protectedExportPathError(
    relative.split(NodePath.sep).join("/"),
    input.caseInsensitive,
  );
  if (resolvedError) throw new Error(resolvedError);
  const existing = await NodeFSP.lstat(finalPath).catch(() => null);
  if (existing && (!existing.isFile() || existing.isSymbolicLink())) {
    throw new Error("The export path is not a regular file.");
  }
  if (existing && !input.overwrite) return { outcome: "exists", relativePath: normalized };
  const temporary = `${finalPath}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(temporary, input.content, { encoding: "utf8", flag: "wx" });
    await NodeFSP.rename(temporary, finalPath);
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
  return { outcome: "written", relativePath: normalized };
}
