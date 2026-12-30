// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date -- Write tokens and PDF hashes are content digests; sync state records ISO times like the store.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  editableMetadataFromRecord,
  normalizeScientSourceEditableMetadata,
  scientLibraryIdentityProblem,
  workLevelIdentifierKey,
  type ScientSourceCandidate,
  type ScientSourceActor,
  type ScientSourceExternalReference,
  type ScientSourceNotBrought,
  type ScientSourceRecord,
  type ScientSourceZoteroRefreshItem,
  type ScientSourceZoteroRefreshResult,
  type ScientSourceZoteroSendItem,
  type ScientSourceZoteroSync,
  type ZoteroConnection,
  zoteroGroupIdOfLibrary,
  zoteroGroupLibraryId,
} from "@scientfactory/scient-sources";
import {
  commitScientSourceZoteroSync,
  inspectScientSourcePdf,
  listScientSourceRecords,
  readScientSourceRecord,
  readScientSourceZoteroSync,
  sourceAttachmentAbsolutePath,
  writeScientSourceZoteroSync,
} from "@scientfactory/scient-sources/store";
import type { ScientSourceStoreLocation } from "@scientfactory/scient-sources/library-root";

import { makeKeyedLane } from "./keyedLanes.ts";
import {
  inspectZotero,
  listZoteroGroups,
  zoteroTransport,
  zoteroWebLibrary,
  type ZoteroAccess,
} from "./ZoteroConnections.ts";
import { bringZoteroAnnotations } from "./ZoteroAnnotations.ts";
import {
  addNotBrought,
  decodeZoteroRawItem,
  zoteroItemMaterial,
  zoteroNoteOriginals,
  type ZoteroItemMaterial,
  type ZoteroRawItem,
} from "./ZoteroItems.ts";
import {
  readZoteroAttachmentFiles,
  readZoteroChangesSince,
  readZoteroItemChildren,
  readZoteroItemMaterial,
  readZoteroLibraryVersion,
  readZoteroParents,
  zoteroItemFrom,
  type ZoteroTransport,
} from "./ZoteroLibraryReader.ts";
import { zoteroNotesMarkdown } from "./ZoteroNoteMarkdown.ts";
import {
  planZoteroRefresh,
  refreshedFieldProvenance,
  type ZoteroRefreshChoices,
} from "./ZoteroRefreshPlan.ts";
import type { ZoteroWebLibrary } from "./ZoteroWebAdapter.ts";
import {
  zoteroCreateFields,
  zoteroDataFromRecord,
  zoteroItemTypeFor,
  zoteroNoteHtml,
  zoteroPatchFor,
} from "./ZoteroWrite.ts";

const MAX_REFRESH_SOURCES = 500;
/** How many sources one request of a whole-Library refresh reads again from Zotero. */
const REFRESH_BATCH_SOURCES = 200;

/** The first link is the library most recently sent to or imported from. */
function zoteroReference(
  record: Pick<ScientSourceRecord, "externalReferences">,
): ScientSourceExternalReference | undefined {
  return record.externalReferences.find((reference) => reference.system === "zotero");
}

function sameZoteroLibrary(left: string, right: string, verifiedLocalOwner?: string): boolean {
  if (left === "0" || right === "0") {
    return (
      verifiedLocalOwner !== undefined &&
      verifiedLocalOwner !== "0" &&
      (left === "0" ? right === verifiedLocalOwner : left === verifiedLocalOwner)
    );
  }
  return left === right;
}

function legacyZoteroBaselineSha256(
  base: ScientSourceZoteroSync | null,
  record: ScientSourceRecord,
  itemKey: string,
): string | undefined {
  if (
    base?.libraryId !== "0" ||
    base.sourceId !== record.sourceId ||
    base.itemKey !== itemKey ||
    base.importOperationId === undefined ||
    base.importOperationId !== record.origin?.operationId
  ) {
    return undefined;
  }
  // Move and restore can rekey the sidecar while keeping its Zotero contents.
  const { sourceId: _sourceId, ...contents } = base;
  return NodeCrypto.createHash("sha256").update(JSON.stringify(contents)).digest("hex");
}

const libraryIdOfWeb = (library: ZoteroWebLibrary): string =>
  library.groupId ? zoteroGroupLibraryId(library.groupId) : library.account.userId;

function corroboratedLegacyOwner(
  record: ScientSourceRecord,
  reference: ScientSourceExternalReference,
  candidate: ScientSourceCandidate,
  base: ScientSourceZoteroSync | null,
): string | undefined {
  const current = zoteroReference(candidate);
  if (
    reference.libraryId !== "0" ||
    !current ||
    current.itemKey !== reference.itemKey ||
    !/^[1-9][0-9]*$/u.test(current.libraryId)
  )
    return undefined;
  if (base?.itemKey === current.itemKey && base.libraryId !== "0") {
    return base.libraryId === current.libraryId ? current.libraryId : undefined;
  }
  if (scientLibraryIdentityProblem(record, candidate) !== null) return undefined;
  const known = new Set(
    record.identifiers.flatMap((identifier) => {
      const key = workLevelIdentifierKey(identifier.scheme, identifier.value);
      return key === null ? [] : [key];
    }),
  );
  return candidate.identifiers.some((identifier) => {
    const key = workLevelIdentifierKey(identifier.scheme, identifier.value);
    return key !== null && known.has(key);
  })
    ? current.libraryId
    : undefined;
}

async function verifiedLegacyOwner(
  access: ZoteroAccess,
  reference: ScientSourceExternalReference,
  root: ScientSourceStoreLocation,
  record: ScientSourceRecord,
): Promise<string | undefined> {
  if (reference.libraryId !== "0") return undefined;
  try {
    const local = await zoteroTransport(access, "local");
    const item = await readTransportItem(local, reference.itemKey);
    if (item?.library.type !== "user") return undefined;
    return corroboratedLegacyOwner(
      record,
      reference,
      zoteroItemMaterial(item, []).candidate,
      await readScientSourceZoteroSync(root, record.sourceId),
    );
  } catch {
    return undefined;
  }
}

export async function verifyZoteroItemOwner(input: {
  readonly root: ScientSourceStoreLocation;
  readonly record: ScientSourceRecord;
  readonly candidate: ScientSourceCandidate;
  readonly base: ScientSourceZoteroSync | null;
  readonly connection: ZoteroTransport["connection"];
  readonly verifiedLocalOwner?: string | undefined;
  readonly zotero?: ZoteroAccess;
  readonly action: "refresh" | "resume";
}): Promise<string | undefined> {
  const reference = zoteroReference(input.record);
  const current = zoteroReference(input.candidate);
  const past = input.action === "refresh" ? "refreshed" : "resumed";
  if (!reference || !current || reference.itemKey !== current.itemKey) {
    throw new Error(
      `This Zotero source is not the item originally imported. No source was ${past}.`,
    );
  }
  const verifiedLocalOwner =
    input.connection === "local"
      ? corroboratedLegacyOwner(input.record, reference, input.candidate, input.base)
      : (input.verifiedLocalOwner ??
        (input.zotero
          ? await verifiedLegacyOwner(input.zotero, reference, input.root, input.record)
          : undefined));
  if (
    current.libraryId === "0" ||
    (reference.libraryId === "0" && verifiedLocalOwner === undefined)
  ) {
    throw new Error(`This Zotero library's owner could not be verified. No source was ${past}.`);
  }
  if (!sameZoteroLibrary(reference.libraryId, current.libraryId, verifiedLocalOwner)) {
    throw new Error(
      `This Zotero source belongs to another library. Connect its owner to ${input.action} it.`,
    );
  }
  return verifiedLocalOwner;
}

