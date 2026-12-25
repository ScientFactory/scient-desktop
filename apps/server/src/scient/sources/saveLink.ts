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
 * that names no work is saved with the details it states. A title the card showed must agree with
 * the work found, as a page's title must: the address may name another paper than the one shown.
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
  const another = (title: string | null) =>
    shown && title && !titlesAgree(shown, title) ? title : null;
  const notShown = (title: string, matchingSourceIds: ReadonlyArray<string>) => ({
    outcome: "not-added" as const,
    reason: "possible-duplicate" as const,
    message: `This address names “${title}”, not the paper shown. Nothing was saved.`,
    matchingSourceIds,
  });
  let refusal: string | null = null;
  if (identifier) {
    const registered: Array<string> = [];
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
              const title = found.status === "found" ? another(found.metadata.title) : null;
              if (!title) return found;
              registered.push(title);
              return { status: "unavailable", identifier: found.identifier };
            },
          ),
      },
      observer,
    );
    if (registered[0]) return notShown(registered[0], []);
    if (item?.possibleMatch)
      return {
        outcome: "not-added",
        reason: "possible-duplicate",
        message: item.message ?? "",
        matchingSourceIds: item.sourceId ? [item.sourceId] : [],
      };
    const record = item?.sourceId ? await readScientSourceRecord(root, item.sourceId) : null;
    const held = record && item?.outcome !== "imported" ? another(record.title) : null;
    if (held && record) return notShown(held, [record.sourceId]);
    if (record)
      return {
        outcome: item?.outcome === "imported" ? "added" : "existing",
        sourceId: record.sourceId,
        revision: record.revision,
        passageSaved: false,
      };
    refusal =
      identifier.scheme === "s2" && item?.outcome === "unavailable"
        ? "Semantic Scholar did not answer. It refuses most requests without a key; you can add a free one in Accounts & secrets."
        : (item?.message ?? null);
  }
  // A bare address would look saved while saying nothing about the paper.
  const title = page.title ?? tags.find((tag) => tag.name === "citation_title")?.content ?? null;
  if (!title)
    return {
      outcome: "not-added",
      reason: "identifier-not-found",
      message:
        refusal ??
        "Scient could not find this paper's details. Open the page in Scient's browser and save it from there.",
      matchingSourceIds: [],
    };
  return saveWebPageSource(
    {
      root,
      page: { ...page, title, meta: [...page.meta, ...tags].slice(0, 400) },
      actor,
      enrich,
      ...(input.resolveIdentifier ? { resolveIdentifier: input.resolveIdentifier } : {}),
    },
    observer,
  );
}
