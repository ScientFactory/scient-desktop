import {
  DEFAULT_BROWSER_PROFILE_ID,
  type BrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import type {
  BrowserProfileChoiceInput,
  BrowserProfileChoices,
} from "@t3tools/contracts/scient/accounts";
import { pageSite } from "@t3tools/shared/scientBrowserProfileChoice";

const MAX_THREADS = 500;
const MAX_SITES = 50;

/** Most recent last, so trimming drops the oldest conversations and sites. */
const latest = <V>(
  entries: ReadonlyArray<readonly [string, V]>,
  key: string,
  value: V,
  max: number,
) =>
  Object.fromEntries(
    [...entries.filter(([entry]) => entry !== key), [key, value] as const].slice(-max),
  );

/**
 * A switch in a conversation becomes its profile and, for the page's site, that site's profile.
 * A site-only choice leaves the conversation's profile as it was; null clears it, sites kept.
 */
export function withThreadChoice(
  choices: BrowserProfileChoices,
  input: Extract<BrowserProfileChoiceInput, { readonly threadId: unknown }>,
  at: string,
): BrowserProfileChoices {
  const site = pageSite(input.url)?.hostname;
  const thread = choices.threads[input.threadId];
  const sites = thread?.sites ?? {};
  const profileId = input.siteOnly ? thread?.profileId : (input.profileId ?? undefined);
  return {
    ...choices,
    threads: latest(
      Object.entries(choices.threads),
      input.threadId,
      {
        ...(profileId === undefined ? {} : { profileId }),
        sites:
          site === undefined || input.profileId === null
            ? sites
            : latest(Object.entries(sites), site, { profileId: input.profileId, at }, MAX_SITES),
      },
      MAX_THREADS,
    ),
  } as BrowserProfileChoices;
}

/** A removed profile is forgotten everywhere it was chosen; choices of other profiles stay. */
export function withoutProfile(choices: BrowserProfileChoices, removed: string) {
  return {
    projects: Object.fromEntries(
      Object.entries(choices.projects).filter(([, chosen]) => chosen !== removed),
    ),
    threads: Object.fromEntries(
      Object.entries(choices.threads).flatMap(([threadId, { profileId, sites }]) => {
        const own = profileId === removed ? undefined : profileId;
        const kept = Object.entries(sites).filter(([, site]) => site.profileId !== removed);
        return own === undefined && kept.length === 0
          ? []
          : [
              [
                threadId,
                {
                  ...(own === undefined ? {} : { profileId: own }),
                  sites: Object.fromEntries(kept),
                },
              ],
            ];
      }),
    ),
  } as BrowserProfileChoices;
}

/** A profile merged into Main: wherever it was chosen, Main is. */
export function withProfileAsMain(choices: BrowserProfileChoices, profileId: string) {
  const main = (chosen: BrowserProfileId) =>
    chosen === profileId ? DEFAULT_BROWSER_PROFILE_ID : chosen;
  return {
    projects: Object.fromEntries(
      Object.entries(choices.projects).map(([projectId, chosen]) => [projectId, main(chosen)]),
    ),
    threads: Object.fromEntries(
      Object.entries(choices.threads).map(([threadId, thread]) => [
        threadId,
        {
          ...thread,
          ...(thread.profileId === undefined ? {} : { profileId: main(thread.profileId) }),
          sites: Object.fromEntries(
            Object.entries(thread.sites).map(([site, chosen]) => [
              site,
              { ...chosen, profileId: main(chosen.profileId) },
            ]),
          ),
        },
      ]),
    ),
  } as BrowserProfileChoices;
}