/** Which Zotero database a version counts in, as `versionsRead` names it. */
const zoteroDatabase = (read: Pick<ScientSourceExternalReference, "zoteroServerId">): string =>
  read.zoteroServerId ?? "zotero.org";

interface ZoteroSyncFrom {
  readonly record: ScientSourceRecord;
  readonly material: ZoteroItemMaterial;
  readonly attachmentKeys: ReadonlyArray<string>;
  readonly pdfs: Readonly<Record<string, string>> | undefined;
  readonly annotationLibraryId?: string;
  /** The notes of an earlier base, kept when what was written to Zotero had none. */
  readonly notes?: Pick<ScientSourceZoteroSync, "note" | "zoteroNote" | "notes">;
  /** The versions an earlier base of the same item has, of every database. */
  readonly versionsRead?: ScientSourceZoteroSync["versionsRead"];
}

/** The base for what Zotero holds now, or null for an item without a Zotero link. */
function zoteroSyncFrom(input: ZoteroSyncFrom): ScientSourceZoteroSync | null {
  const reference = zoteroReference(input.material.candidate);
  if (!reference) return null;
  const notes = input.notes ?? input.material;
  const zoteroNote = input.notes?.zoteroNote;
  const { citationKey: _key, ...metadata } = normalizeScientSourceEditableMetadata({
    ...input.material.candidate,
    customType: input.material.candidate.customType ?? null,
  });
  return {
    formatVersion: 1,
    sourceId: input.record.sourceId,
    libraryId: reference.libraryId,
    ...(input.annotationLibraryId !== undefined && input.annotationLibraryId !== reference.libraryId
      ? { annotationLibraryId: input.annotationLibraryId }
      : {}),
    itemKey: reference.itemKey,
    itemVersion: reference.itemVersion,
    ...(reference.zoteroServerId ? { zoteroServerId: reference.zoteroServerId } : {}),
    ...(input.material.modifiedAt ? { itemModifiedAt: input.material.modifiedAt } : {}),
    versionsRead: { ...input.versionsRead, [zoteroDatabase(reference)]: reference.itemVersion },
    syncedAt: new Date().toISOString(),
    metadata,
    note: notes.note,
    ...(zoteroNote !== undefined ? { zoteroNote } : {}),
    ...(notes.notes ? { notes: [...notes.notes] } : {}),
    ...(input.record.origin?.operationId !== undefined
      ? { importOperationId: input.record.origin.operationId }
      : {}),
    attachmentKeys: [...input.attachmentKeys],
    ...(input.pdfs ? { pdfs: { ...input.pdfs } } : {}),
  };
}

/** Records what Zotero held when a source was imported, so a later refresh has a base. */
export async function recordZoteroSync(
  input: ZoteroSyncFrom & {
    readonly root: ScientSourceStoreLocation;
    /** The originating import operation when this write is the import's initial sync write. */
    readonly initialImportOperationId?: string;
  },
): Promise<{ readonly omittedOriginalNoteHtmlCount: number }> {
  const state = zoteroSyncFrom(input);
  if (!state) return { omittedOriginalNoteHtmlCount: 0 };
  return writeScientSourceZoteroSync(
    input.root,
    state,
    ...(input.initialImportOperationId !== undefined
      ? [{ initialImportOperationId: input.initialImportOperationId }]
      : []),
  );
}

/** The connection to use: the one asked for, else whichever is ready now. */
async function readyZoteroConnection(
  access: ZoteroAccess,
  connection?: ZoteroConnection,
): Promise<ZoteroConnection> {
  if (connection) return connection;
  const status = await inspectZotero(access);
  if (status.state !== "ready") throw new Error(status.message);
  return status.connection ?? "local";
}

/** Zotero's own explanations are shown; anything else may hold a local path, so it is not. */
const SAFE_MESSAGE_STARTS = [
  "Zotero",
  "zotero.org",
  "The Zotero",
  "Open Zotero",
  "In Zotero",
  "This Zotero",
  "Add your Zotero",
  "Scient could not reach",
  "Another source import",
  "Choose",
  "Refresh at most",
];

