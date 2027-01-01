// oxlint-disable effecttsgo/node-builtin-import -- Source keys and operation IDs use synchronous Node hashing like other Sources adds.
import * as NodeCrypto from "node:crypto";

import {
  detectSourceIdentifier,
  editorialStatusFromNotices,
  isbn13,
  normalizePersistentIdentifier,
  type ScientSourceActor,
  type ScientSourceCandidate,
  type ScientSourceIdentifier,
  type ScientSourceIdentifierAddItem,
  type ScientSourceRecord,
  sourceIdentifierLabel,
  sourceIdentifierRegistryName,
  workLevelIdentifierKey,
} from "@scientfactory/scient-sources";
import type { ScientSourceStoreLocation } from "@scientfactory/scient-sources/library-root";
import {
  importScientSource,
  listScientSourceRecords,
  readScientSourceIntakeAssessor,
} from "@scientfactory/scient-sources/store";
import * as Context from "effect/Context";

import { observeSourceImport, type SourceImportObserver } from "./SourceImportObservation.ts";
import { scheduleSourceCategorization, seedSourceCategories } from "./SourceCategories.ts";
import { enrichScientSourceCandidate } from "./SourceMetadataEnricher.ts";
import {
  applyResolvedSourceMetadata,
  resolveSourceIdentifierBatch,
  type ResearchKeys,
  type SourceIdentifierResolution,
} from "./SourceIdentifierResolver.ts";

export type ResolveSourceIdentifierBatch = (
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  keys?: ResearchKeys,
) => Promise<ReadonlyArray<SourceIdentifierResolution>>;

const ENRICH_PARALLEL = 4;

function identifierKey(identifier: ScientSourceIdentifier): string {
  return normalizePersistentIdentifier(identifier.scheme, identifier.value);
}

const isIsbn = (identifier: ScientSourceIdentifier) =>
  identifier.scheme.trim().toLowerCase() === "isbn";

/** A source named by identifiers alone: a whole book for ISBNs, otherwise of unknown type. */
export function identifierOnlyCandidate(
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  actor: ScientSourceActor,
): ScientSourceCandidate {
  const key = identifiers.map(identifierKey).toSorted().join("\0");
  return {
    sourceKey: `identifier_${NodeCrypto.createHash("sha256").update(key).digest("hex")}`,
    type: identifiers.length > 0 && identifiers.every(isIsbn) ? "book" : "other",
    customType: null,
    title: null,
    creators: [],
    issuedRaw: null,
    issuedYear: null,
    identifiers,
    abstract: null,
    containerTitle: null,
    publisher: null,
    volume: null,
    issue: null,
    pages: null,
    language: null,
    url: null,
    tags: [],
    externalReferences: [],
    fieldProvenance: [{ field: "identifiers", origin: actor, sourceField: null }],
    pdfAvailable: false,
    pdfFileName: null,
    pdfAttachmentCount: 0,
  };
}

/**
 * The one Library copy bare identifiers select, under the shared intake rule (a book's ISBN
 * selects a whole book, never a chapter): no registry call, so it works offline. Several copies
 * are not guessed between. The identifier list and agent citation fields both select here.
 */
export function selectIdentifierCopy(
  intake: Awaited<ReturnType<typeof readScientSourceIntakeAssessor>> | null,
  identifiers: ReadonlyArray<ScientSourceIdentifier>,
  actor: ScientSourceActor,
): ScientSourceRecord | undefined {
  if (!intake || identifiers.length === 0) return undefined;
  const keyOf = (identifier: ScientSourceIdentifier) =>
    isIsbn(identifier)
      ? isbn13(identifier.value)
      : workLevelIdentifierKey(identifier.scheme, identifier.value);
  const wanted = identifiers.map((identifier) => ({
    isbn: isIsbn(identifier),
    key: keyOf(identifier),
  }));
  if (wanted.some(({ key }) => key === null)) return undefined;
  const carriers = intake.existing.filter((record) =>
    wanted.some(
      ({ isbn, key }) =>
        (!isbn || record.type === "book") && record.identifiers.some((own) => keyOf(own) === key),
    ),
  );
  if (carriers.length !== 1) return undefined;
  const duplicate = intake.assess(identifierOnlyCandidate(identifiers, actor));
  if (duplicate.kind !== "same-identifier" && duplicate.kind !== "same-origin") return undefined;
  return intake.existing.find((record) => record.sourceId === duplicate.matchingSourceIds[0]);
}

