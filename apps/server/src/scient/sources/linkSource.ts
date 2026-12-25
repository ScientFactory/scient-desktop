import {
  detectSourceIdentifier,
  normalizePersistentIdentifier,
  scientSourceSummaryFromRecord,
  sourceMetadataKey,
  workLevelIdentifierKey,
  type ScientSourceRecord,
} from "@scientfactory/scient-sources";
import { resolveScientProjectSources } from "@scientfactory/scient-sources/library-instance-map";
import { readScientProjectPins } from "@scientfactory/scient-sources/project-pins";
import { listScientSourceRecords } from "@scientfactory/scient-sources/store";
import type { ScientLinkSourceRequest } from "@t3tools/contracts/scientSources";
import { titlesAgree } from "./SourceIdentifierResolver.ts";
import type { ScientSourcesLibraryStore } from "./SourcesBackend.ts";

type Candidate = Pick<ScientSourceRecord, "url" | "identifiers" | "title">;
export function matchingSource<A extends Candidate>(
  rows: readonly A[],
  input: Pick<ScientLinkSourceRequest, "url" | "doi" | "title">,
) {
  const url = URL.parse(input.url);
  if (!url) return null;
  url.hash = "";
  const direct = detectSourceIdentifier(url.href);
  const identifiers = new Set<string>();
  if (direct) identifiers.add(normalizePersistentIdentifier(direct.scheme, direct.value));
  if (input.doi) identifiers.add(normalizePersistentIdentifier("doi", input.doi));
  const matches = rows.filter((row) => {
    if (row.url === input.url || row.url === url.href) return true;
    if (
      !row.identifiers.some((i) =>
        identifiers.has(normalizePersistentIdentifier(i.scheme, i.value)),
      )
    )
      return false;
    return (
      !row.title || !input.title || row.title === input.title || titlesAgree(row.title, input.title)
    );
  });
  return matches.length === 1 ? matches[0]! : null;
}

/**
 * Whether this project cites the record. Comparing one pin's saved details with the whole Library
 * takes milliseconds, so only pins the resolver could match to this record by those details keep
 * them; the rest resolve by ID.
 */
async function usedInProject(library: ScientSourcesLibraryStore, record: ScientSourceRecord) {
  const identifiers = new Set(
    record.identifiers.map((i) => workLevelIdentifierKey(i.scheme, i.value)),
  );
  const details = sourceMetadataKey(record);
  const sources = (await readScientProjectPins(library.root)).map(({ sourceId, work }) => ({
    projectSourceId: sourceId,
    work:
      sourceId === record.hydratedFromProjectSourceId ||
      (details !== null && sourceMetadataKey(work) === details) ||
      work.identifiers.some((i) => {
        const key = workLevelIdentifierKey(i.scheme, i.value);
        return key !== null && identifiers.has(key);
      })
        ? work
        : null,
  }));
  if (sources.length === 0) return false;
  const resolved = await resolveScientProjectSources({
    library: library.library,
    projectRoot: library.root,
    mode: "read",
    sources,
  });
  return resolved.some((r) => r.kind === "resolved" && r.sourceId === record.sourceId);
}

/**
 * The Library's record of a linked paper, and whether this project uses it. Reads the store's record
 * index: a hover must not build a project overview or start indexing.
 */
export async function linkSource(
  library: ScientSourcesLibraryStore | null,
  input: ScientLinkSourceRequest,
) {
  const row = matchingSource(await listScientSourceRecords(library?.library ?? input.root), input);
  if (!row) return null;
  const summary = scientSourceSummaryFromRecord(row);
  if (!library) return summary;
  return { ...summary, pinned: await usedInProject(library, row) };
}