export function safeZoteroMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const looksLikePath = /(?:^|[\s"'(])(?:\/|[A-Za-z]:\\|~\/)[^\s]*/u.test(message);
  return SAFE_MESSAGE_STARTS.some((start) => message.startsWith(start)) && !looksLikePath
    ? message
    : "Zotero could not be read.";
}

function isMissingItem(error: unknown): boolean {
  return error instanceof Error && /was not found/u.test(error.message);
}

/**
 * The item's PDFs the base does not know yet, read from Zotero and inspected, for the commit
 * that attaches them with the rest of the refresh. `release` must run once that is done.
 */
async function newZoteroPdfs(input: {
  readonly transport: ZoteroTransport;
  readonly material: ZoteroItemMaterial;
  readonly knownKeys: ReadonlySet<string>;
}) {
  const fresh = input.material.pdfs.filter((pdf) => !input.knownKeys.has(pdf.key));
  const files = await readZoteroAttachmentFiles(input.transport, fresh);
  const release = async () => {
    await Promise.all(files.map((file) => file.release().catch(() => undefined)));
  };
  // Only a PDF with highlights is placed in the base; one that gets some later is learnt then.
  const highlighted = new Set(input.material.annotations.map((entry) => entry.attachmentKey));
  try {
    const inspected: Array<{
      readonly file: (typeof files)[number];
      readonly expected: Awaited<ReturnType<typeof inspectScientSourcePdf>>;
    }> = [];
    for (const file of files) {
      inspected.push({ file, expected: await inspectScientSourcePdf(file.path) });
    }
    return {
      pdfs: inspected.map(({ file, expected }) => ({
        path: file.path,
        ...(file.fileName ? { fileName: file.fileName } : {}),
        expected,
      })),
      keys: [...input.knownKeys, ...files.map((file) => file.attachmentKey)],
      hashes: new Map(
        inspected.flatMap(({ file, expected }) =>
          highlighted.has(file.attachmentKey)
            ? [[file.attachmentKey, expected.sha256] as const]
            : [],
        ),
      ),
      release,
    };
  } catch (error) {
    await release();
    throw error;
  }
}

/**
 * Which PDF here each Zotero file with highlights is. One not known yet (it had none at import,
 * or was imported before this was kept) is learnt by reading that file from Zotero once more.
 */
async function zoteroPdfsHere(input: {
  readonly transport: ZoteroTransport;
  readonly material: ZoteroItemMaterial;
  readonly known: Readonly<Record<string, string>>;
  readonly attachedKeys: ReadonlyArray<string>;
}): Promise<ReadonlyMap<string, string>> {
  const pdfs = new Map(Object.entries(input.known));
  const highlighted = new Set(input.material.annotations.map((entry) => entry.attachmentKey));
  for (const pdf of input.material.pdfs) {
    if (pdfs.has(pdf.key) || !highlighted.has(pdf.key)) continue;
    if (!input.attachedKeys.includes(pdf.key)) continue;
    const file = await input.transport.attachmentFile(pdf);
    if (!file) continue;
    try {
      pdfs.set(pdf.key, (await inspectScientSourcePdf(file.path)).sha256);
    } finally {
      await file.release().catch(() => undefined);
    }
  }
  return pdfs;
}

/**
 * Whether this Zotero database's copy looks older than what Scient last read from another. Some
 * changes (a renamed tag) keep Zotero's date, and computers' clocks differ: a person may take it.
 */
function looksOlder(
  base: ScientSourceZoteroSync | null,
  lastRead: ScientSourceExternalReference,
  current: ScientSourceExternalReference,
  modifiedAt: string | null,
): boolean {
  if (!base || base.zoteroServerId === current.zoteroServerId) return false;
  const versionRead = base.versionsRead?.[zoteroDatabase(current)];
  if (versionRead !== undefined && current.itemVersion < versionRead) return true;
  if (lastRead.zoteroDigest === current.zoteroDigest) return false;
  if (current.itemVersion === versionRead) return true;
  if (base.itemModifiedAt === undefined || modifiedAt === null) return false;
  const later = Date.parse(modifiedAt) - Date.parse(base.itemModifiedAt);
  return versionRead === undefined ? later <= 0 : later < 0;
}

async function refreshOne(input: {
  readonly root: ScientSourceStoreLocation;
  readonly record: ScientSourceRecord;
  readonly transport: ZoteroTransport;
  readonly actor: ScientSourceActor;
  readonly libraryId?: string;
  readonly verifiedLocalOwner?: string | undefined;
  readonly choices: ZoteroRefreshChoices;
  /** zotero.org's library version before this read, kept when the read leaves nothing open. */
  readonly libraryVersion?: number;
}): Promise<ScientSourceZoteroRefreshItem> {
  const reference = zoteroReference(input.record);
  const summary = { sourceId: input.record.sourceId, title: input.record.title };
  const empty = { changedFields: [], addedPdfCount: 0, conflicts: [] };
  if (!reference) {
    return { ...summary, ...empty, outcome: "failed", message: "Not linked to Zotero." };
  }
  if (
    input.libraryId !== undefined &&
    reference.libraryId === "0" &&
    input.verifiedLocalOwner === undefined
  ) {
    throw new Error("This Zotero library's owner could not be verified. No source was refreshed.");
  }
  if (
    input.libraryId !== undefined &&
    !sameZoteroLibrary(reference.libraryId, input.libraryId, input.verifiedLocalOwner)
  ) {
    throw new Error(
      "This Zotero source belongs to another library. Connect its owner to refresh it.",
    );
  }
  // Before Zotero is read: a base saved after this read is refused below, and one saved before
  // it came from an older or the same read of Zotero.
  const savedBase = await readScientSourceZoteroSync(input.root, input.record.sourceId);
  let material: ZoteroItemMaterial;
  try {
    material = await readZoteroItemMaterial(input.transport, reference.itemKey);
  } catch (error) {
    if (isMissingItem(error)) {
      return { ...summary, ...empty, outcome: "missing", message: "No longer in Zotero." };
    }
    throw error;
  }
  const currentReference = zoteroReference(material.candidate);
  const verifiedLocalOwner = await verifyZoteroItemOwner({
    root: input.root,
    record: input.record,
    candidate: material.candidate,
    base: savedBase,
    connection: input.transport.connection,
    verifiedLocalOwner: input.verifiedLocalOwner,
    action: "refresh",
  });
  const currentLibraryId = currentReference!.libraryId;
  const legacyBaselineSha256 = legacyZoteroBaselineSha256(
    savedBase,
    input.record,
    reference.itemKey,
  );
  const legacyOwnBase =
    legacyBaselineSha256 !== undefined &&
    reference.zoteroLegacyBaselineSha256 === legacyBaselineSha256;
  const base =
    savedBase?.itemKey === reference.itemKey &&
    (sameZoteroLibrary(savedBase.libraryId, currentLibraryId, verifiedLocalOwner) || legacyOwnBase)
      ? savedBase
      : null;
  // Zotero that has not synced what a Send wrote still has the older values: not a change.
  if (
    !input.choices.olderCopy &&
    looksOlder(base, reference, currentReference!, material.modifiedAt)
  ) {
    return {
      ...summary,
      ...empty,
      outcome: "stale",
      message: "Zotero's copy looks older than what Scient last read. Sync Zotero, then refresh.",
      olderCopy: true,
    };
  }
  const annotationLibraryId = base?.annotationLibraryId ?? base?.libraryId ?? reference.libraryId;
  const plan = planZoteroRefresh({
    record: input.record,
    base,
    zotero: material,
    choices: input.choices,
  });
  // A Send leaves notes alone, so only a clash of details holds one back.
  const current = currentReference && {
    ...currentReference,
    ...(plan.conflicts.some(({ field }) => field !== "note") ? { zoteroClash: true } : {}),
  };
  // The link names the Zotero version read; written with the details when they change.
  const linkedReference =
    current &&
    (current.itemVersion !== reference.itemVersion ||
      current.zoteroServerId !== reference.zoteroServerId ||
      current.zoteroDigest !== reference.zoteroDigest ||
      current.zoteroClash !== reference.zoteroClash ||
      current.libraryId !== reference.libraryId)
      ? // Publish the proof with the link so an interrupted sync write can reuse the exact legacy base.
        legacyBaselineSha256 !== undefined &&
        (legacyOwnBase || (reference.libraryId === "0" && verifiedLocalOwner === current.libraryId))
        ? { ...current, zoteroLegacyBaselineSha256: legacyBaselineSha256 }
        : current
      : null;
  // The link the plan read, now naming the version read; any other link is left as it is.
  const linkedReferences = (references: ReadonlyArray<ScientSourceExternalReference>) => {
    const own = zoteroReference({ externalReferences: references });
    return own?.itemKey === reference.itemKey && own.libraryId === reference.libraryId
      ? references.map((entry) => (entry === own && linkedReference ? linkedReference : entry))
      : references;
  };
  const stale = (changedFields: ReadonlyArray<string>): ScientSourceZoteroRefreshItem => ({
    ...summary,
    ...empty,
    changedFields: [...changedFields],
    outcome: "stale",
    message: "This source changed during the refresh. Refresh again.",
  });
  const brought = await newZoteroPdfs({
    transport: input.transport,
    material,
    knownKeys: new Set(base?.attachmentKeys ?? []),
  });
  try {
    const pdfs = await zoteroPdfsHere({
      transport: input.transport,
      material,
      known: { ...base?.pdfs, ...Object.fromEntries(brought.hashes) },
      attachedKeys: brought.keys,
    });
    const syncState: ScientSourceZoteroSync = {
      formatVersion: 1,
      sourceId: input.record.sourceId,
      libraryId: currentLibraryId,
      ...(annotationLibraryId !== currentLibraryId ? { annotationLibraryId } : {}),
      itemKey: reference.itemKey,
      itemVersion: currentReference!.itemVersion,
      ...(currentReference!.zoteroServerId
        ? { zoteroServerId: currentReference!.zoteroServerId }
        : {}),
      ...(material.modifiedAt ? { itemModifiedAt: material.modifiedAt } : {}),
      versionsRead: {
        ...base?.versionsRead,
        [zoteroDatabase(currentReference!)]: currentReference!.itemVersion,
      },
      syncedAt: new Date().toISOString(),
      metadata: plan.base.metadata,
      note: plan.base.note,
      ...(plan.base.zoteroNote !== undefined ? { zoteroNote: plan.base.zoteroNote } : {}),
      ...(plan.base.notes ? { notes: [...plan.base.notes] } : {}),
      ...(input.record.origin?.operationId !== undefined
        ? { importOperationId: input.record.origin.operationId }
        : {}),
      attachmentKeys: brought.keys,
      pdfs: Object.fromEntries(pdfs),
    };
    const takesDetails = plan.takenFields.size > 0;
    // What is taken from Zotero and the base it was read against are saved together or not at all.
    const committed = await commitScientSourceZoteroSync({
      root: input.root,
      sourceId: input.record.sourceId,
      replacing: savedBase,
      base: syncState,
      change: {
        // A note alone is checked against the note the plan read, so an edit elsewhere does not refuse it.
        expected: { revision: input.record.revision, note: input.record.note ?? null },
        ...(takesDetails
          ? {
              details: {
                metadata: plan.metadata,
                fieldProvenance: refreshedFieldProvenance({
                  current: input.record.fieldProvenance,
                  zotero: material.candidate.fieldProvenance,
                  // Each further detail by its own name, so only the ones taken become Zotero's.
                  takenFields: new Set([
                    ...[...plan.takenFields].filter((field) => field !== "more"),
                    ...[...plan.takenMore].map((name) => `more.${name}`),
                  ]),
                }),
                allowPossibleMetadataMatch: true,
                allowExistingValidationIssues: true,
              },
            }
          : {}),
        ...(plan.note ? { note: plan.note.value } : {}),
      },
      ...(linkedReference ? { externalReferences: linkedReferences } : {}),
      pdfs: brought.pdfs,
      actor: input.actor,
    });
    if (committed.outcome === "stale") return stale([]);
    if (committed.outcome === "duplicate") {
      return {
        ...summary,
        ...empty,
        outcome: "failed",
        message: "Zotero's identifier belongs to another of your sources.",
      };
    }
    const record = committed.record;
    const changedFields: string[] = committed.detailsUpdated ? [...plan.takenFields] : [];
    if (plan.note && (record.note ?? null) !== (input.record.note ?? null)) {
      changedFields.push("note");
    }
    if (!committed.saved) return stale(changedFields);
    // Last, so a failure here leaves the rest saved; each one comes once, so a retry is safe. A
    // Zotero file whose PDF was removed here is not brought back for its highlights: they are said.
    const highlights = await bringZoteroAnnotations({
      root: input.root,
      record,
      annotationLibraryId,
      annotations: material.annotations,
      pdfs,
      now: new Date().toISOString(),
    });
    if (highlights.added > 0) changedFields.push("highlights");
    const notBrought: ScientSourceNotBrought[] = [];
    addNotBrought(notBrought, "highlights", highlights.unplaced, "unplaced");
    addNotBrought(notBrought, "highlights", highlights.elsewhere, "no-file");
    addNotBrought(notBrought, "highlights", highlights.tooLong, "too-long");
    if (
      committed.omittedOriginalNoteHtmlCount > 0 ||
      plan.base.notes?.some((entry) => entry.html === undefined)
    ) {
      addNotBrought(notBrought, "note-cut", 1, "original");
    }
    // Nothing left open: until Zotero changes this item, a refresh may pass it by.
    if (
      input.libraryVersion !== undefined &&
      currentLibraryId !== "0" &&
      plan.conflicts.length === 0 &&
      notBrought.length === 0 &&
      material.pdfs.every((pdf) => brought.keys.includes(pdf.key))
    ) {
      await writeScientSourceZoteroSync(
        input.root,
        { ...committed.saved, libraryVersion: input.libraryVersion },
        { replacing: committed.saved },
      );
    }
    const updated = changedFields.length > 0 || committed.addedPdfCount > 0;
    return {
      ...summary,
      outcome: updated ? "updated" : "unchanged",
      changedFields,
      addedPdfCount: committed.addedPdfCount,
      conflicts: plan.conflicts,
      message: null,
      ...(notBrought.length > 0 ? { notBrought } : {}),
    };
  } finally {
    await brought.release();
  }
}

/** Changed items of unknown place a since check looks up before it reads the batch whole. */
const MAX_UNPLACED_CHANGES = 500;

/**
 * Which sources of a batch zotero.org says have nothing new since their last read that left
 * nothing open, and the library version to record for the others. Null when it cannot say,
 * and every source is read again.
 */
async function zoteroUnchangedSince(input: {
  readonly transport: ZoteroTransport;
  readonly libraryId: string;
  readonly entries: ReadonlyArray<{
    readonly record: ScientSourceRecord;
    readonly base: ScientSourceZoteroSync | null;
  }>;
}): Promise<{ readonly libraryVersion: number; readonly unchanged: ReadonlySet<string> } | null> {
  try {
    const passable = input.entries.flatMap(({ record, base }) => {
      const reference = zoteroReference(record);
      return base?.libraryVersion !== undefined &&
        reference?.libraryId === input.libraryId &&
        // Read again once, so a later Send can tell what Zotero held.
        reference.zoteroDigest !== undefined &&
        base.libraryId === input.libraryId &&
        base.itemKey === reference.itemKey
        ? [{ sourceId: record.sourceId, base, since: base.libraryVersion }]
        : [];
    });
    if (passable.length === 0) {
      const libraryVersion = await readZoteroLibraryVersion(input.transport);
      return libraryVersion === null ? null : { libraryVersion, unchanged: new Set() };
    }
    const changes = await readZoteroChangesSince(
      input.transport,
      Math.min(...passable.map((entry) => entry.since)),
    );
    if (!changes) return null;
    // The keys Scient knows of each item: its own, its notes' and its PDFs'.
    const owners = new Map<string, string>();
    for (const { sourceId, base } of passable) {
      for (const key of [
        base.itemKey,
        ...(base.notes ?? []).map((note) => note.itemKey),
        ...base.attachmentKeys,
        ...Object.keys(base.pdfs ?? {}),
      ]) {
        owners.set(key, sourceId);
      }
    }
    const unplaced = [...changes.keys].filter((key) => !owners.has(key));
    if (unplaced.length > MAX_UNPLACED_CHANGES) return null;
    // A new note or PDF names its item; a new highlight names its PDF, which may be new too.
    const parents = new Map(await readZoteroParents(input.transport, unplaced));
    const above = [...new Set(parents.values())].flatMap((key) =>
      key !== null && !owners.has(key) && !parents.has(key) ? [key] : [],
    );
    for (const [key, parent] of await readZoteroParents(input.transport, above)) {
      parents.set(key, parent);
    }
    const touched = new Set<string>();
    for (const key of changes.keys) {
      let at: string | null | undefined = key;
      for (let depth = 0; at && !owners.has(at) && depth < 3; depth += 1) at = parents.get(at);
      const owner = at ? owners.get(at) : undefined;
      if (owner) touched.add(owner);
    }
    return {
      libraryVersion: changes.libraryVersion,
      unchanged: new Set(
        passable.flatMap((entry) => (touched.has(entry.sourceId) ? [] : [entry.sourceId])),
      ),
    };
  } catch {
    return null;
  }
}

/**
 * Brings Zotero's changes into sources imported from it, keeping edits made here: `sourceIds`,
 * or every Zotero source (of `among`). With `after`, the batch in ID order after that source
 * (null: the first), and `next` names the source the next batch follows; without, every batch.
 */
export async function refreshZoteroSources(input: {
  readonly root: ScientSourceStoreLocation;
  readonly sourceIds?: ReadonlyArray<string>;
  readonly among?: ReadonlyArray<string>;
  readonly after?: string | null;
  /** Tests only: a smaller batch. */
  readonly batchSize?: number;
  readonly connection?: ZoteroConnection;
  readonly actor: ScientSourceActor;
  readonly choices?: ZoteroRefreshChoices;
  readonly zotero: ZoteroAccess;
}): Promise<ScientSourceZoteroRefreshResult> {
  const byIds = async (sourceIds: ReadonlyArray<string>) =>
    (
      await Promise.all(
        [...new Set(sourceIds)].map((sourceId) => readScientSourceRecord(input.root, sourceId)),
      )
    ).flatMap((record) => (record ? [record] : []));
  const named = input.sourceIds ? await byIds(input.sourceIds) : null;
  if (named && named.length > MAX_REFRESH_SOURCES) {
    throw new Error(`Refresh at most ${MAX_REFRESH_SOURCES} sources at a time.`);
  }
  const fromZotero = named
    ? null
    : (input.among ? await byIds(input.among) : await listScientSourceRecords(input.root))
        .filter((record) => zoteroReference(record))
        .toSorted((left, right) => left.sourceId.localeCompare(right.sourceId));
  const { after } = input;
  const following =
    after === undefined || after === null
      ? (fromZotero ?? [])
      : (fromZotero ?? []).filter((record) => record.sourceId.localeCompare(after) > 0);
  const batchSize = input.batchSize ?? REFRESH_BATCH_SOURCES;
  const connection = await readyZoteroConnection(input.zotero, input.connection);
  // Each source is read again from the library it came from: My Library or its group.
  const transports = new Map<
    string,
    Promise<{
      readonly transport: ZoteroTransport;
      readonly libraryId?: string;
    }>
  >();
  const transportKey = (record: ScientSourceRecord) => {
    const reference = zoteroReference(record);
    return (reference ? zoteroGroupIdOfLibrary(reference.libraryId) : null) ?? "";
  };
  const transportFor = (record: ScientSourceRecord) => {
    const groupId = transportKey(record) || null;
    let transport = transports.get(groupId ?? "");
    if (!transport) {
      transport =
        connection === "web"
          ? zoteroWebLibrary(input.zotero, groupId ? { groupId } : {}).then((library) => ({
              transport: library.transport,
              libraryId: libraryIdOfWeb(library),
            }))
          : zoteroTransport(input.zotero, connection, groupId ?? undefined).then((transport) => ({
              transport,
            }));
      transports.set(groupId ?? "", transport);
    }
    return transport;
  };
  // A choice settles a clash, so it needs the item read again; so does a source asked for by name.
  const mayPass =
    !named &&
    connection === "web" &&
    (input.choices?.useZotero?.size ?? 0) === 0 &&
    (input.choices?.keepLocal?.size ?? 0) === 0;
  const refreshBatch = async (records: ReadonlyArray<ScientSourceRecord>) => {
    // zotero.org versions every change; Zotero on this computer did not before Zotero 10.
    const since = new Map<string, Awaited<ReturnType<typeof zoteroUnchangedSince>>>();
    const bases = new Map<string, ScientSourceZoteroSync | null>();
    if (mayPass) {
      for (const record of records) {
        bases.set(record.sourceId, await readScientSourceZoteroSync(input.root, record.sourceId));
      }
      for (const key of new Set(records.map(transportKey))) {
        const sample = records.find((record) => transportKey(record) === key)!;
        const result = await transportFor(sample)
          .then(({ transport, libraryId }) =>
            libraryId
              ? zoteroUnchangedSince({
                  transport,
                  libraryId,
                  entries: records
                    .filter((record) => transportKey(record) === key)
                    .map((record) => ({ record, base: bases.get(record.sourceId) ?? null })),
                })
              : null,
          )
          .catch(() => null);
        since.set(key, result);
      }
    }
    const items: ScientSourceZoteroRefreshItem[] = [];
    for (const record of records) {
      const checked = since.get(transportKey(record)) ?? null;
      const base = bases.get(record.sourceId);
      if (checked?.unchanged.has(record.sourceId) && base) {
        await writeScientSourceZoteroSync(
          input.root,
          { ...base, libraryVersion: checked.libraryVersion },
          { replacing: base },
        );
        items.push({
          sourceId: record.sourceId,
          title: record.title,
          outcome: "unchanged",
          changedFields: [],
          addedPdfCount: 0,
          conflicts: [],
          message: null,
        });
        continue;
      }
      try {
        items.push(
          await refreshOne({
            root: input.root,
            record,
            ...(await transportFor(record)),
            verifiedLocalOwner:
              connection === "web" && zoteroReference(record)
                ? await verifiedLegacyOwner(
                    input.zotero,
                    zoteroReference(record)!,
                    input.root,
                    record,
                  )
                : undefined,
            actor: input.actor,
            choices: { ...input.choices, olderCopy: named !== null && !!input.choices?.olderCopy },
            ...(checked ? { libraryVersion: checked.libraryVersion } : {}),
          }),
        );
      } catch (error) {
        items.push({
          sourceId: record.sourceId,
          title: record.title,
          outcome: "failed",
          changedFields: [],
          addedPdfCount: 0,
          conflicts: [],
          message: safeZoteroMessage(error),
        });
      }
    }
    return items;
  };
  if (named) return { connection, items: await refreshBatch(named) };
  if (after === undefined) {
    const items: ScientSourceZoteroRefreshItem[] = [];
    for (let index = 0; index < following.length; index += batchSize) {
      items.push(...(await refreshBatch(following.slice(index, index + batchSize))));
    }
    return { connection, items };
  }
  const records = following.slice(0, batchSize);
  const items = await refreshBatch(records);
  const last = records.at(-1);
  return {
    connection,
    items,
    total: fromZotero?.length ?? 0,
    ...(last && records.length < following.length ? { next: last.sourceId } : {}),
  };
}

const CHANGED_IN_ZOTERO =
  "This item changed in Zotero since Scient last read it. Refresh from Zotero, then send again.";

const NOT_READ_YET =
  "Refresh this source from Zotero once, so Scient knows what Zotero holds. Then send again.";

const NOT_SYNCED_TO_ZOTERO_ORG =
  "zotero.org does not have what Scient last read from Zotero. Sync Zotero, refresh this source, then send again.";

const CHANGED_ON_BOTH_SIDES =
  "This source changed both here and in Zotero. Refresh from Zotero, choose what to keep, then send again.";

async function readTransportItem(
  transport: ZoteroTransport,
  itemKey: string,
): Promise<ZoteroRawItem | null> {
  const response = await transport.get(`/items/${itemKey}?format=json`);
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`zotero.org returned HTTP ${response.status}.`);
  return zoteroItemFrom(response, decodeZoteroRawItem(JSON.parse(response.body)));
}

