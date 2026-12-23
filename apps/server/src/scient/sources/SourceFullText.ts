// oxlint-disable effecttsgo/node-builtin-import -- This owned Promise-based Sources module reads project PDFs through the store boundary.
// oxlint-disable effecttsgo/global-date -- Stored text carries an interoperable ISO extraction time.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import {
  fullTextHasText,
  fullTextMayMatch,
  fullTextPassage,
  locateFullTextQuote,
  parseFullTextQuery,
  searchFullText,
  summarizeFullTextWords,
  SCIENT_SOURCE_FULL_TEXT_LIMITS,
  SCIENT_SOURCE_FULL_TEXT_PROFILE,
  type FullTextRange,
  type FullTextWordSummary,
  type ScientSourceExtractedFullText,
  type ScientSourceFullText,
  type ScientSourceFullTextPage,
} from "@scientfactory/scient-sources/full-text";
import {
  listScientSourceFullTextHashes,
  readScientSourceFullText,
  removeScientSourceFullText,
  scientSourceFullTextByteLength,
  writeScientSourceFullText,
} from "@scientfactory/scient-sources/full-text-store";
import { selectScientSourceMaterial } from "@scientfactory/scient-sources/material-selection";
import type { ScientSourceStoreLocation } from "@scientfactory/scient-sources/library-root";
import {
  listScientSourceRecords,
  readScientSourceAttachmentPdf,
  readScientSourcePdfBytes,
  readScientSourceRecord,
} from "@scientfactory/scient-sources/store";
import type { ScientSourceAttachment, ScientSourceRecord } from "@scientfactory/scient-sources";
import * as Predicate from "effect/Predicate";

import { makeCoalescingPass } from "./keyedLanes.ts";
import { makeSourceFullTextCache, sourceFullTextEntry } from "./SourceFullTextCache.ts";
import {
  canonicalScientSourceLocation,
  scientSourceStoreKey,
  scientSourceStorePdfPath,
} from "./SourcesBackend.ts";

const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const MAX_FAILURE_BYTES = 4_096;
const MAX_PDF_BYTES = 512 * 1024 * 1024;

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfJs: Promise<PdfJs> | null = null;
const loadPdfJs = () => (pdfJs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));

async function sourceFullTextExtractorVersion(): Promise<string> {
  return (await loadPdfJs()).version;
}

