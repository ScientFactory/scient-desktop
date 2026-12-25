import {
  webPageIdentifiers,
  type ScientSourceActor,
  type ScientSourceWebPage,
} from "@scientfactory/scient-sources";
import type { ScientSourceStoreLocation } from "@scientfactory/scient-sources/library-root";
import { readScientSourceRecord } from "@scientfactory/scient-sources/store";

import { readLinkedWork, type LinkedWork } from "./linkPreview.ts";
import {
  addScientSourcesByIdentifier,
  type ResolveSourceIdentifierBatch,
} from "./SourceIdentifierAdd.ts";
import { resolveSourceIdentifierBatch, titlesAgree } from "./SourceIdentifierResolver.ts";
import type { SourceImportObserver } from "./SourceImportObservation.ts";
import { saveWebPageSource, type SaveWebPageResult } from "./SourceWebPage.ts";

/**
 * Saves what a link points at, without a browser tab to read. The address, or a registry's record of
 * it, names the work, so publishers that refuse automated readers save as well as any other. Only a
 * registry's titled record is saved under an identifier, and never one that differs from the title
 * the card showed. A page that names no work is saved as a page, with the details it states.
 */
export async function saveLinkedWork(
  input: {
    readonly root: ScientSourceStoreLocation;
    readonly page: ScientSourceWebPage;
    readonly actor: ScientSourceActor;
    readonly resolveIdentifiers?: ResolveSourceIdentifierBatch;
    readonly enrich?: boolean;
    readonly readWork?: (address: string) => Promise<LinkedWork>;
  },
  observer?: SourceImportObserver,
): Promise<SaveWebPageResult> {
  const { root, page, actor, enrich = true } = input;
  const { identifier: addressed, tags } = await (input.readWork ?? readLinkedWork)(page.url);
  const shown = page.title?.trim() || null;
  const title = shown ?? tags.find((tag) => tag.name === "citation_title")?.content ?? null;
  const meta = [...page.meta, ...tags];
  // An identifier in a page's tags may be another paper's, so it needs a title to bear it out.
  const claimed = !addressed && title ? webPageIdentifiers({ ...page, meta })[0] : undefined;
  const identifier = addressed ?? claimed;
  const expected = addressed ? shown : title;
  const refuse = (
    reason: "identifier-not-found" | "identifier-mismatch" | "possible-duplicate",
    message: string,
    matchingSourceIds: ReadonlyArray<string> = [],
  ): SaveWebPageResult => ({ outcome: "not-added", reason, message, matchingSourceIds });
  const mismatch = (found: string | null, matchingSourceIds: ReadonlyArray<string> = []) =>
    expected && found && !titlesAgree(expected, found)
      ? refuse(
          "identifier-mismatch",
          `This link's record is titled “${found}”, which does not match “${expected}”. Nothing was saved.`,
          matchingSourceIds,
        )
      : null;

  if (identifier) {
    const refused: Array<SaveWebPageResult> = [];
    const [item] = await addScientSourcesByIdentifier(
      {
        root,
        entries: [`${identifier.scheme}:${identifier.value}`],
        actor,
        enrich,
        // A record that says too little, or names another work, is refused before it is saved.
        resolveIdentifiers: async (identifiers) =>
          (await (input.resolveIdentifiers ?? resolveSourceIdentifierBatch)(identifiers)).map(
            (found) => {
              if (found.status !== "found") return found;
              const problem = found.metadata.title?.trim()
                ? mismatch(found.metadata.title)
                : refuse(
                    "identifier-not-found",
                    "The registry's record of this link has no title, so nothing was saved.",
                  );
              if (!problem) return found;
              refused.push(problem);
              return { status: "unavailable", identifier: found.identifier };
            },
          ),
      },
      observer,
    );
    if (item?.possibleMatch)
      return refuse("possible-duplicate", item.message ?? "", item.sourceId ? [item.sourceId] : []);
    const record = item?.sourceId ? await readScientSourceRecord(root, item.sourceId) : null;
    if (record) {
      const added = item?.outcome === "imported";
      const problem = added
        ? null
        : claimed && !record.title?.trim()
          ? refuse("possible-duplicate", item?.message ?? "", [record.sourceId])
          : mismatch(record.title, [record.sourceId]);
      if (!problem)
        return {
          outcome: added ? "added" : "existing",
          sourceId: record.sourceId,
          revision: record.revision,
          passageSaved: false,
        };
      refused.push(problem);
    }
    const unchecked = !refused[0] && item?.outcome === "unavailable";
    // What a page only claimed to be may be wrong; the page itself can still be saved.
    if (addressed || unchecked)
      return (
        refused[0] ??
        refuse(
          "identifier-not-found",
          identifier.scheme === "s2" && unchecked
            ? "Semantic Scholar did not answer. It refuses most requests without a key; you can add a free one in Accounts & secrets."
            : (item?.message ?? ""),
        )
      );
  }
  // A bare address would look saved while saying nothing about the paper.
  if (!title)
    return refuse(
      "identifier-not-found",
      "Scient could not find this paper's details. Open the page in Scient's browser and save it from there.",
    );
  const saved = await saveWebPageSource(
    {
      root,
      page: {
        ...page,
        title,
        // The first title tag is the record's title, so the one the card showed leads.
        meta: [{ name: "citation_title", content: title }, ...meta].slice(0, 400),
      },
      actor,
      pageOnly: true,
    },
    observer,
  );
  if (saved.outcome !== "existing") return saved;
  // The Library may hold another paper under this address.
  const record = await readScientSourceRecord(root, saved.sourceId);
  return mismatch(record?.title ?? null, [saved.sourceId]) ?? saved;
}