function writeToken(record: ScientSourceRecord, purpose: string): string {
  return NodeCrypto.createHash("sha256")
    .update([record.projectId, record.sourceId, record.revision, purpose].join("\0"))
    .digest("hex")
    .slice(0, 32);
}

/** Stale answers in a row before a Send stops trying to link the source to its item. */
const LINK_ATTEMPTS = 5;

/**
 * Links the source to its item and moves the base only by what this Send wrote: Zotero's values
 * when the item is still at `sentVersion`, so a change made there meanwhile stays for Refresh,
 * and the earlier base's notes for an item that was only updated, as no note was sent to it:
 * none when that base is another item's, so Refresh compares the item's notes as new.
 */
async function syncAfterSend(input: {
  readonly root: ScientSourceStoreLocation;
  readonly library: ZoteroWebLibrary;
  readonly record: ScientSourceRecord;
  readonly itemKey: string;
  /** The item's version once this Send's write landed, or as read when nothing was written. */
  readonly sentVersion: number;
  /** Present when this Send created the item; records the parent item and note base acknowledged by create. */
  readonly created?: {
    readonly item?: ZoteroRawItem;
    readonly notes: Pick<ScientSourceZoteroSync, "note" | "zoteroNote" | "notes">;
  };
  readonly actor: ScientSourceActor;
  readonly reference?: ScientSourceExternalReference;
  readonly verifiedLocalOwner?: string | undefined;
}): Promise<void> {
  const material = await readZoteroItemMaterial(input.library.transport, input.itemKey);
  const fresh = zoteroReference(material.candidate);
  if (!fresh) return;
  let legacyBaselineSha256: string | undefined;
  if (input.reference?.itemKey === fresh.itemKey) {
    if (input.reference.libraryId === "0" && input.verifiedLocalOwner === fresh.libraryId) {
      legacyBaselineSha256 = legacyZoteroBaselineSha256(
        await readScientSourceZoteroSync(input.root, input.record.sourceId),
        input.record,
        fresh.itemKey,
      );
    } else if (input.reference.libraryId === fresh.libraryId) {
      legacyBaselineSha256 = input.reference.zoteroLegacyBaselineSha256;
    }
  }
  const { zoteroDigest, ...link } = fresh;
  const linked = {
    ...link,
    itemVersion: input.sentVersion,
    // Zotero moved past the Send: what it holds now is for Refresh to read, not for a Send to replace.
    ...(zoteroDigest !== undefined && fresh.itemVersion === input.sentVersion
      ? { zoteroDigest }
      : {}),
    ...(legacyBaselineSha256 !== undefined
      ? { zoteroLegacyBaselineSha256: legacyBaselineSha256 }
      : {}),
  };
  const { record } = input;
  // The base this Send leaves, from the base saved now; none when Zotero moved past the Send.
  const baseAfterSend = (previous: ScientSourceZoteroSync | null) => {
    if (fresh.itemVersion !== input.sentVersion) {
      if (!input.created) return null;
      // Parent changed in Zotero before readback; record the acknowledged creation baseline
      // fenced at `sentVersion` from Zotero's saved parent object so Refresh sees no false conflict.
      const createdCandidate = input.created.item
        ? zoteroItemMaterial(input.created.item, []).candidate
        : null;
      const { citationKey: _key, ...metadata } = normalizeScientSourceEditableMetadata(
        createdCandidate
          ? { ...createdCandidate, customType: createdCandidate.customType ?? null }
          : editableMetadataFromRecord(record),
      );
      const annotationLibraryId = input.reference?.libraryId ?? fresh.libraryId;
      return {
        formatVersion: 1 as const,
        sourceId: record.sourceId,
        libraryId: fresh.libraryId,
        ...(annotationLibraryId !== fresh.libraryId ? { annotationLibraryId } : {}),
        itemKey: fresh.itemKey,
        itemVersion: input.sentVersion,
        ...(fresh.zoteroServerId ? { zoteroServerId: fresh.zoteroServerId } : {}),
        versionsRead: { [zoteroDatabase(fresh)]: input.sentVersion },
        syncedAt: new Date().toISOString(),
        metadata,
        note: input.created.notes.note,
        ...(input.created.notes.zoteroNote !== undefined
          ? { zoteroNote: input.created.notes.zoteroNote }
          : {}),
        ...(input.created.notes.notes ? { notes: [...input.created.notes.notes] } : {}),
        ...(record.origin?.operationId !== undefined
          ? { importOperationId: record.origin.operationId }
          : {}),
        attachmentKeys: [],
      };
    }
    const same =
      previous?.itemKey === fresh.itemKey &&
      (sameZoteroLibrary(previous.libraryId, fresh.libraryId, input.verifiedLocalOwner) ||
        (legacyBaselineSha256 !== undefined &&
          legacyBaselineSha256 === legacyZoteroBaselineSha256(previous, record, fresh.itemKey)));
    return zoteroSyncFrom({
      record,
      material,
      attachmentKeys: same ? previous.attachmentKeys : [],
      pdfs: same ? previous.pdfs : undefined,
      annotationLibraryId: same
        ? (previous.annotationLibraryId ?? previous.libraryId)
        : (input.reference?.libraryId ?? fresh.libraryId),
      notes: same ? previous : (input.created?.notes ?? { note: null, notes: [] }),
      versionsRead: same ? previous.versionsRead : undefined,
    });
  };
  // The link, on the links the source has then, and the base it belongs with, in one write; a
  // refresh that saves its base meanwhile is read again, so neither replaces the other's half.
  for (let attempt = 1; ; attempt += 1) {
    const previous = await readScientSourceZoteroSync(input.root, record.sourceId);
    const now = await readScientSourceRecord(input.root, record.sourceId);
    const newer = (known: Pick<ScientSourceExternalReference, "itemVersion" | "zoteroServerId">) =>
      known.zoteroServerId === fresh.zoteroServerId && known.itemVersion > input.sentVersion;
    // A refresh already saved a later version of this item, which holds what this Send wrote.
    if (
      (previous?.itemKey === fresh.itemKey &&
        sameZoteroLibrary(previous.libraryId, fresh.libraryId, input.verifiedLocalOwner) &&
        newer(previous)) ||
      now?.externalReferences.some(
        (entry) =>
          entry.system === "zotero" &&
          entry.itemKey === fresh.itemKey &&
          entry.libraryId === fresh.libraryId &&
          // Or one found a clash, or read in Zotero on this computer what this Send did not know of.
          (newer(entry) ||
            entry.zoteroClash ||
            (entry.zoteroServerId !== fresh.zoteroServerId &&
              entry.zoteroDigest !== input.reference?.zoteroDigest)),
      )
    ) {
      return;
    }
    // A clash with another library stays first, with its base, so Refresh can still settle it.
    const clashElsewhere = (references: ReadonlyArray<ScientSourceExternalReference>) => {
      const first = zoteroReference({ externalReferences: references });
      return first?.zoteroClash && first.libraryId !== fresh.libraryId ? first : undefined;
    };
    const base = now && clashElsewhere(now.externalReferences) ? null : baseAfterSend(previous);
    const result = await commitScientSourceZoteroSync({
      root: input.root,
      sourceId: record.sourceId,
      replacing: previous,
      ...(base ? { base } : {}),
      externalReferences: (references) => {
        const others = references.filter(
          (entry) =>
            !(
              entry.system === "zotero" &&
              ((entry.libraryId === fresh.libraryId && entry.itemKey === fresh.itemKey) ||
                (input.reference &&
                  entry.libraryId === input.reference.libraryId &&
                  entry.itemKey === input.reference.itemKey))
            ),
        );
        // Right after it: before a link to an item that this one replaces.
        const first = clashElsewhere(references);
        return first
          ? others.flatMap((entry) => (entry === first ? [entry, linked] : [entry]))
          : [linked, ...others];
      },
      actor: input.actor,
    });
    if (result.outcome !== "stale") return;
    if (attempt === LINK_ATTEMPTS) {
      throw new Error(
        `Zotero has item ${fresh.itemKey} from this Send, but Scient could not link this source to it while the source kept changing. Look for the item in Zotero before you send this source again.`,
      );
    }
  }
}

