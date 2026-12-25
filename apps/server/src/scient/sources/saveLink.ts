import type { ScientSourceActor, ScientSourceWebPage } from "@scientfactory/scient-sources";
import type { ScientSourceStoreLocation } from "@scientfactory/scient-sources/library-root";
import { readScientSourceRecord } from "@scientfactory/scient-sources/store";

import { readLinkedWork, type LinkedWork } from "./linkPreview.ts";
import {
  addScientSourcesByIdentifier,
  type ResolveSourceIdentifierBatch,
} from "./SourceIdentifierAdd.ts";
import {
  resolveSourceIdentifierBatch,
  titlesAgree,
  type ResolveSourceIdentifier,
} from "./SourceIdentifierResolver.ts";
import type { SourceImportObserver } from "./SourceImportObservation.ts";
import { saveWebPageSource, type SaveWebPageResult } from "./SourceWebPage.ts";

/**
 * Saves what a link points at, without a browser tab to read. The address, or a registry's record of
 * it, names the work, so publishers that refuse automated readers save as well as any other. A page
 * that names no work is saved with the details it states. Whatever is saved or found must agree with
 * the title the card showed: the address, or the page's own tags, may name another paper.
 */
export async function saveLinkedWork(
  input: {
    readonly root: ScientSourceStoreLocation;
    readonly page: ScientSourceWebPage;
    readonly actor: ScientSourceActor;
    readonly resolveIdentifier?: ResolveSourceIdentifier;
    readonly resolveIdentifiers?: ResolveSourceIdentifierBatch;
    readonly enrich?: boolean;
    readonly readWork?: (address: string) => Promise<LinkedWork>;
  },
  observer?: SourceImportObserver,
): Promise<SaveWebPageResult> {
  const { root, page, actor, enrich = true } = input;
  const { identifier, tags } = await (input.readWork ?? readLinkedWork)(page.url);
  const shown = page.title?.trim() || null;
  const mismatch = (
    expected: string | null,
    found: string | null,
    matchingSourceIds: ReadonlyArray<string>,
  ): SaveWebPageResult | null =>
    expected && found && !titlesAgree(expected, found)
      ? {
          outcome: "not-added",
          reason: "identifier-mismatch",
          message: `This link's record is titled “${found}”, which does not match “${expected}”. Nothing was saved.`,
          matchingSourceIds,
        }
      : null;
  let refusal: string | null = null;
  if (identifier) {
    const mismatches: Array<SaveWebPageResult> = [];
    const [item] = await addScientSourcesByIdentifier(
      {
        root,
        entries: [`${identifier.scheme}:${identifier.value}`],
        actor,
        enrich,
        // A work with another title is refused before it reaches the Library.
        resolveIdentifiers: async (identifiers) =>
          (await (input.resolveIdentifiers ?? resolveSourceIdentifierBatch)(identifiers)).map(
            (found) => {
              const other =
                found.status === "found" ? mismatch(shown, found.metadata.title, []) : null;
              if (!other) return found;
              mismatches.push(other);
              return { status: "unavailable", identifier: found.identifier };
            },
          ),
      },
      observer,
    );
    if (mismatches[0]) return mismatches[0];
    if (item?.possibleMatch)
      return {
        outcome: "not-added",
        reason: "possible-duplicate",
        message: item.message ?? "",
        matchingSourceIds: item.sourceId ? [item.sourceId] : [],
      };
    const record = item?.sourceId ? await readScientSourceRecord(root, item.sourceId) : null;
    if (record)
      return (
        (item?.outcome === "imported"
          ? null
          : mismatch(shown, record.title, [record.sourceId])) ?? {
          outcome: item?.outcome === "imported" ? "added" : "existing",
          sourceId: record.sourceId,
          revision: record.revision,
          passageSaved: false,
        }
      );
    refusal =
      identifier.scheme === "s2" && item?.outcome === "unavailable"
        ? "Semantic Scholar did not answer. It refuses most requests without a key; you can add a free one in Accounts & secrets."
        : (item?.message ?? null);
  }
  // A bare address would look saved while saying nothing about the paper.
  const title = shown ?? tags.find((tag) => tag.name === "citation_title")?.content ?? null;
  if (!title)
    return {
      outcome: "not-added",
      reason: "identifier-not-found",
      message:
        refusal ??
        "Scient could not find this paper's details. Open the page in Scient's browser and save it from there.",
      matchingSourceIds: [],
    };
  const saved = await saveWebPageSource(
    {
      root,
      page: {
        ...page,
        title,
        // The first title tag is the claim a DOI's record is checked against, so ours leads.
        meta: [{ name: "citation_title", content: title }, ...page.meta, ...tags].slice(0, 400),
      },
      actor,
      enrich,
      ...(input.resolveIdentifier ? { resolveIdentifier: input.resolveIdentifier } : {}),
    },
    observer,
  );
  if (saved.outcome !== "existing") return saved;
  // The Library may hold another paper under this address.
  const record = await readScientSourceRecord(root, saved.sourceId);
  return mismatch(title, record?.title ?? null, [saved.sourceId]) ?? saved;
}
