import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import {
  libraryLink,
  universityDetails,
  usesOpenAthens,
  universitySignInLink,
} from "@t3tools/shared/scientPaperLinks";
import { parseUrl } from "@t3tools/shared/url";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { searchUniversities, type University } from "../papers/universityDirectory.ts";
import { AccountsService } from "./AccountsService.ts";

/**
 * A row saved from an OpenAthens link was named after the link's host. It takes its university's
 * name from the directory, by the domain the link names; nothing else on the row changes.
 */
export const nameAfterInstitution = Effect.fn("Accounts.nameAfterInstitution")(
  function* (account: AccountSummary) {
    const details = universityDetails(account.details);
    const proxyUrl = details?.proxyUrl;
    const link = proxyUrl ? libraryLink(proxyUrl) : undefined;
    if (!details || !proxyUrl || link?.kind !== "openathens") return;
    if (account.name !== parseUrl(proxyUrl.replace("{url}", ""))?.hostname) return;
    const found = (yield* searchUniversities(link.domain)).find(
      ({ domain }) => domain === link.domain,
    );
    if (!found) return;
    // Only the name, and only if nobody changed the row while the directory answered.
    yield* (yield* AccountsService).renameIfUnchanged(
      account.accountId,
      { name: account.name, proxyUrl },
      found.name,
    );
  },
  (effect) => effect.pipe(Effect.provide(FetchHttpClient.layer), Effect.ignore),
);

/** A legacy redirector carries only a domain. Use a unique, exact OpenAthens directory
 * match for this visit only. Never add a trusted site or change the article route. */
export const universityEntry = Effect.fn("Accounts.universityEntry")(function* (
  details: Extract<AccountSummary["details"], { kind: "website" }>,
  lookup: (domain: string) => Effect.Effect<ReadonlyArray<University>> = (domain) =>
    searchUniversities(domain).pipe(Effect.provide(FetchHttpClient.layer)),
) {
  const link = details.proxyUrl && libraryLink(details.proxyUrl);
  if (!details.institution && link && link.kind === "openathens") {
    const matches = yield* lookup(link.domain).pipe(Effect.timeoutOption("2 seconds"));
    if (matches._tag === "Some") {
      const exact = matches.value.filter((row) => row.domain === link.domain);
      if (exact.length === 1 && usesOpenAthens(exact[0]!))
        return universitySignInLink({ ...details, institution: exact[0]! });
    }
  }
  return universitySignInLink(details);
});