type ZoteroSendPdf = NonNullable<ScientSourceZoteroSendItem["pdfs"]>[number];

const PDF_NOT_SENT = {
  full: "The Zotero storage is full.",
  busy: "zotero.org is busy. Send again in a minute.",
  failed: "It did not reach zotero.org. Send again to finish.",
  linked: "Zotero links to a file of that name on your computer.",
} as const;

function noFilesMessage(library: ZoteroWebLibrary): string {
  return library.groupId
    ? "This group does not let the key in Accounts add files."
    : "The Zotero key in Accounts does not allow files.";
}

/**
 * One PDF Send at a time for each Zotero item in this server: two that overlap would both find
 * no attachment and each make one. A Send from another computer is not kept out.
 */
const oneSendPerItem = makeKeyedLane();

/**
 * Each PDF of the source that the item lacks, through Zotero's file upload. An attachment left
 * without its file by an earlier Send is filled, not doubled; one this Send made and Zotero
 * then refused a file for is deleted again. Never replaces or removes a file in Zotero.
 */
async function sendPdfs(input: {
  readonly root: ScientSourceStoreLocation;
  readonly record: ScientSourceRecord;
  readonly library: ZoteroWebLibrary;
  readonly itemKey: string;
}): Promise<ReadonlyArray<ZoteroSendPdf>> {
  const { record, library } = input;
  const results: ZoteroSendPdf[] = [];
  const attachments =
    record.attachments.length === 0
      ? []
      : await readZoteroItemChildren(library.transport, input.itemKey).then(
          (children) => children.filter((child) => child.data.itemType === "attachment"),
          () => null,
        );
  for (const attachment of record.attachments) {
    const { fileName } = attachment;
    const notSent = (message: string) => results.push({ fileName, outcome: "not-sent", message });
    if (!attachments) {
      notSent(PDF_NOT_SENT.failed);
      continue;
    }
    try {
      const path = sourceAttachmentAbsolutePath(input.root, attachment);
      const hash = NodeCrypto.createHash("md5");
      for await (const chunk of NodeFS.createReadStream(path)) hash.update(chunk as Buffer);
      const md5 = hash.digest("hex");
      if (attachments.some((child) => child.fields?.md5 === md5)) {
        results.push({ fileName, outcome: "in-zotero", message: null });
        continue;
      }
      // Zotero keeps only a path for a linked file, so its name is all there is to compare.
      const linked = attachments.some(
        (child) =>
          child.data.linkMode === "linked_file" &&
          (child.data.filename ?? child.fields?.path?.split(/[\\/:]/u).at(-1)) === fileName,
      );
      if (linked) {
        notSent(PDF_NOT_SENT.linked);
        continue;
      }
      if (!library.canAddFiles) {
        notSent(noFilesMessage(library));
        continue;
      }
      const empty = attachments.find(
        (child) =>
          child.data.linkMode === "imported_file" &&
          !child.fields?.md5 &&
          child.data.filename === fileName,
      );
      const [made] = empty
        ? [null]
        : await library.createItems(
            [
              {
                itemType: "attachment",
                parentItem: input.itemKey,
                linkMode: "imported_file",
                title: fileName,
                contentType: "application/pdf",
                filename: fileName,
              },
            ],
            // Fresh each time: Zotero refuses a token used in the last 12 hours, and an
            // attachment deleted after a refusal must be made again when the person retries.
            NodeCrypto.randomUUID().replaceAll("-", ""),
          );
      const target = empty?.key ?? made?.key;
      if (!target) {
        notSent(PDF_NOT_SENT.failed);
        continue;
      }
      const { size, mtimeMs } = await NodeFSP.stat(path);
      const upload = await library.uploadFile(target, {
        path,
        fileName,
        md5,
        size,
        mtime: Math.trunc(mtimeMs),
      });
      if (upload === "sent") {
        results.push({ fileName, outcome: "sent", message: null });
        continue;
      }
      if (made && (upload === "forbidden" || upload === "full")) {
        await library.deleteItem(made.key, made.version).catch(() => false);
      }
      notSent(upload === "forbidden" ? noFilesMessage(library) : PDF_NOT_SENT[upload]);
    } catch {
      notSent(PDF_NOT_SENT.failed);
    }
  }
  return results;
}