type Step =
  | { readonly kind: "done"; readonly item: ScientSourceIdentifierAddItem }
  | {
      readonly kind: "resolve";
      readonly input: string;
      readonly identifier: ScientSourceIdentifier;
    };

function existingItem(
  input: string,
  identifier: ScientSourceIdentifier,
  record: ScientSourceRecord | undefined,
  possible: boolean,
): ScientSourceIdentifierAddItem {
  return {
    input,
    identifier,
    outcome: "duplicate",
    sourceId: record?.sourceId ?? null,
    title: record?.title ?? null,
    ...(record?.verification ? { verification: record.verification.state } : {}),
    ...(possible ? { possibleMatch: true as const } : {}),
    message: possible
      ? "A source with the same title, first author and year is already in the Library."
      : "Already in the Library.",
  };
}

/**
 * Adds one source per DOI, PMID, arXiv ID or ISBN. One the Library already holds once is that
 * copy, offline too; any other is resolved first, and only a found identifier is added, with its
 * registry metadata, as verified. Entries that are
 * not identifiers, do not exist, or cannot be checked right now are reported, not added.
 */
export async function addScientSourcesByIdentifier(
  input: {
    readonly root: ScientSourceStoreLocation;
    readonly entries: ReadonlyArray<string>;
    readonly actor: ScientSourceActor;
    readonly enrich?: boolean;
    readonly allowPossibleMetadataMatch?: boolean;
    readonly resolveIdentifiers?: ResolveSourceIdentifierBatch;
  },
  observer?: SourceImportObserver,
): Promise<ReadonlyArray<ScientSourceIdentifierAddItem>> {
  // A Library not created yet has no copies to select.
  const intake = await readScientSourceIntakeAssessor(input.root).catch(() => null);
  const firstByKey = new Map<string, number>();
  const steps = input.entries.map(
    (
      entry,
      index,
    ): Step | { readonly kind: "repeat"; readonly of: number; readonly input: string } => {
      const text = entry.trim();
      const identifier = detectSourceIdentifier(text);
      if (!identifier) {
        return {
          kind: "done",
          item: {
            input: text,
            identifier: null,
            outcome: "unrecognized",
            sourceId: null,
            title: null,
            message: "Not a DOI, PMID, arXiv ID or ISBN.",
          },
        };
      }
      const key = identifierKey(identifier);
      const first = firstByKey.get(key);
      if (first !== undefined) return { kind: "repeat", of: first, input: text };
      firstByKey.set(key, index);
      const copy = selectIdentifierCopy(intake, [identifier], input.actor);
      if (copy) return { kind: "done", item: existingItem(text, identifier, copy, false) };
      return { kind: "resolve", input: text, identifier };
    },
  );

  const toResolve = steps.flatMap((step) => (step.kind === "resolve" ? [step] : []));
  const resolutions = await (input.resolveIdentifiers ?? resolveSourceIdentifierBatch)(
    toResolve.map((step) => step.identifier),
  );
  const resolutionByKey = new Map(
    toResolve.map((step, index) => [identifierKey(step.identifier), resolutions[index]]),
  );

  const found = toResolve.flatMap((step) => {
    const resolution = resolutionByKey.get(identifierKey(step.identifier));
    return resolution?.status === "found"
      ? [
          {
            step,
            candidate: applyResolvedSourceMetadata(
              identifierOnlyCandidate([step.identifier], input.actor),
              resolution,
            ),
            resolution,
          },
        ]
      : [];
  });
  const enriched = new Map<string, ScientSourceCandidate>();
  for (let start = 0; start < found.length; start += ENRICH_PARALLEL) {
    const batch = found.slice(start, start + ENRICH_PARALLEL);
    const candidates = await Promise.all(
      batch.map(({ candidate }) =>
        input.enrich ? enrichScientSourceCandidate(candidate).catch(() => candidate) : candidate,
      ),
    );
    batch.forEach(({ step }, index) => {
      const candidate = candidates[index];
      if (candidate) enriched.set(identifierKey(step.identifier), candidate);
    });
  }

  const operationId = `${input.actor}_${NodeCrypto.randomUUID()}`;
  const results: Array<ScientSourceIdentifierAddItem> = [];
  for (const step of steps) {
    if (step.kind === "done") {
      results.push(step.item);
      continue;
    }
    if (step.kind === "repeat") {
      const first = results[step.of];
      if (first) {
        results.push(
          first.outcome === "imported"
            ? {
                ...first,
                input: step.input,
                outcome: "duplicate",
                message: "Listed twice; added once.",
              }
            : { ...first, input: step.input },
        );
      }
      continue;
    }
    const key = identifierKey(step.identifier);
    const resolution = resolutionByKey.get(key);
    if (resolution?.status !== "found") {
      const missing =
        (resolution?.status === "not-found" ? resolution.named : undefined) ?? step.identifier;
      const registry = sourceIdentifierRegistryName(missing);
      results.push({
        input: step.input,
        identifier: step.identifier,
        outcome: resolution?.status === "not-found" ? "identifier-not-found" : "unavailable",
        sourceId: null,
        title: null,
        message:
          resolution?.status === "not-found"
            ? `The ${sourceIdentifierLabel(missing)} does not exist at ${registry}.`
            : `${registry} could not be reached, so nothing was added. Try again later.`,
      });
      continue;
    }
    const candidate =
      enriched.get(key) ??
      applyResolvedSourceMetadata(
        identifierOnlyCandidate([step.identifier], input.actor),
        resolution,
      );
    const imported = await observeSourceImport(
      observer,
      () =>
        importScientSource({
          root: input.root,
          operationId,
          candidate,
          actor: input.actor,
          intake: "identifier",
          // A work only a catalogue has is not registry-verified.
          verification: resolution.catalogueOnly
            ? { state: "unverified" }
            : {
                state: "verified",
                identifier: resolution.identifier,
                checkedAt: resolution.retrievedAt,
              },
          ...(!resolution.catalogueOnly && resolution.metadata.editorialNotices
            ? {
                editorialStatus: editorialStatusFromNotices(
                  resolution.metadata.editorialNotices,
                  resolution.retrievedAt,
                ),
              }
            : {}),
          allowPossibleMetadataMatch: input.allowPossibleMetadataMatch ?? false,
        }),
      (result) => (result.outcome === "imported" ? "imported" : "skipped"),
    );
    if (imported.outcome === "imported" && imported.record) {
      seedSourceCategories(input.root, imported.record.sourceId, resolution.metadata.topics);
      results.push({
        input: step.input,
        identifier: step.identifier,
        outcome: "imported",
        sourceId: imported.record.sourceId,
        title: imported.record.title,
        verification: resolution.catalogueOnly ? "unverified" : "verified",
        message: null,
      });
      continue;
    }
    const matching = imported.duplicate.matchingSourceIds[0];
    const record = matching
      ? (await listScientSourceRecords(input.root)).find((entry) => entry.sourceId === matching)
      : undefined;
    results.push(
      existingItem(
        step.input,
        step.identifier,
        record,
        imported.duplicate.kind === "possible-metadata-match",
      ),
    );
  }
  if (results.some((item) => item.outcome === "imported")) {
    void scheduleSourceCategorization(input.root);
  }
  return results;
}

export const SourceIdentifierBatchLookup = Context.Reference<ResolveSourceIdentifierBatch>(
  "scient/sources/SourceIdentifierBatchLookup",
  {
    defaultValue: () => (identifiers, keys) =>
      resolveSourceIdentifierBatch(identifiers, keys ? { keys } : {}),
  },
);

/** "Added 2 of 4. 1 already in the Library. 1 not found.", for people and agents. */
export function summarizeIdentifierAdd(
  results: ReadonlyArray<ScientSourceIdentifierAddItem>,
): string {
  const count = (outcome: ScientSourceIdentifierAddItem["outcome"]) =>
    results.filter((item) => item.outcome === outcome).length;
  const parts = [
    `Added ${count("imported")} of ${results.length}.`,
    ...(
      [
        ["duplicate", "already in the Library"],
        ["identifier-not-found", "not found"],
        ["unavailable", "could not be checked now"],
        ["unrecognized", "not an identifier"],
      ] as const
    ).flatMap(([outcome, label]) => {
      const total = count(outcome);
      return total > 0 ? [`${total} ${label}.`] : [];
    }),
  ];
  return parts.join(" ");
}