/** Same profile as the reader's text layer: raw item strings, a newline after `hasEOL` items. */
function pageText(items: ReadonlyArray<unknown>): string {
  return items
    .map((item) =>
      Predicate.hasProperty(item, "str") && Predicate.isString(item.str)
        ? item.str + (Predicate.hasProperty(item, "hasEOL") && item.hasEOL === true ? "\n" : "")
        : "",
    )
    .join("");
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

interface PdfMaterialIdentity {
  readonly sha256: string;
  readonly byteLength: number;
}

async function failedText(
  material: PdfMaterialIdentity,
  reason: "unreadable" | "too-large",
): Promise<ScientSourceFullText> {
  return {
    formatVersion: 1,
    outcome: "failed",
    sha256: material.sha256,
    byteLength: material.byteLength,
    extractor: { name: "pdfjs", version: await sourceFullTextExtractorVersion() },
    failedAt: new Date().toISOString(),
    reason,
  };
}

/**
 * Reads the text of every page of PDF bytes already checked against their
 * hash. A page that cannot be read is kept empty and marks the result
 * incomplete, so one damaged page does not hide the rest.
 */
export async function extractSourcePdfFullText(
  input: PdfMaterialIdentity & { readonly data: Uint8Array },
): Promise<ScientSourceFullText> {
  const { getDocument, version } = await loadPdfJs();
  const extractor = { name: "pdfjs" as const, version };
  if (input.byteLength > MAX_PDF_BYTES) return failedText(input, "too-large");
  const task = getDocument({
    data: input.data,
    disableAutoFetch: true,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  try {
    const document = await task.promise;
    try {
      const pages: ScientSourceFullTextPage[] = [];
      let complete = document.numPages <= SCIENT_SOURCE_FULL_TEXT_LIMITS.pages;
      let characters = 0;
      const pageCount = Math.min(document.numPages, SCIENT_SOURCE_FULL_TEXT_LIMITS.pages);
      for (let number = 1; number <= pageCount; number += 1) {
        await yieldToEventLoop();
        try {
          const page = await document.getPage(number);
          try {
            const content = await page.getTextContent({
              includeMarkedContent: true,
              disableNormalization: true,
            });
            let text = pageText(content.items);
            if (characters + text.length > SCIENT_SOURCE_FULL_TEXT_LIMITS.characters) {
              text = "";
              complete = false;
            }
            characters += text.length;
            const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = page.view;
            pages.push({
              page: number,
              text,
              viewBox: [x1, y1, x2, y2],
              rotation: page.rotate,
              userUnit: page.userUnit,
            });
          } finally {
            page.cleanup();
          }
        } catch {
          complete = false;
          pages.push({ page: number, text: "", viewBox: [0, 0, 0, 0], rotation: 0, userUnit: 1 });
        }
      }
      return {
        formatVersion: 1,
        outcome: "extracted",
        sha256: input.sha256,
        byteLength: input.byteLength,
        profile: SCIENT_SOURCE_FULL_TEXT_PROFILE,
        extractor,
        extractedAt: new Date().toISOString(),
        pageCount: document.numPages,
        complete,
        pages,
      };
    } finally {
      await document.cleanup();
    }
  } catch {
    return failedText(input, "unreadable");
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/** Extracts a PDF file's text after reading its bytes once and checking them against the expected hash. */
async function extractSourcePdfFileFullText(
  input: PdfMaterialIdentity & { readonly pdfPath: string },
): Promise<ScientSourceFullText> {
  if (input.byteLength > MAX_PDF_BYTES) return failedText(input, "too-large");
  const data = await readScientSourcePdfBytes(input.pdfPath, input).catch(() => null);
  return data ? extractSourcePdfFullText({ ...input, data }) : failedText(input, "unreadable");
}

/**
 * A PDF's page texts in the reader's profile, for placing a quote: the stored full text when
 * it is complete, else read from the file now. Null when the PDF has no readable text.
 */
export async function readSourcePdfPageTexts(
  textStore: ScientSourceStoreLocation,
  pdf: PdfMaterialIdentity & { readonly pdfPath: string },
): Promise<{
  readonly extractorVersion: string;
  readonly pages: ReadonlyArray<ScientSourceFullTextPage>;
} | null> {
  const stored = await readScientSourceFullText(textStore, pdf.sha256).catch(() => null);
  const text =
    stored?.outcome === "extracted" && stored.complete
      ? stored
      : await extractSourcePdfFileFullText(pdf);
  if (text.outcome !== "extracted") return null;
  return { extractorVersion: text.extractor.version, pages: text.pages };
}

async function extractMaterialText(
  root: ScientSourceStoreLocation,
  material: LibraryMaterial,
): Promise<ScientSourceFullText> {
  if (material.byteLength > MAX_PDF_BYTES) return failedText(material, "too-large");
  const data = await readScientSourceAttachmentPdf(root, material.attachment).catch(() => null);
  return data
    ? extractSourcePdfFullText({ ...material, data })
    : failedText(material, "unreadable");
}

interface LibraryMaterial {
  readonly sha256: string;
  readonly byteLength: number;
  readonly attachment: ScientSourceAttachment;
  readonly sources: ReadonlyArray<{
    readonly record: ScientSourceRecord;
    readonly attachmentId: string;
  }>;
}

function pdfAttachments(record: ScientSourceRecord): ReadonlyArray<ScientSourceAttachment> {
  return record.attachments.filter(
    (attachment) =>
      attachment.kind === "pdf" &&
      attachment.mediaType === "application/pdf" &&
      SHA256_PATTERN.test(attachment.sha256),
  );
}

function libraryMaterials(
  records: ReadonlyArray<ScientSourceRecord>,
): Map<string, LibraryMaterial> {
  const materials = new Map<string, LibraryMaterial>();
  for (const record of records) {
    for (const attachment of pdfAttachments(record)) {
      const existing = materials.get(attachment.sha256);
      const source = { record, attachmentId: attachment.attachmentId };
      materials.set(attachment.sha256, {
        sha256: attachment.sha256,
        byteLength: attachment.byteLength,
        attachment: existing?.attachment ?? attachment,
        sources: [...(existing?.sources ?? []), source],
      });
    }
  }
  return materials;
}

// One PDF is parsed at a time across all projects: extraction is CPU-bound and
// shares the server's event loop with interactive requests.
let extractionLane: Promise<unknown> = Promise.resolve();
const extractionsInFlight = new Map<string, Promise<ScientSourceFullText>>();

function inLane<A>(run: () => Promise<A>): Promise<A> {
  const next = extractionLane.catch(() => undefined).then(run);
  extractionLane = next.catch(() => undefined);
  return next;
}

// Complete text never changes for a hash, so it and its folded pages are cached by hash across
// projects. A reading that missed pages is one store's own: another may hold the whole text.
const textCache = makeSourceFullTextCache();

/**
 * What each stored text holds, by hash, kept for every text the cache has seen: the cache keeps
 * only some texts, and a search leaves unread the texts its terms cannot be in.
 */
const storedSummaries = new Map<
  string,
  { readonly hasText: boolean; readonly words: FullTextWordSummary }
>();

const cacheText = (text: ScientSourceExtractedFullText) => {
  if (!text.complete) return sourceFullTextEntry(text);
  const entry = textCache.add(text);
  if (!storedSummaries.has(text.sha256)) {
    storedSummaries.set(text.sha256, {
      hasText: fullTextHasText(text),
      words: summarizeFullTextWords(entry.document),
    });
  }
  return entry;
};

// Text read for a caller that may not write. It stays out of `textCache`, whose
// entries count as stored, so a later indexing pass still writes it.
const unsavedTextCache = makeSourceFullTextCache({ maxCost: 12_000_000, maxEntries: 2 });

const searchDocumentFor = (text: ScientSourceExtractedFullText) => {
  const unsaved = unsavedTextCache.get(text.sha256);
  return (unsaved?.text === text ? unsaved : cacheText(text)).document;
};

/** `persist: false` is for a caller that may not write: no text is stored and no indexing pass starts. */
interface SourceFullTextPersistence {
  readonly persist?: boolean;
}

/**
 * Cached texts and summaries are shared by hash across stores, so each stands for a store's text
 * only while that store's file is there: one deleted, or never written in this store, is pending.
 */
async function storedTextFileExists(
  root: ScientSourceStoreLocation,
  sha256: string,
): Promise<boolean> {
  return (await scientSourceFullTextByteLength(root, sha256).catch(() => null)) !== null;
}

async function readStoredText(
  root: ScientSourceStoreLocation,
  sha256: string,
): Promise<ScientSourceFullText | null> {
  const cached = textCache.get(sha256);
  if (cached && (await storedTextFileExists(root, sha256))) return cached.text;
  const text = await readScientSourceFullText(root, sha256);
  if (text?.outcome === "extracted") cacheText(text);
  return text;
}

async function needsExtraction(text: ScientSourceFullText | null): Promise<boolean> {
  if (text === null) return true;
  // A failure is retried once the extractor changes; extracted text stays valid.
  return (
    text.outcome === "failed" && text.extractor.version !== (await sourceFullTextExtractorVersion())
  );
}

/** The text for one material, extracting it first when it is missing; stored unless `persist` is false. */
async function ensureMaterialText(
  root: ScientSourceStoreLocation,
  material: LibraryMaterial,
  persist = true,
): Promise<ScientSourceFullText> {
  const key = `${scientSourceStoreKey(root)}\0${material.sha256}\0${persist}`;
  const inFlight = extractionsInFlight.get(key);
  if (inFlight) return inFlight;
  const run = (async () => {
    const stored = await readStoredText(root, material.sha256);
    if (stored && !(await needsExtraction(stored))) return stored;
    const unsaved = persist ? undefined : unsavedTextCache.get(material.sha256);
    if (unsaved) return unsaved.text;
    return inLane(async () => {
      const again = await readStoredText(root, material.sha256);
      if (again && !(await needsExtraction(again))) return again;
      const text = await extractMaterialText(root, material);
      if (!persist) {
        if (text.outcome === "extracted") unsavedTextCache.add(text);
        return text;
      }
      await writeScientSourceFullText(root, text);
      if (text.outcome === "extracted") cacheText(text);
      return text;
    });
  })();
  extractionsInFlight.set(key, run);
  try {
    return await run;
  } finally {
    extractionsInFlight.delete(key);
  }
}

async function pdfFileExists(root: ScientSourceStoreLocation, sha256: string): Promise<boolean> {
  try {
    const stats = await NodeFSP.lstat(scientSourceStorePdfPath(root, sha256));
    return stats.isFile();
  } catch {
    return false;
  }
}

/** Extracts every library PDF that has no stored text, then drops text whose PDF is gone. */
export async function indexSourceFullText(root: ScientSourceStoreLocation): Promise<void> {
  const resolvedRoot = await canonicalScientSourceLocation(root);
  const materials = libraryMaterials(await listScientSourceRecords(resolvedRoot));
  for (const material of materials.values()) {
    // Only a missing file or a small one (a recorded failure) can need work, so a
    // pass over an indexed library reads no text.
    const stored = await scientSourceFullTextByteLength(resolvedRoot, material.sha256).catch(
      () => null,
    );
    if (stored !== null && stored > MAX_FAILURE_BYTES) continue;
    await ensureMaterialText(resolvedRoot, material).catch(() => undefined);
  }
  for (const sha256 of await listScientSourceFullTextHashes(resolvedRoot)) {
    if (!materials.has(sha256) && !(await pdfFileExists(resolvedRoot, sha256))) {
      await removeScientSourceFullText(resolvedRoot, sha256).catch(() => undefined);
    }
  }
}

const indexingPass = makeCoalescingPass();

/** Starts a background indexing pass, or queues one more after the running pass. */
export function scheduleSourceFullTextIndexing(root: ScientSourceStoreLocation): Promise<void> {
  return indexingPass(scientSourceStoreKey(root), () =>
    indexSourceFullText(root).catch(() => undefined),
  );
}

export interface SourceFullTextStatus {
  /** Distinct PDFs in the library. */
  readonly pdfs: number;
  readonly searchable: number;
  /** Not read yet; a background pass is running. */
  readonly pending: number;
  /** Read, but no text layer (often a scan). */
  readonly withoutText: number;
  readonly unreadable: number;
}

/** The texts not summarized yet are read; `summarized` are extracted texts left unread. */
async function storedTexts(
  root: ScientSourceStoreLocation,
  materials: Map<string, LibraryMaterial>,
) {
  const texts = new Map<string, ScientSourceFullText | null>();
  const summarized: string[] = [];
  const hashes = [...materials.keys()];
  const present = new Set<string>();
  for (let start = 0; start < hashes.length; start += 64) {
    const batch = hashes.slice(start, start + 64).filter((sha256) => storedSummaries.has(sha256));
    const found = await Promise.all(batch.map((sha256) => storedTextFileExists(root, sha256)));
    for (const [index, sha256] of batch.entries()) if (found[index]) present.add(sha256);
  }
  const unread: string[] = [];
  for (const sha256 of hashes) (present.has(sha256) ? summarized : unread).push(sha256);
  // Read a few at a time, kept in order; a failure is the first one in that order.
  for (let start = 0; start < unread.length; start += 16) {
    const batch = unread.slice(start, start + 16);
    const read = await Promise.allSettled(batch.map((sha256) => readStoredText(root, sha256)));
    for (const [index, sha256] of batch.entries()) {
      const result = read[index]!;
      if (result.status === "rejected") throw result.reason;
      texts.set(sha256, result.value);
    }
  }
  const values = [...texts.values()];
  const withText = summarized.filter((sha256) => storedSummaries.get(sha256)!.hasText).length;
  const status: SourceFullTextStatus = {
    pdfs: materials.size,
    searchable:
      withText +
      values.filter((text) => text?.outcome === "extracted" && fullTextHasText(text)).length,
    pending: values.filter((text) => text === null).length,
    withoutText:
      summarized.length -
      withText +
      values.filter((text) => text?.outcome === "extracted" && !fullTextHasText(text)).length,
    unreadable: values.filter((text) => text?.outcome === "failed").length,
  };
  return { texts, summarized, status };
}

export interface SourceFullTextSearchHit {
  readonly sourceId: string;
  readonly attachmentId: string;
  readonly fileName: string;
  readonly title: string | null;
  readonly page: number;
  /** Offsets of the match in the page's stored text. */
  readonly start: number;
  readonly end: number;
  readonly passage: string;
  readonly matchedTerms: ReadonlyArray<string>;
  /** The match as a reader text selector, so a reader can find and show it. */
  readonly selector: {
    readonly extractorVersion: string;
    readonly viewBox: readonly [number, number, number, number];
    readonly rotation: number;
    readonly userUnit: number;
    readonly pageTextHash: string;
    readonly quote: string;
    readonly prefix: string;
    readonly suffix: string;
  };
}

const textHash = (text: string) =>
  NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");

export async function searchSourceFullText(
  input: SourceFullTextPersistence & {
    readonly root: ScientSourceStoreLocation;
    readonly query: string;
    readonly limit: number;
    readonly sourceIds?: ReadonlyArray<string>;
  },
): Promise<{
  readonly hits: ReadonlyArray<SourceFullTextSearchHit>;
  readonly status: SourceFullTextStatus;
}> {
  const root = await canonicalScientSourceLocation(input.root);
  const records = await listScientSourceRecords(root);
  const wanted = input.sourceIds ? new Set(input.sourceIds) : null;
  const scoped = wanted ? records.filter((record) => wanted.has(record.sourceId)) : records;
  const materials = libraryMaterials(scoped);
  const { texts, summarized, status } = await storedTexts(root, materials);
  if (status.pending > 0 && input.persist !== false) void scheduleSourceFullTextIndexing(root);
  const query = parseFullTextQuery(input.query);
  const extracted = [...texts.values()].filter(
    (text): text is ScientSourceExtractedFullText => text?.outcome === "extracted",
  );
  const corpusSize = extracted.length + summarized.length;
  for (const sha256 of summarized) {
    if (!fullTextMayMatch(storedSummaries.get(sha256)!.words, query)) continue;
    const text = await readStoredText(root, sha256);
    texts.set(sha256, text);
    if (text?.outcome === "extracted") extracted.push(text);
  }
  const hits = searchFullText(extracted.map(searchDocumentFor), query, {
    limit: input.limit,
    perDocument: 3,
    corpusSize,
  });
  return {
    status,
    hits: hits.flatMap((hit) => {
      const material = materials.get(hit.key);
      const text = texts.get(hit.key);
      const page =
        text?.outcome === "extracted"
          ? text.pages.find((entry) => entry.page === hit.page)
          : undefined;
      const source = material?.sources[0];
      if (!material || !page || text?.outcome !== "extracted" || !source) return [];
      const passage = fullTextPassage(page.text, hit);
      const { context } = SCIENT_SOURCE_FULL_TEXT_LIMITS;
      return [
        {
          sourceId: source.record.sourceId,
          attachmentId: source.attachmentId,
          fileName: material.attachment.fileName,
          title: source.record.title,
          page: hit.page,
          start: passage.start,
          end: passage.end,
          passage: passage.passage,
          matchedTerms: hit.matchedTerms,
          selector: {
            extractorVersion: text.extractor.version,
            viewBox: page.viewBox,
            rotation: page.rotation,
            userUnit: page.userUnit,
            pageTextHash: textHash(page.text),
            quote: page.text.slice(passage.start, passage.end),
            prefix: page.text.slice(Math.max(0, passage.start - context), passage.start),
            suffix: page.text.slice(passage.end, passage.end + context),
          },
        },
      ];
    }),
  };
}

export type SourceTextReadResult =
  | {
      readonly outcome: "read";
      readonly attachmentId: string;
      readonly pageCount: number;
      readonly complete: boolean;
      readonly pages: ReadonlyArray<{ readonly page: number; readonly text: string }>;
      readonly nextPage: number | null;
    }
  | { readonly outcome: "no-text" | "unreadable"; readonly attachmentId: string }
  | { readonly outcome: "no-pdf" | "source-not-found" }
  | {
      readonly outcome: "choose-pdf";
      readonly attachments: ReadonlyArray<{
        readonly attachmentId: string;
        readonly fileName: string;
      }>;
    };

/** Pages of one source PDF's text, extracting it now if the background pass has not reached it. */
export async function readSourceText(
  input: SourceFullTextPersistence & {
    readonly root: ScientSourceStoreLocation;
    readonly sourceId: string;
    readonly attachmentId?: string;
    readonly fromPage: number;
    readonly maxCharacters: number;
  },
): Promise<SourceTextReadResult> {
  const root = await canonicalScientSourceLocation(input.root);
  const record = await readScientSourceRecord(root, input.sourceId);
  if (!record) return { outcome: "source-not-found" };
  const attachments = pdfAttachments(record);
  const selection = selectScientSourceMaterial({
    materials: attachments,
    ...(input.attachmentId ? { requestedAttachmentId: input.attachmentId } : {}),
  });
  if (selection._tag === "SeveralMaterials") {
    return {
      outcome: "choose-pdf",
      attachments: selection.materials.map(({ attachmentId, fileName }) => ({
        attachmentId,
        fileName,
      })),
    };
  }
  if (selection._tag !== "Selected") return { outcome: "no-pdf" };
  const attachment = selection.material;
  const material = libraryMaterials([record]).get(attachment.sha256)!;
  const text = await ensureMaterialText(root, material, input.persist !== false);
  if (text.outcome === "failed")
    return { outcome: "unreadable", attachmentId: attachment.attachmentId };
  if (!fullTextHasText(text)) return { outcome: "no-text", attachmentId: attachment.attachmentId };
  const pages: { page: number; text: string }[] = [];
  let characters = 0;
  let nextPage: number | null = null;
  for (const page of text.pages) {
    if (page.page < input.fromPage) continue;
    if (pages.length > 0 && characters + page.text.length > input.maxCharacters) {
      nextPage = page.page;
      break;
    }
    // A page is never cut: one longer than the budget comes back whole, alone.
    pages.push({ page: page.page, text: page.text });
    characters += page.text.length;
  }
  return {
    outcome: "read",
    attachmentId: attachment.attachmentId,
    pageCount: text.pageCount,
    complete: text.complete,
    pages,
    nextPage,
  };
}

const hasReadableText = (
  text: ScientSourceFullText | null | undefined,
): text is ScientSourceExtractedFullText => text?.outcome === "extracted" && fullTextHasText(text);

/** Which reading of one PDF says most: whole text, some of it, none yet, or none to be had. */
const readingRank = (text: ScientSourceFullText | null) =>
  hasReadableText(text) ? (text.complete ? 3 : 2) : text === null ? 1 : 0;

export type SourceQuoteCheck =
  | {
      readonly outcome: "exact" | "normalized";
      readonly sourceId: string;
      readonly attachmentId: string;
      readonly ranges: ReadonlyArray<FullTextRange>;
      readonly text: string;
      readonly prefix: string;
      readonly suffix: string;
    }
  | { readonly outcome: "ambiguous"; readonly sourceIds: ReadonlyArray<string> }
  | {
      readonly outcome: "not-found";
      readonly closest: ReadonlyArray<{
        readonly sourceId: string;
        readonly page: number;
        readonly passage: string;
      }>;
    }
  | { readonly outcome: "not-indexed"; readonly pending: number }
  | { readonly outcome: "no-text" | "source-not-found" };

/**
 * Checks quotes against stored text. With a source, its PDFs are read now if
 * needed; without one, the whole library is searched and a quote found in
 * several sources is ambiguous. A second store's PDFs are weighed with the
 * first's, so a quote is unique, or absent, only when it is so in both.
 */
export async function checkSourceQuotes(
  input: SourceFullTextPersistence & {
    readonly root: ScientSourceStoreLocation;
    readonly quotes: ReadonlyArray<{ readonly quote: string; readonly sourceId?: string }>;
    /** Where a quote without its own source is looked for; the whole store otherwise. */
    readonly sourceIds?: ReadonlyArray<string>;
    readonly beside?: SourceFullTextPersistence & {
      readonly root: ScientSourceStoreLocation;
      /** The ID a named source has in this store. */
      readonly idOf: (sourceId: string) => string;
    };
  },
): Promise<ReadonlyArray<SourceQuoteCheck>> {
  const stores = await Promise.all(
    [
      { ...input, idOf: (sourceId: string) => sourceId },
      ...(input.beside ? [input.beside] : []),
    ].map(async (store) => {
      const root = await canonicalScientSourceLocation(store.root);
      return {
        root,
        idOf: store.idOf,
        persist: store.persist !== false,
        records: await listScientSourceRecords(root),
      };
    }),
  );
  const within = input.sourceIds ? new Set(input.sourceIds) : null;
  const results: SourceQuoteCheck[] = [];
  for (const { quote, sourceId } of input.quotes) {
    const scoped = stores.map(({ records, idOf }, index) =>
      sourceId !== undefined
        ? records.filter((record) => record.sourceId === idOf(sourceId))
        : within && index === 0
          ? records.filter((record) => within.has(record.sourceId))
          : records,
    );
    if (sourceId !== undefined && scoped.every((records) => records.length === 0)) {
      results.push({ outcome: "source-not-found" });
      continue;
    }
    const materials = libraryMaterials(scoped.flat());
    const texts = new Map<string, ScientSourceFullText | null>();
    const awaiting = new Set<(typeof stores)[number]>();
    for (const [index, store] of stores.entries()) {
      for (const material of libraryMaterials(scoped[index]!).values()) {
        const held = texts.get(material.sha256);
        if (held !== undefined && readingRank(held) === 3) continue;
        const text =
          sourceId === undefined
            ? await readStoredText(store.root, material.sha256)
            : await ensureMaterialText(store.root, material, store.persist).catch(() => null);
        // One store's failed or partial reading never hides the other's, or that it is pending.
        if (held === undefined || readingRank(text) > readingRank(held))
          texts.set(material.sha256, text);
        if (!text) awaiting.add(store);
      }
    }
    const extracted = [...texts.values()].filter(hasReadableText);
    const located = extracted.flatMap((text) => {
      const location = locateFullTextQuote(text.pages, quote);
      return location._tag === "NotFound" ? [] : [{ text, location }];
    });
    const sourcesOf = (sha256: string) => materials.get(sha256)?.sources ?? [];
    const only = located.length === 1 ? located[0]! : null;
    if (only && only.location._tag === "Found") {
      const source = sourcesOf(only.text.sha256)[0]!;
      results.push({
        outcome: only.location.match,
        sourceId: source.record.sourceId,
        attachmentId: source.attachmentId,
        ranges: only.location.ranges,
        text: only.location.text,
        prefix: only.location.prefix,
        suffix: only.location.suffix,
      });
      continue;
    }
    if (located.length > 0) {
      results.push({
        outcome: "ambiguous",
        sourceIds: [
          ...new Set(
            located.flatMap(({ text }) =>
              sourcesOf(text.sha256).map((source) => source.record.sourceId),
            ),
          ),
        ],
      });
      continue;
    }
    const pending = [...texts.values()].filter((text) => text === null).length;
    if (pending > 0 && sourceId === undefined) {
      for (const store of awaiting)
        if (store.persist) void scheduleSourceFullTextIndexing(store.root);
      results.push({ outcome: "not-indexed", pending });
      continue;
    }
    if (extracted.length === 0) {
      results.push({ outcome: "no-text" });
      continue;
    }
    const closest = searchFullText(extracted.map(searchDocumentFor), parseFullTextQuery(quote), {
      limit: 2,
      perDocument: 1,
    }).flatMap((hit) => {
      const text = extracted.find((entry) => entry.sha256 === hit.key);
      const page = text?.pages.find((entry) => entry.page === hit.page);
      const source = sourcesOf(hit.key)[0];
      return page && source
        ? [
            {
              sourceId: source.record.sourceId,
              page: hit.page,
              passage: fullTextPassage(page.text, hit).passage,
            },
          ]
        : [];
    });
    results.push({ outcome: "not-found", closest });
  }
  return results;
}