async function sendOne(input: {
  readonly root: ScientSourceStoreLocation;
  readonly record: ScientSourceRecord;
  readonly library: ZoteroWebLibrary;
  readonly actor: ScientSourceActor;
  readonly zotero: ZoteroAccess;
}): Promise<ScientSourceZoteroSendItem> {
  const { record, library } = input;
  const summary = { sourceId: record.sourceId, title: record.title };
  const libraryId = libraryIdOfWeb(library);
  let verifiedLocalOwner: string | undefined;
  let reference = record.externalReferences.find(
    (entry) => entry.system === "zotero" && sameZoteroLibrary(entry.libraryId, libraryId),
  );
  if (!reference && !library.groupId) {
    const legacy = record.externalReferences.find(
      (entry) => entry.system === "zotero" && entry.libraryId === "0",
    );
    if (legacy) {
      verifiedLocalOwner = await verifiedLegacyOwner(input.zotero, legacy, input.root, record);
      if (sameZoteroLibrary(legacy.libraryId, libraryId, verifiedLocalOwner)) reference = legacy;
    }
  }
  const current = reference ? await readTransportItem(library.transport, reference.itemKey) : null;
  const clashOpen: ScientSourceZoteroSendItem = {
    ...summary,
    outcome: "changed-in-zotero",
    itemKey: reference?.itemKey ?? null,
    message: CHANGED_ON_BOTH_SIDES,
  };
  // Read again, as a refresh may have found the clash since. Also held back for another library:
  // sent there, the source would no longer be refreshed from the one it clashes with. An item
  // that is gone from this library has nothing left to clash with.
  const hasOpenClash = async () => {
    const now = await readScientSourceRecord(input.root, record.sourceId);
    const first = now && zoteroReference(now);
    return now?.externalReferences.some(
      (entry) =>
        entry.zoteroClash === true &&
        (entry.itemKey === reference?.itemKey && entry.libraryId === reference.libraryId
          ? current !== null
          : entry === first),
    );
  };
  if (await hasOpenClash()) return clashOpen;
  if (reference && current) {
    const base = await readScientSourceZoteroSync(input.root, record.sourceId);
    const ownBase =
      base?.itemKey === reference.itemKey &&
      sameZoteroLibrary(base.libraryId, libraryId, verifiedLocalOwner)
        ? base
        : null;
    const material = zoteroItemMaterial(current, []);
    const held = zoteroReference(material.candidate)!;
    const patch = zoteroPatchFor({ record, current });
    const nothingToSend = Object.keys(patch).length === 0;
    const leftAlone = (message: string): ScientSourceZoteroSendItem => ({
      ...summary,
      outcome: "changed-in-zotero",
      itemKey: current.key,
      message,
    });
    if (reference.zoteroDigest !== undefined) {
      if (reference.zoteroDigest !== held.zoteroDigest) {
        return leftAlone(
          looksOlder(ownBase, reference, held, material.modifiedAt)
            ? NOT_SYNCED_TO_ZOTERO_ORG
            : CHANGED_IN_ZOTERO,
        );
      }
    } else if ((ownBase ?? reference).itemVersion !== current.version) {
      return leftAlone(CHANGED_IN_ZOTERO);
    } else if (!nothingToSend && reference === zoteroReference(record)) {
      // Read before digests were kept, perhaps from Zotero 10: the version may be of another
      // database. A refresh reads only the first link, so another link goes by its version.
      return leftAlone(NOT_READ_YET);
    }
    if (nothingToSend) {
      if (reference !== zoteroReference(record) || reference.libraryId === "0") {
        await syncAfterSend({
          ...input,
          reference,
          verifiedLocalOwner,
          itemKey: current.key,
          sentVersion: current.version,
        });
      }
      return { ...summary, outcome: "unchanged", itemKey: current.key, message: null };
    }
    if (await hasOpenClash()) return clashOpen;
    // A refresh meanwhile may have read a change that this patch would undo.
    const now = await readScientSourceRecord(input.root, record.sourceId);
    if (
      !now?.externalReferences.some(
        (entry) =>
          entry.system === "zotero" &&
          entry.libraryId === reference.libraryId &&
          entry.itemKey === reference.itemKey &&
          entry.zoteroDigest === reference.zoteroDigest,
      )
    ) {
      return leftAlone(CHANGED_IN_ZOTERO);
    }
    const result = await library.updateItem(current.key, current.version, patch);
    if (result.outcome === "changed") return leftAlone(CHANGED_IN_ZOTERO);
    await syncAfterSend({
      ...input,
      reference,
      verifiedLocalOwner,
      itemKey: current.key,
      sentVersion: result.version,
    });
    return { ...summary, outcome: "updated", itemKey: current.key, message: null };
  }
  const itemType = zoteroItemTypeFor(record);
  // Zotero says which fields and roles the type has, so every detail goes where it belongs.
  const template = await library.itemTemplate(itemType);
  const data = {
    itemType,
    ...zoteroDataFromRecord({
      record,
      itemType,
      fields: template?.fields ?? zoteroCreateFields(itemType),
      ...(template ? { roles: template.roles } : {}),
      creating: true,
    }),
  };
  if (await hasOpenClash()) return clashOpen;
  const [created] = await library.createItems([data], writeToken(record, "item"));
  if (!created) {
    return {
      ...summary,
      outcome: "failed",
      itemKey: null,
      message: "zotero.org did not accept this source.",
    };
  }
  let createdItem = created.item;
  if (!createdItem) {
    try {
      createdItem = decodeZoteroRawItem({
        key: created.key,
        version: created.version,
        library: library.groupId
          ? { type: "group", id: Number(library.groupId) }
          : { type: "user", id: Number(library.account.userId) },
        data: { ...data, key: created.key, version: created.version },
      });
    } catch {
      createdItem = undefined;
    }
  }
  let createdNotes: Pick<ScientSourceZoteroSync, "note" | "zoteroNote" | "notes"> = {
    note: null,
    notes: [],
  };
  if (record.note?.trim()) {
    const noteHtml = zoteroNoteHtml(record.note);
    const [createdNote] = await library.createItems(
      [{ itemType: "note", parentItem: created.key, note: noteHtml }],
      writeToken(record, "note"),
    );
    if (createdNote) {
      const savedHtml = createdNote.item?.data.note ?? noteHtml;
      const convertedNote = zoteroNotesMarkdown([
        { itemKey: createdNote.key, html: savedHtml },
      ]).markdown;
      createdNotes = {
        note: record.note,
        ...(convertedNote !== record.note ? { zoteroNote: convertedNote } : {}),
        notes: zoteroNoteOriginals([
          {
            key: createdNote.key,
            data: { itemType: "note", note: savedHtml },
          },
        ]),
      };
    }
  }
  await syncAfterSend({
    ...input,
    itemKey: created.key,
    sentVersion: created.version,
    created: { ...(createdItem ? { item: createdItem } : {}), notes: createdNotes },
  });
  return { ...summary, outcome: "created", itemKey: created.key, message: null };
}

