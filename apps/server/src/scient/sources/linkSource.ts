import {
  detectSourceIdentifier,
  scientSourceSummaryFromRecord,
  sourceMetadataKey,
  workLevelIdentifierKey,
  type ScientSourceRecord,
} from "@scientfactory/scient-sources";
import { resolveScientProjectSources } from "@scientfactory/scient-sources/library-instance-map";
import { readScientProjectPins } from "@scientfactory/scient-sources/project-pins";
import { listScientSourceRecords } from "@scientfactory/scient-sources/store";
import type { ScientLinkSourceRequest } from "@t3tools/contracts/scientSources";
import { previewTarget } from "@t3tools/shared/scientLinkTarget";
import { titlesAgree } from "./SourceIdentifierResolver.ts";
import type { ScientSourcesLibraryStore } from "./SourcesBackend.ts";

/** PubMed's records write a PMC number under `pmc`, reference managers under `pmcid`. */
const workKey = ({ scheme, value }: { readonly scheme: string; readonly value: string }) =>
  /^\s*pmc(?:id)?\s*$/iu.test(scheme)
    ? `pmcid:${/\d+/u.exec(value)?.[0]}`
    : workLevelIdentifierKey(scheme, value);

type Candidate = Pick<ScientSourceRecord, "url" | "identifiers" | "title">;
export function matchingSource<A extends Candidate>(
  rows: readonly A[],
  input: Pick<ScientLinkSourceRequest, "url" | "doi" | "title">,
) {
  const url = URL.parse(input.url);
  if (!url) return null;
  url.hash = "";
  // The Library keeps one work under its arXiv number, any version of it and its arXiv DOI.
  const target = previewTarget(url.href);
  const named = [
    detectSourceIdentifier(url.href),
    target?.kind === "html" ? detectSourceIdentifier(target.url.href) : null,
    target?.kind === "doi" ? { scheme: "doi", value: target.id } : null,
    target?.kind === "pubmed" ? { scheme: "pmid", value: target.id } : null,
    target?.kind === "pmc" ? { scheme: "pmcid", value: target.id } : null,
    input.doi ? { scheme: "doi", value: input.doi } : null,
  ];
  const works = new Set(named.map((i) => i && workKey(i)));
  works.delete(null);
  const matches = rows.filter(
    (row) =>
      (row.url === input.url ||
        row.url === url.href ||
        row.identifiers.some((i) => works.has(workKey(i)))) &&
      // A record under this address or identifier with another title is another paper.
      (!row.title ||
        !input.title ||
        row.title === input.title ||
        titlesAgree(row.title, input.title)),
  );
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