/**
 * One-way: creates or updates each source's item in the user's zotero.org library, or in a
 * group the key may write to. A source linked to another library gets a new item here and is
 * linked to it. An item changed in Zotero since Scient last read it is left alone and reported.
 */
export async function sendSourcesToZotero(input: {
  readonly root: ScientSourceStoreLocation;
  readonly sourceIds: ReadonlyArray<string>;
  readonly groupId?: string;
  /** Also each PDF the item lacks, for a source whose details were sent or already there. */
  readonly pdfs?: boolean;
  readonly actor: ScientSourceActor;
  readonly zotero: ZoteroAccess;
}): Promise<{ readonly items: ReadonlyArray<ScientSourceZoteroSendItem> }> {
  const { groupId } = input;
  if (groupId) {
    const groups = await listZoteroGroups(input.zotero, "web", { fresh: true });
    if (!groups.find((group) => group.groupId === groupId)?.canWrite) {
      throw new Error(
        "The Zotero key in Accounts cannot write to this group. It needs write access to the group, and the group must let you edit its library.",
      );
    }
  }
  const library = await zoteroWebLibrary(input.zotero, groupId ? { groupId } : { fresh: true });
  if (!groupId && !library.account.canWrite) {
    throw new Error(
      "The Zotero key in Accounts can only read. Create a zotero.org key that can write, then save it in Accounts.",
    );
  }
  const items: ScientSourceZoteroSendItem[] = [];
  const sourceIds = [...new Set(input.sourceIds)];
  // Said, not cut: a list past the limit used to lose its tail without a word.
  if (sourceIds.length > MAX_REFRESH_SOURCES) {
    throw new Error(`Send at most ${MAX_REFRESH_SOURCES} sources at a time.`);
  }
  for (const sourceId of sourceIds) {
    const record = await readScientSourceRecord(input.root, sourceId);
    if (!record) {
      items.push({
        sourceId,
        title: null,
        outcome: "failed",
        itemKey: null,
        message: "Not found.",
      });
      continue;
    }
    try {
      const item = await sendOne({
        root: input.root,
        record,
        library,
        actor: input.actor,
        zotero: input.zotero,
      });
      const placed =
        item.outcome === "created" || item.outcome === "updated" || item.outcome === "unchanged";
      const { itemKey } = item;
      const libraryId = libraryIdOfWeb(library);
      items.push(
        input.pdfs && placed && itemKey
          ? {
              ...item,
              pdfs: await oneSendPerItem(`${libraryId}\0${itemKey}`, () =>
                sendPdfs({ root: input.root, record, library, itemKey }),
              ),
            }
          : item,
      );
    } catch (error) {
      items.push({
        sourceId,
        title: record.title,
        outcome: "failed",
        itemKey: null,
        message: safeZoteroMessage(error),
      });
    }
  }
  return { items };
}
