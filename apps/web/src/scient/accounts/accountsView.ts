import { msg, plural, part } from "gt-react";
import { hujiEmail, loginUserKey } from "@t3tools/shared/scientLoginIdentity";
import * as Schema from "effect/Schema";
import {
  ACCOUNT_CONNECTION_THREAD,
  ProfilePictureDataUri,
  GOOGLE_SITE,
  ProfileColor,
  AccountSite,
  ACCOUNT_SECRET_FIELDS,
  defaultBrowserProfileRecord,
  type AccountActivityEntry,
  type AccountChange,
  type AccountTarget,
  type AccountControls,
  type AccountDetails,
  type ApiKeyAuth,
  type AccountStoresStatus,
  type AccountsSnapshot,
  type AccountSummary,
  type AutomaticSignInBlock,
  type AccountUseAction,
  type AccountSaveInput,
  type AccountPlainKey,
  type BrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  INCOGNITO_BROWSER_PROFILE_ID,
  DEFAULT_BROWSER_PROFILE_ID,
  isBuiltInBrowserProfileId,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  type BrowserProfile,
} from "@t3tools/contracts/browserProfile";
import type {
  DesktopLoginForm,
  DesktopCapturedSignIn,
  DesktopSourceProfileDetails,
} from "@t3tools/contracts/scient/desktopAccountsBridge";
import type { GrantScope } from "@t3tools/contracts/scient/secrets";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type {
  BrowserImportSource,
  BrowserImportSourceId,
  BrowserImportSourceProfile,
} from "@t3tools/contracts/browserImport";
import { previewBridge } from "~/components/preview/previewBridge";
import { authorizationDecision } from "@t3tools/shared/scientAccountAuthorization";
import {
  automaticSignInBlocks,
  loginIndex,
  matchingSignIns,
  signInHourOf,
  signInStopped,
} from "@t3tools/shared/scientAccountSignIn";
import { loginValueFits, type LoginBox } from "@t3tools/shared/scientLoginFields";
import { universityDetails } from "@t3tools/shared/scientPaperLinks";
import ACCOUNT_ICONS from "./accountIcons.json";
import { activeProfiles } from "./activeProfiles";
import { type KeyUseSources, referencedKeyUses } from "./keyUses";
import { READY_DETAIL, UNIVERSITY_STATUS_LABELS } from "./universityView";
import type { MessageResolver } from "~/i18n/messages";

/** A site's saved accounts that sign in with this profile (no profile means the new-tab one). */
export function profileAccounts(
  accounts: ReadonlyArray<AccountSummary>,
  url: string,
  profileId: string,
  newTabProfileId: string,
) {
  return matchingAccounts(accounts, url, profileId).filter(
    ({ details }) =>
      ("profileId" in details ? (details.profileId ?? newTabProfileId) : newTabProfileId) ===
      profileId,
  );
}

/**
 * Sites a browser refresh must leave alone in a profile: sign-ins that work, and Google while it
 * works here, so a copy never replaces the session and remembered device this profile has. Once
 * Google has signed this profile out, the browser's sign-in is the way back.
 */
export function sitesToKeep(
  accounts: ReadonlyArray<AccountSummary>,
  profileId: string,
  /** What Google says now; without it, what Accounts last saw. */
  googleWorks = !signedOutOfGoogle(accounts, profileId),
) {
  return accounts.flatMap(({ details, signIn }) =>
    details.kind === "website" &&
    details.profileId === profileId &&
    // Google's own answer decides Google, even over a row last seen signed in.
    (details.sites.includes(GOOGLE_SITE) ? googleWorks : signIn?.state === "signed-in")
      ? details.sites
      : [],
  );
}

/**
 * Whether an agent controls a tab, so nothing saved is offered there. A connection the person
 * started runs under Scient's own name in its own thread, which no agent can open: it is theirs.
 */
export const agentControlsTab = (
  threadId: string,
  session: { readonly automationOwner?: string | undefined } | undefined,
) => session?.automationOwner !== undefined && threadId !== ACCOUNT_CONNECTION_THREAD;

/** UI autofill offers every website sign-in for the page, in the one shared order. */
export const matchingAccounts = (
  accounts: ReadonlyArray<AccountSummary>,
  url: string,
  profileId: string,
) => matchingSignIns(accounts, url, profileId);

/**
 * What fills a page's login boxes: the first sign-in whose username fits a box (of those with that
 * username, the newest password, else one that last worked, never a refused one), none when no
 * username fits, and another sign-in's username for the second box, so a page asking for an ID
 * and an email gets both.
 */
export function fillChoice<Account extends Pick<AccountSummary, "details" | "secrets" | "signIn">>(
  matches: ReadonlyArray<Account>,
  boxes: ReadonlyArray<LoginBox>,
) {
  const usable = matches.filter(
    (match) =>
      match.signIn?.state !== "password-rejected" &&
      match.secrets.password?.refusedAt === undefined,
  );
  const name = ({ details }: Account) =>
    details.kind === "website" ? details.username : undefined;
  const fits = (box: LoginBox | undefined, exact: boolean) => (account: Account) => {
    const username = name(account);
    return box !== undefined && username !== undefined && loginValueFits(box, username, exact);
  };
  // Nothing fits the page's username box: fill nothing, and the key offers every login.
  const first =
    usable.find(fits(boxes[0], false)) ??
    usable.find(fits(boxes[1], false)) ??
    (boxes.length === 0 ? usable[0] : undefined);
  const recency = (account: Account) => [
    account.secrets.password?.changedAt ?? account.secrets.password?.previousAt ?? "",
    account.signIn?.state === "signed-in" ? account.signIn.at : "",
    account.secrets["password"]?.verifiedAt ?? "",
  ];
  const newestFirst = (a: Account, b: Account) => {
    const [x, y] = [recency(a), recency(b)];
    const index = x.findIndex((value, at) => value !== y[at]);
    return index === -1 ? 0 : y[index]!.localeCompare(x[index]!);
  };
  const account = usable
    .filter((match) => first !== undefined && name(match) === name(first))
    .sort(newestFirst)[0];
  if (!account || boxes.length < 2) return { account, otherUsername: undefined };
  // The page puts the username in the box made for it first, as here.
  const madeFor = boxes.findIndex((box) => fits(box, true)(account));
  const taken = madeFor === -1 ? boxes.findIndex((box) => fits(box, false)(account)) : madeFor;
  const other = taken === -1 ? undefined : boxes[1 - taken];
  const second = usable.filter((match) => name(match) !== name(account)).find(fits(other, true));
  return { account, otherUsername: second && name(second) };
}

/** Whether the conversation's agent may use an account now, without asking. */
export function agentMayUse(
  controls: AccountControls,
  agentAccess: boolean,
  projectId: ProjectId | null | undefined,
): boolean {
  return (
    authorizationDecision(agentAccess, controls, {
      projectId: projectId ?? undefined,
      unattended: false,
    }).decision === "allowed"
  );
}

export function mergeProfiles(
  profiles: ReadonlyArray<BrowserProfile>,
  records: ReadonlyArray<BrowserProfileRecord>,
) {
  const byId = new Map(records.map((record) => [record.profileId, record]));
  return activeProfiles(profiles, records)
    .filter((profile) => profile.kind !== "incognito")
    .map((profile) => ({
      ...profile,
      record: byId.get(profile.id) ?? defaultBrowserProfileRecord(profile.id),
    }));
}

/**
 * Profiles that rows name but this client doesn't list, such as another device's: each from the
 * server's record, so its sign-ins stay reachable.
 */
export function unlistedProfiles(
  snapshot: Pick<AccountsSnapshot, "accounts" | "profiles">,
  listed: ReadonlyArray<{ readonly id: string }>,
) {
  const ids = new Set(
    snapshot.accounts.flatMap(({ details }) =>
      details.kind === "website" &&
      details.profileId !== undefined &&
      !isBuiltInBrowserProfileId(details.profileId) &&
      !listed.some((profile) => profile.id === details.profileId) &&
      !snapshot.profiles.some(
        (record) => record.profileId === details.profileId && (record.retired || record.removed),
      )
        ? [details.profileId]
        : [],
    ),
  );
  return [...ids].map((id) => {
    const record =
      snapshot.profiles.find((profile) => profile.profileId === id) ??
      defaultBrowserProfileRecord(id);
    return {
      id,
      name: record.name ?? record.source?.profileName ?? "Profile from another device",
      kind: "persistent" as const,
      record,
    };
  });
}

export function mergeSourceProfiles(
  sources: ReadonlyArray<BrowserImportSource>,
  details: ReadonlyArray<DesktopSourceProfileDetails>,
) {
  return sources.map((source) => ({
    ...source,
    profiles: [
      ...new Map([
        ...source.profiles.map((profile) => [profile.directory, profile] as const),
        ...(source.unavailable === "browserRunning"
          ? details
              .filter((detail) => detail.sourceId === source.id)
              .map((detail): [string, BrowserImportSourceProfile] => [
                detail.directory,
                { directory: detail.directory, name: detail.name },
              ])
          : []),
      ]).values(),
    ].map((profile) => ({
      ...profile,
      ...details.find(
        (detail) => detail.sourceId === source.id && detail.directory === profile.directory,
      ),
    })),
  }));
}

const cookieCount = (count: number, resolve: MessageResolver) =>
  resolve(
    msg`${plural({ count }, { one: part`${{ formatted: count.toLocaleString() }} cookie`, other: part`${{ formatted: count.toLocaleString() }} cookies` })}`,
  );

/** How many cookies a browser profile holds, when its browser lets Scient count them. */
export function cookiesLabel(count: number | undefined, resolve: MessageResolver) {
  if (count === undefined) return undefined;
  return count === 0 ? resolve(msg("no cookies")) : cookieCount(count, resolve);
}

/** What importing a browser profile brought: cookies, counted per site. A cookie isn't a sign-in. */
export function importedLabel(
  cookies: number,
  sites: number | undefined,
  resolve: MessageResolver,
) {
  if (cookies === 0) return resolve(msg("nothing to import"));
  if (!sites) return cookieCount(cookies, resolve);
  return resolve(
    msg`${plural({ count: sites }, { one: part`cookies for ${{ formatted: sites.toLocaleString() }} site`, other: part`cookies for ${{ formatted: sites.toLocaleString() }} sites` })}`,
  );
}

/** The names the desktop's browser import gives each browser. */
const BROWSER_NAMES: Readonly<Record<BrowserImportSourceId, string>> = {
  chrome: "Chrome",
  chromium: "Chromium",
  edge: "Microsoft Edge",
  brave: "Brave",
  vivaldi: "Vivaldi",
  opera: "Opera",
  arc: "Arc",
  helium: "Helium",
  firefox: "Firefox",
  zen: "Zen",
  safari: "Safari",
};

export const browserName = (id: BrowserImportSourceId) => BROWSER_NAMES[id];

/** "Chrome · Yaacov" beside an imported profile whose name here differs from its source's. */
export function renamedSourceLabel(
  name: string,
  source: Pick<NonNullable<BrowserProfileRecord["source"]>, "browser" | "profileName"> | undefined,
) {
  if (!source || name.trim() === source.profileName.trim()) return undefined;
  return `${browserName(source.browser)} · ${source.profileName}`;
}

export function importProfileName(sourceName: string, taken: ReadonlyArray<string>) {
  const base = sourceName.trim().slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH) || "Profile";
  let name = base;
  for (let index = 2; taken.includes(name); index += 1) {
    const suffix = ` ${index}`;
    name = `${base.slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
  }
  return name;
}

/**
 * Bundled official site logos as inline images, keyed by domain (nothing loads at runtime).
 * GitHub, GitLab, Hugging Face and Cloudflare come from the Extensions curated icon registry
 * (apps/server/src/scient/extensions/discover/curatedIcons.json); the rest are the sites' own
 * favicons. They identify third-party services without affiliation or endorsement.
 */
const ICON_BY_DOMAIN: Readonly<Record<string, string>> = ACCOUNT_ICONS;

export function browserIconUrl(id: string): string | undefined {
  return ICON_BY_DOMAIN[`browser:${id}`];
}

/** Where each service lets you see, revoke and create the keys or sign-ins Accounts holds. */
const MANAGE_PAGES: Readonly<Record<string, string>> = {
  "github.com": "https://github.com/settings/tokens",
  "gitlab.com": "https://gitlab.com/-/user_settings/personal_access_tokens",
  "openrouter.ai": "https://openrouter.ai/settings/keys",
  "aistudio.google.com": "https://aistudio.google.com/apikey",
  "mistral.ai": "https://console.mistral.ai/home?profile_dialog=api-keys",
  "zotero.org": "https://www.zotero.org/settings/keys",
  "ncbi.nlm.nih.gov": "https://www.ncbi.nlm.nih.gov/account/settings/",
  "semanticscholar.org": "https://www.semanticscholar.org/product/api",
  "openalex.org": "https://openalex.org/settings/api",
  "www.googleapis.com": "https://console.cloud.google.com/apis/credentials",
  "unpaywall.org": "https://unpaywall.org/products/api",
  "elsevier.com": "https://dev.elsevier.com/apikey/manage",
  "kaggle.com": "https://www.kaggle.com/settings",
  "wandb.ai": "https://wandb.ai/authorize",
  "huggingface.co": "https://huggingface.co/settings/tokens",
  "openai.com": "https://platform.openai.com/api-keys",
  "anthropic.com": "https://console.anthropic.com/settings/keys",
  "cloudflare.com": "https://dash.cloudflare.com/profile/api-tokens",
  "amazonaws.com": "https://console.aws.amazon.com/iam/home#/security_credentials",
  "google.com": "https://myaccount.google.com/security",
};

/** The service's own page for managing this account, labelled by its domain. */
export function accountManagePage(
  sites: ReadonlyArray<string>,
): { readonly domain: string; readonly url: string } | undefined {
  const page = byDomain(sites, MANAGE_PAGES);
  return page && { domain: page.domain, url: page.value };
}

/** Catalogue names whose logo domain differs from the account's site. */
const ICON_NAME_ALIASES: Readonly<Record<string, string>> = {
  moodle: "moodle.org",
  postgres: "postgresql.org",
  gcloud: "cloud.google.com",
  "google books": "google.com",
};

/** The entry for the first site whose host is a key or a subdomain of one. */
export function byDomain<T>(
  sites: ReadonlyArray<string>,
  table: Readonly<Record<string, T>>,
): { readonly domain: string; readonly value: T } | undefined {
  for (const site of sites) {
    const host = site
      .replace(/^https?:\/\//, "")
      .split("/")[0]!
      .toLowerCase();
    for (const [domain, value] of Object.entries(table)) {
      if (host === domain || host.endsWith(`.${domain}`)) return { domain, value };
    }
  }
  return undefined;
}

/** The bundled logo for an account's sites, matched by domain or parent domain, then by name. */
export function accountIconUrl(sites: ReadonlyArray<string>, name?: string): string | undefined {
  const icon = byDomain(sites, ICON_BY_DOMAIN);
  if (icon) return icon.value;
  const lowered = name?.toLowerCase() ?? "";
  for (const [alias, domain] of Object.entries(ICON_NAME_ALIASES)) {
    if (lowered.includes(alias)) return ICON_BY_DOMAIN[domain];
  }
  return undefined;
}

export const accountCatalogue = [
  {
    name: "GitHub token",
    kind: "cli-login",
    site: "github.com",
    tool: "gh",
    variables: ["GH_TOKEN"],
  },
  { name: "Hugging Face", kind: "api-key", site: "huggingface.co", envName: "HF_TOKEN" },
  { name: "OpenAI", kind: "api-key", site: "api.openai.com", envName: "OPENAI_API_KEY" },
  { name: "Anthropic", kind: "api-key", site: "api.anthropic.com", envName: "ANTHROPIC_API_KEY" },
  { name: "Google", kind: "website", site: "accounts.google.com" },
  { name: "University library", kind: "website", site: "", university: true },
  { name: "Moodle", kind: "website", site: "" },
  { name: "Postgres database", kind: "database", site: "" },
  {
    name: "Cloudflare / wrangler",
    kind: "cli-login",
    site: "cloudflare.com",
    tool: "wrangler",
    variables: ["CLOUDFLARE_API_TOKEN"],
  },
  {
    name: "AWS",
    kind: "cli-login",
    site: "amazonaws.com",
    tool: "aws",
    variables: ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"],
  },
  {
    name: "gcloud",
    kind: "cli-login",
    site: "googleapis.com",
    tool: "gcloud",
    variables: ["CLOUDSDK_AUTH_ACCESS_TOKEN"],
  },
  { name: "OpenRouter", kind: "api-key", site: "openrouter.ai", envName: "OPENROUTER_API_KEY" },
  {
    name: "Google Gemini",
    kind: "api-key",
    site: "aistudio.google.com",
    envName: "GEMINI_API_KEY",
  },
  { name: "Mistral", kind: "api-key", site: "console.mistral.ai", envName: "MISTRAL_API_KEY" },
  { name: "Zotero", kind: "api-key", site: "zotero.org", envName: "ZOTERO_API_KEY" },
  { name: "NCBI / PubMed", kind: "api-key", site: "ncbi.nlm.nih.gov", envName: "NCBI_API_KEY" },
  {
    name: "Semantic Scholar",
    kind: "api-key",
    site: "semanticscholar.org",
    envName: "SEMANTIC_SCHOLAR_API_KEY",
  },
  { name: "OpenAlex", kind: "api-key", site: "openalex.org", envName: "OPENALEX_API_KEY" },
  {
    name: "Google Books",
    kind: "api-key",
    site: "www.googleapis.com",
    envName: "GOOGLE_BOOKS_API_KEY",
  },
  { name: "Unpaywall email", kind: "api-key", site: "unpaywall.org", envName: "UNPAYWALL_EMAIL" },
  {
    name: "Elsevier / Scopus",
    kind: "api-key",
    site: "dev.elsevier.com",
    envName: "ELSEVIER_API_KEY",
  },
  { name: "Kaggle", kind: "api-key", site: "kaggle.com", envName: "KAGGLE_KEY" },
  { name: "Weights & Biases", kind: "api-key", site: "wandb.ai", envName: "WANDB_API_KEY" },
  { name: "Overleaf", kind: "website", site: "overleaf.com" },
  { name: "ORCID", kind: "website", site: "orcid.org" },
  {
    name: "GitLab token",
    kind: "cli-login",
    site: "gitlab.com",
    tool: "glab",
    variables: ["GITLAB_TOKEN"],
  },
] as const;
export type CatalogueEntry = (typeof accountCatalogue)[number];

export const accountCatalogueGroups = [
  {
    name: msg("AI models"),
    entries: ["OpenAI", "Anthropic", "OpenRouter", "Google Gemini", "Mistral"],
  },
  {
    name: msg("Research"),
    entries: [
      "Overleaf",
      "Zotero",
      "NCBI / PubMed",
      "Semantic Scholar",
      "OpenAlex",
      "Google Books",
      "Unpaywall email",
      "Elsevier / Scopus",
      "ORCID",
    ],
  },
  { name: msg("Websites"), entries: ["Google"] },
  { name: msg("Universities & libraries"), entries: ["University library", "Moodle"] },
  {
    name: msg("Developer tools"),
    entries: [
      "GitHub token",
      "GitLab token",
      "Cloudflare / wrangler",
      "AWS",
      "gcloud",
      "Postgres database",
    ],
  },
  { name: msg("Data & ML"), entries: ["Hugging Face", "Kaggle", "Weights & Biases"] },
] satisfies ReadonlyArray<{ name: string; entries: ReadonlyArray<CatalogueEntry["name"]> }>;

/** How each service takes its key, where it is not a bearer token. */
const API_KEY_AUTH: Readonly<Record<string, ApiKeyAuth>> = {
  Anthropic: { type: "header", name: "x-api-key" },
  "Semantic Scholar": { type: "header", name: "x-api-key" },
  "NCBI / PubMed": { type: "query", name: "api_key" },
  OpenAlex: { type: "query", name: "api_key" },
  "Google Books": { type: "query", name: "key" },
  "Unpaywall email": { type: "query", name: "email" },
};

export function catalogueDetails(entry: CatalogueEntry | null, website = ""): AccountDetails {
  if (!entry) return { kind: "website", sites: website ? [website] : [] };
  switch (entry.kind) {
    case "website":
      return { kind: "website", sites: entry.site ? [entry.site] : [] };
    case "api-key":
      return {
        kind: "api-key",
        sites: [entry.site],
        auth: API_KEY_AUTH[entry.name] ?? { type: "bearer" },
        envName: entry.envName,
      };
    case "database":
      return {
        kind: "database",
        engine: "postgres",
        host: "",
        port: 5432,
        database: "",
        user: "",
        sslmode: "require",
      };
    case "cli-login":
      return {
        kind: "cli-login",
        tool: entry.tool,
        variables: entry.variables.map((name) => ({ name, secret: true })),
      };
  }
}

/**
 * A library's link pattern from any link the library gives, such as an OpenAthens redirector or an
 * EZproxy login link: the article address becomes `{url}`.
 */
export function libraryLinkTemplate(text: string) {
  const value = text.trim();
  if (value.includes("{url}")) return value;
  try {
    const link = new URL(value);
    for (const key of ["url", "qurl"]) {
      if (!link.searchParams.has(key)) continue;
      link.searchParams.delete(key);
      return `${link.origin}${link.pathname}${link.search ? `${link.search}&` : "?"}${key}={url}`;
    }
  } catch {
    // Not a link yet: keep what was typed.
  }
  return value;
}

export function secretFields(details: AccountDetails): ReadonlyArray<string> {
  return details.kind === "cli-login"
    ? details.variables.filter((variable) => variable.secret).map((variable) => variable.name)
    : ACCOUNT_SECRET_FIELDS[details.kind];
}

const isSite = Schema.is(AccountSite);

/** The field the person has to fix before an account saves, in the dialog's words. */
export function wrongAccountField(name: string, details: AccountDetails) {
  if (!name.trim() || name.trim().length > 80) return msg("Check the name.");
  if ("sites" in details && details.kind === "website") {
    if (details.sites.length === 0 || details.sites.length > 16 || !details.sites.every(isSite))
      return msg("Check the site: a name like example.com, or an https:// address.");
    if (
      details.loginUrl !== undefined &&
      (!/^https?:\/\//.test(details.loginUrl) || details.loginUrl.length > 2048)
    )
      return msg("Check the sign-in address: it starts with https://.");
    if (
      details.proxyUrl !== undefined &&
      (!/^https?:\/\//.test(details.proxyUrl) ||
        details.proxyUrl.length > 2048 ||
        !details.proxyUrl.includes("{url}"))
    )
      return msg`Check the library link: paste one that shows {url} for the article.`;
    if ((details.username?.length ?? 0) > 256) return msg("Check the username.");
  }
  if (details.kind === "api-key" && !details.sites.every(isSite))
    return msg("Check the API hosts: names like api.example.com.");
  return undefined;
}

export function capturedSignInInput(
  capture: DesktopCapturedSignIn,
  accounts: ReadonlyArray<AccountSummary>,
): AccountSaveInput {
  const origin = new URL(capture.url).origin;
  const existing = matchingAccounts(accounts, capture.url, capture.profileId).find(
    (account) =>
      account.details.kind === "website" &&
      (loginUserKey(account.details.username) === loginUserKey(capture.username) ||
        ((account.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) === capture.profileId &&
          !account.details.username &&
          !account.secrets.password)),
  );
  return {
    ...(existing ? { accountId: existing.accountId } : {}),
    name: existing?.name ?? new URL(origin).hostname,
    details:
      existing?.details.kind === "website"
        ? // The saved identity keeps its own spelling of an email.
          { ...existing.details, username: existing.details.username || capture.username }
        : (existing?.details ?? {
            kind: "website",
            sites: [origin],
            username: capture.username,
            profileId: capture.profileId,
          }),
    secrets: { password: { type: "scient", value: capture.password } },
  };
}

const isProfilePicture = Schema.is(ProfilePictureDataUri);
const isProfileColor = Schema.is(ProfileColor);
export function profilePresentation({
  picture,
  color,
}: {
  picture?: string | undefined;
  color?: string | undefined;
}) {
  return {
    picture: picture && isProfilePicture(picture) ? picture : undefined,
    color: color && isProfileColor(color) ? color : undefined,
  };
}

/**
 * A login form Scient may fill on its own: a fresh, untouched HTTPS form outside incognito, empty
 * but for a username the page itself put there.
 */
export function automaticSignIn(form: DesktopLoginForm) {
  return (
    form.profileId !== INCOGNITO_BROWSER_PROFILE_ID &&
    !form.userEdited &&
    (!form.hasValues || form.prefilledUsername !== undefined) &&
    form.url.startsWith("https://")
  );
}

export function writableOnePasswordVaults(status: AccountStoresStatus["onePassword"]) {
  return status.state === "connected"
    ? (status.vaults?.filter((vault) => !vault.readOnly) ?? [])
    : [];
}

type MergedSource = ReturnType<typeof mergeSourceProfiles>[number];

/** Other browsers' profiles as Accounts shows them, read without quitting those browsers. */
export async function loadSourceProfiles() {
  return previewBridge
    ? mergeSourceProfiles(
        await previewBridge.listBrowserImportSources(),
        (await window.desktopBridge?.accounts?.sourceProfiles().catch(() => [])) ?? [],
      )
    : [];
}
type MergedSourceProfile = MergedSource["profiles"][number];

const FOLDED_NOTICE_MS = 7 * 24 * 60 * 60 * 1000;

/** Accounts' one line, for a week, naming the profiles the fold merged into Main; Undo takes these. */
export function foldedNotice(
  snapshot: Pick<AccountsSnapshot, "profiles">,
  now: number,
  resolve: MessageResolver,
) {
  const merged = snapshot.profiles.flatMap((record) =>
    record.retired && now - Date.parse(record.retired.at) <= FOLDED_NOTICE_MS
      ? [{ profileId: record.profileId, name: record.retired.name }]
      : [],
  );
  return merged.length
    ? {
        text: resolve(
          msg`Merged into Main: ${{ profiles: merged.map(({ name }) => name).join(", ") }}.`,
        ),
        merged,
      }
    : undefined;
}

/**
 * The source profile an existing Scient profile came from, for profiles imported before Scient
 * kept the source: the only source profile with the same name, or the only profile of the browser
 * the upstream import named it after ("Chrome", "Chrome 2").
 */
export function matchExistingProfile(
  name: string,
  sources: ReadonlyArray<MergedSource>,
): { readonly source: MergedSource; readonly profile: MergedSourceProfile } | undefined {
  const key = name.trim().toLowerCase();
  const byName = sources.flatMap((source) =>
    source.profiles
      .filter((profile) => profile.name.trim().toLowerCase() === key)
      .map((profile) => ({ source, profile })),
  );
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return undefined;
  const browser = sources.filter((source) =>
    new RegExp(
      `^${source.name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: \\d+)?$`,
    ).test(key),
  );
  return browser.length === 1 && browser[0]!.profiles.length === 1
    ? { source: browser[0]!, profile: browser[0]!.profiles[0]! }
    : undefined;
}

/** A website password, as a browser or a password export saves them; listed under Saved passwords. */
export function isSavedPassword(account: AccountSummary) {
  return (
    account.details.kind === "website" &&
    account.secrets.password !== undefined &&
    !universityDetails(account.details)
  );
}

/** Only a profile's session: no password, and no username unless it was recorded from a session. */
const hasNothingToType = ({ details, secrets }: AccountSummary) =>
  details.kind === "website" &&
  secrets.password === undefined &&
  (details.username === undefined || details.origin === "browser-session");

/** An account saved here, with the snapshot that was shown when it was saved. */
export interface SavedAccount {
  readonly before: AccountsSnapshot | null;
  readonly account: AccountSummary;
}

/**
 * A snapshot with the accounts saved since it was read; a newer snapshot replaces them, so a failed
 * refresh shows them only until the next one arrives.
 */
export function withSavedAccounts(
  snapshot: AccountsSnapshot,
  saved: ReadonlyArray<SavedAccount>,
): AccountsSnapshot {
  const since = saved.filter((entry) => entry.before === snapshot);
  if (since.length === 0) return snapshot;
  const accounts = [...snapshot.accounts];
  for (const { account } of since) {
    const index = accounts.findIndex((item) => item.accountId === account.accountId);
    if (index === -1) accounts.push(account);
    else accounts[index] = account;
  }
  return { ...snapshot, accounts };
}

/** A site signed in from a profile. A university has its own row. */
export function isBrowserSignIn(account: AccountSummary) {
  return hasNothingToType(account) && !universityDetails(account.details);
}

/** The saved sign-ins a page can be filled with. A browser sign-in has nothing to type. */
export function fillableAccounts(
  accounts: ReadonlyArray<AccountSummary>,
  url: string,
  profileId: string,
) {
  return matchingAccounts(accounts, url, profileId).filter((account) => !hasNothingToType(account));
}

/** The domain of the address a browser profile was imported from, such as mail.huji.ac.il. */
export function profileAddressDomain(
  snapshot: Pick<AccountsSnapshot, "profiles"> | null | undefined,
  profileId: string,
) {
  const record = snapshot?.profiles.find((profile) => profile.profileId === profileId);
  return record?.source?.email?.split("@")[1];
}

/**
 * The HUJI address to offer for an account: its own, else the one its browser profile is connected
 * with, else the only one saved there, else the same of every profile. A connected profile says who
 * the person is, so it comes before its saved logins. Where two differ, the next one is asked; with
 * none left, it is the person's to say.
 */
export function suggestedHujiEmail(
  snapshot: Pick<AccountsSnapshot, "accounts" | "profiles">,
  account: AccountSummary,
) {
  const { details } = account;
  if (details.kind !== "website") return "";
  if (hujiEmail(details.username)) return details.username;
  const own = details.profileId ?? DEFAULT_BROWSER_PROFILE_ID;
  const connected = snapshot.profiles.map((record) => ({
    profileId: record.profileId,
    email: record.source?.email,
  }));
  const saved = snapshot.accounts.flatMap((row) =>
    row.details.kind === "website"
      ? [
          {
            profileId: row.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID,
            email: row.details.username,
          },
        ]
      : [],
  );
  const here = (entry: { profileId: string }) => entry.profileId === own;
  for (const entries of [connected.filter(here), saved.filter(here), connected, saved]) {
    const found = entries.map(({ email }) => email).filter(hujiEmail);
    if (new Set(found.map((email) => email.toLowerCase())).size === 1) return found[0]!;
  }
  return "";
}

/** The sites a browser profile's saved sign-ins are for. */
export function profileSignInSites(
  snapshot: Pick<AccountsSnapshot, "accounts"> | null | undefined,
  profileId: string,
) {
  return (snapshot?.accounts ?? []).flatMap(({ details }) =>
    details.kind === "website" && details.profileId === profileId ? details.sites : [],
  );
}

/** Google knows this profile's accounts, and none of them works here any more. */
export function signedOutOfGoogle(accounts: ReadonlyArray<AccountSummary>, profileId: string) {
  const rows = accounts.filter(
    ({ details }) =>
      details.kind === "website" &&
      details.profileId === profileId &&
      details.sites.includes(GOOGLE_SITE),
  );
  return rows.length > 0 && rows.every(({ signIn }) => signIn?.state === "signed-out");
}

/** The source profile a linked profile came from, when its picture, colour or name changed there. */
export function changedSourceProfile(
  record: BrowserProfileRecord,
  sources: ReadonlyArray<MergedSource>,
): MergedSourceProfile | undefined {
  const linked = record.source;
  if (!linked) return undefined;
  const candidates = sources.find((source) => source.id === linked.browser)?.profiles ?? [];
  // Older links have no folder; their name and email still identify the profile when unique.
  const named = candidates.filter(
    (profile) => profile.name === linked.profileName && profile.email === linked.email,
  );
  const profile = linked.directory
    ? candidates.find((candidate) => candidate.directory === linked.directory)
    : named.length === 1
      ? named[0]
      : undefined;
  if (!profile) return undefined;
  // A picture or colour that could not be read keeps the one already shown.
  return (profile.picture && profile.picture !== record.picture) ||
    (profile.color && profile.color !== record.color) ||
    profile.name !== linked.profileName ||
    profile.email !== linked.email ||
    profile.directory !== linked.directory
    ? profile
    : undefined;
}

/** Whether a university's sign-in was last seen working. */
export const signedIntoUniversity = (account: AccountSummary) =>
  account.signIn?.state === "signed-in";

/** What each kind of account is called on screen. */
export const KIND_LABELS: Readonly<Record<AccountDetails["kind"], string>> = {
  website: msg("Website sign-in"),
  "api-key": msg("API key"),
  database: msg("Database"),
  "cli-login": msg("Command-line login"),
};

/**
 * The scope after ticking or unticking one entry of the "Available in" menu. Unticking a project
 * while all projects are allowed keeps every other current project; unticking "All projects"
 * leaves none.
 */
export function toggleScope(
  scope: GrantScope,
  projectIds: ReadonlyArray<ProjectId>,
  entry: { readonly type: "all" } | { readonly type: "project"; readonly projectId: ProjectId },
  checked: boolean,
): GrantScope {
  if (entry.type === "all")
    return checked ? { type: "all-projects" } : { type: "projects", projectIds: [] };
  const current = scope.type === "all-projects" ? projectIds : scope.projectIds;
  const next = checked
    ? [...new Set([...current, entry.projectId])]
    : current.filter((id) => id !== entry.projectId);
  return { type: "projects", projectIds: next };
}

type ProviderManagedAccount = {
  kind: "claude" | "codex" | "droid" | "scient";
  id: string;
  instanceId: ProviderInstanceId;
  name: string;
  href: "/settings/extensions/installed";
  /** Set when a known connection stopped working, or while it is being checked. */
  connection?: "needs-sign-in" | "failed" | "checking";
};

/** One GitHub login, with each use of it kept apart: one working use never marks another. */
export interface GitHubIdentity {
  /** `host:login`, lower case. */
  readonly id: string;
  readonly host: string;
  readonly login: string;
  /** Source Control holds this login; how, when the server says, and whether its sign-in ended. */
  readonly sourceControl?: {
    readonly via: "gh" | "app" | "token" | undefined;
    readonly signedOut?: boolean;
  };
  /** The connector borrowing this login from Source Control. */
  readonly connector?: ConnectorSummary;
}

/**
 * GitHub logins Scient has actually seen: Source Control's, and those its connectors were
 * connected as. A connector with its own token says nothing about whose it is, so it stays apart.
 */
export function githubIdentities(
  managed: AccountsSnapshot["managedElsewhere"],
  connectors: ReadonlyArray<ConnectorSummary>,
): ReadonlyArray<GitHubIdentity> {
  const identities = new Map<string, GitHubIdentity>();
  const keyOf = (host: string, login: string) => `${host.toLowerCase()}:${login.toLowerCase()}`;
  for (const row of managed ?? []) {
    if (row.kind !== "github") continue;
    const host = row.detail ?? "github.com";
    const id = keyOf(host, row.name);
    identities.set(id, {
      id,
      host,
      login: row.name,
      sourceControl: { via: row.via, ...(row.signedOut ? { signedOut: true } : {}) },
    });
  }
  for (const connector of connectors) {
    if (connector.auth.type !== "source-control") continue;
    const { host, account } = connector.auth;
    const id = keyOf(host, account);
    identities.set(id, { ...(identities.get(id) ?? { id, host, login: account }), connector });
  }
  return [...identities.values()];
}

type ManagedRowsByInstance = ReadonlyMap<ProviderInstanceId, ReadonlyArray<ProviderManagedAccount>>;

/** One of an agent's connections as a row; its id keeps the name the agent reports. */
const managedRow = (
  kind: ProviderManagedAccount["kind"],
  provider: ServerProvider,
  idName: string,
  name = idName,
) => ({
  kind,
  id: JSON.stringify([provider.instanceId, idName]),
  instanceId: provider.instanceId,
  name,
  href: "/settings/extensions/installed" as const,
});

function claudeRows(
  provider: ServerProvider,
  servers: NonNullable<ServerProvider["mcpServers"]>,
  previous: ReadonlyArray<ProviderManagedAccount>,
) {
  // A refused connection shows from the first load; one being checked shows once it was listed.
  const known = (server: { readonly name: string }) =>
    previous.some((row) => row.id === JSON.stringify([provider.instanceId, server.name]));
  return servers
    .filter(
      (server) =>
        server.scope === "claudeai" &&
        (server.status === "connected" ||
          server.status === "needs-auth" ||
          server.status === "failed" ||
          (server.status !== "disabled" && known(server))),
    )
    .map((server) => ({
      // Claude names its own connectors "claude.ai <name>"; the row already says Claude.
      ...managedRow(
        "claude",
        provider,
        server.name,
        server.name.replace(/^claude\.ai[ :·-]*/i, ""),
      ),
      ...(server.status === "needs-auth"
        ? { connection: "needs-sign-in" as const }
        : server.status === "failed"
          ? { connection: "failed" as const }
          : server.status === "pending" || server.status === "unknown"
            ? { connection: "checking" as const }
            : {}),
    }));
}

/** The ChatGPT apps Scient Agent's own ChatGPT sign-in reaches. */
function scientRows(provider: ServerProvider, servers: NonNullable<ServerProvider["mcpServers"]>) {
  return servers
    .filter((server) => server.scope === "chatgpt" && server.status === "connected")
    .map((server) => managedRow("scient", provider, server.name));
}

function codexRows(
  provider: ServerProvider,
  plugins: NonNullable<ServerProvider["plugins"]>,
  servers: ServerProvider["mcpServers"],
) {
  // Apps of Codex's ChatGPT account, whether or not a plugin brought them; one row per app.
  const apps = new Map(
    [
      ...plugins.flatMap((plugin) => plugin.apps ?? []).filter((app) => app.connected),
      ...(servers ?? [])
        .filter((server) => server.scope === "chatgpt" && server.status === "connected")
        .map((server) => ({ name: server.name })),
    ].map((app) => [app.name, app]),
  );
  return [...apps].map(([id, app]) => managedRow("codex", provider, id, app.name));
}

/** Droid's servers holding the user's sign-in; a local server or one never signed in is not one. */
function droidRows(provider: ServerProvider, servers: NonNullable<ServerProvider["mcpServers"]>) {
  return servers
    .filter((server) => server.signedIn === true)
    .map((server) => managedRow("droid", provider, server.name));
}

/**
 * Claude, Codex and Droid connections, kept steady while their inventory is unknown or refreshing.
 * Other agents don't report which of their connectors hold a sign-in, so they have no rows.
 * `providers` is the live list (which instances count), `inventory` the last extensions reply.
 */
export function providerManagedAccounts(
  providers: ReadonlyArray<ServerProvider>,
  inventory: ReadonlyArray<ServerProvider>,
  previous: ManagedRowsByInstance,
): { rows: ReadonlyArray<ProviderManagedAccount>; next: ManagedRowsByInstance } {
  const next = new Map<ProviderInstanceId, ReadonlyArray<ProviderManagedAccount>>();
  for (const provider of providers) {
    if (!provider.enabled || !provider.installed) continue;
    if (!["claudeAgent", "codex", "droid", "scient"].includes(provider.driver)) continue;
    const known = inventory.find((entry) => entry.instanceId === provider.instanceId);
    const kept = previous.get(provider.instanceId) ?? [];
    const rows =
      provider.driver === "codex"
        ? known?.plugins
          ? codexRows(provider, known.plugins, known.mcpServers)
          : kept
        : !known?.mcpServers
          ? kept
          : provider.driver === "claudeAgent"
            ? claudeRows(provider, known.mcpServers, kept)
            : provider.driver === "scient"
              ? scientRows(provider, known.mcpServers)
              : droidRows(provider, known.mcpServers);
    next.set(provider.instanceId, rows);
  }
  // Agents signed in to one known account report the same connectors: one connection, one row.
  // Without an account (Droid reports none), each agent's connector stays its own row.
  const owner = (instanceId: ProviderInstanceId) =>
    providers.find((provider) => provider.instanceId === instanceId)?.auth.email ?? instanceId;
  const seen = new Set<string>();
  const rows = [...next.values()]
    .flat()
    .filter((row) => {
      const key = JSON.stringify([row.kind, owner(row.instanceId), row.name]);
      return !seen.has(key) && Boolean(seen.add(key));
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
  return { rows, next };
}

/** Agents the person turned on that report no sign-in: each is a connection to reconnect. */
export const signedOutAgents = (providers: ReadonlyArray<ServerProvider>) =>
  providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      provider.auth.status === "unauthenticated" &&
      provider.auth.required !== false,
  );

export type ProviderRowsCache = Map<string, { connection: object; rows: ManagedRowsByInstance }>;

/** Kept rows belong to the connection that read them; a new, lost or unpermitted one clears them. */
export function steadyProviderRows(
  cache: ProviderRowsCache,
  environmentId: string,
  live: {
    connection: object | null;
    canRead: boolean;
    permitted: boolean;
    providers: ReadonlyArray<ServerProvider>;
    inventory: ReadonlyArray<ServerProvider>;
  },
) {
  const cached = cache.get(environmentId);
  if (!live.connection || !live.canRead || !live.permitted) {
    cache.delete(environmentId);
    return [];
  }
  const previous = cached?.connection === live.connection ? cached.rows : new Map();
  const { rows, next } = providerManagedAccounts(live.providers, live.inventory, previous);
  cache.set(environmentId, { connection: live.connection, rows: next });
  return rows;
}

const KEY_PREFIXES = [
  ["sk-ant-", "Anthropic"],
  ["sk-or-", "OpenRouter"],
  ["sk-proj-", "OpenAI"],
  ["sk-", "OpenAI"],
  ["hf_", "Hugging Face"],
  ["ghp_", "GitHub token"],
  ["github_pat_", "GitHub token"],
  ["gho_", "GitHub token"],
  ["glpat-", "GitLab token"],
  ["AIza", "Google Gemini"],
] as const;

export function recognizeAccountKey(value: string): CatalogueEntry | undefined {
  const key = value.trim();
  if (/\s/.test(key)) return undefined;
  const match = KEY_PREFIXES.find(
    ([prefix]) => key.startsWith(prefix) && key.length > prefix.length,
  );
  return match && accountCatalogue.find((entry) => entry.name === match[1]);
}

export const CLI_LOGIN_COMMANDS: Readonly<Record<string, string>> = {
  gh: "gh auth login --web",
  aws: "aws configure sso",
  wrangler: "wrangler login",
  gcloud: "gcloud auth login",
  glab: "glab auth login",
};

/**
 * A row left at Needs you that Needs you no longer holds: its hand-off ended with a restart, or the
 * person dismissed it. The row then says Interrupted beside Sign in, as the band and dot show nothing.
 */
export const signInInterrupted = (
  account: Pick<AccountSummary, "accountId" | "signIn">,
  snapshot: Pick<AccountsSnapshot, "attempts" | "handoffs" | "needsYou">,
) =>
  account.signIn?.state === "needs-you" &&
  ![...(snapshot.attempts ?? []), ...(snapshot.handoffs ?? []), ...(snapshot.needsYou ?? [])].some(
    (waiting) => waiting.accountId === account.accountId,
  );

const AUTOMATIC_SIGN_IN_REASONS: Readonly<
  Record<Exclude<AutomaticSignInBlock, "site-failed" | "site-busy">, string>
> = {
  limited: msg("Scient waits an hour, as the site asked"),
  "password-rejected": msg("Scient waits for a password that works"),
  "code-rejected": msg("Scient waits for a 2FA key that works"),
  "needs-you": msg("Scient waits for you to finish signing in"),
  failed: msg("Scient waits a while before trying again"),
  "one-session": msg("Scient signs in here only when you ask"),
  "signed-out": msg("You signed out, so Scient signs in only when you ask"),
  "renewal-off": msg("Renew sign-ins automatically is off"),
};

// A snapshot's rows never change in place: one pass over them serves every row on the page.
const snapshotLogins = new WeakMap<AccountsSnapshot["accounts"], ReturnType<typeof loginIndex>>();
const loginsOf = (rows: AccountsSnapshot["accounts"]) => {
  const known = snapshotLogins.get(rows);
  if (known) return known;
  const index = loginIndex(rows);
  snapshotLogins.set(rows, index);
  return index;
};

/**
 * Why Scient won't sign a row that needs it back in by itself (`automaticSignInBlocks`), in a few
 * words; the row's Sign in gets past each. Nothing for a row Scient can sign in itself. `clock`
 * names the time the login's hour ends.
 */
export function automaticSignInReason(
  account: AccountSummary,
  snapshot: Pick<AccountsSnapshot, "accounts" | "renewAutomatically" | "signInHours">,
  nowMs: number,
  resolve: MessageResolver,
  clock: (iso: string) => string = (iso) => iso,
) {
  if (account.details.kind !== "website" || account.secrets.password === undefined) return;
  if (account.signIn?.state !== "signed-out" && !signInStopped(account.signIn)) return;
  const hour = signInHourOf(snapshot.signInHours, account.accountId, nowMs);
  const [block] = automaticSignInBlocks({
    account,
    ...loginsOf(snapshot.accounts).of(account),
    renewAutomatically: snapshot.renewAutomatically ?? true,
    caller: "unattended",
    nowMs,
    siteBudget: hour?.block,
  });
  if (block === undefined) return;
  if (block !== "site-failed" && block !== "site-busy")
    return resolve(AUTOMATIC_SIGN_IN_REASONS[block]);
  if (!hour) return;
  const time = clock(hour.until);
  return block === "site-failed"
    ? resolve(msg`Scient tries again by itself after ${{ time }}`)
    : resolve(msg`Scient waits for the sign-in in your tab until ${{ time }}`);
}

/** The account's sign-in state in a few words, or nothing when there is nothing to say. */
export function accountStatusLabel(
  account: Pick<AccountSummary, "signIn"> & {
    readonly details?: AccountSummary["details"];
  },
  relativeTime: (iso: string) => string,
  resolve: MessageResolver,
  interrupted = false,
  /** Scient can sign this university in by itself when a paper needs it (`readyToSignIn`). */
  ready = false,
): string | null {
  const signIn = account.signIn;
  // A refused key is the one thing a key's check says.
  if (account.details?.kind === "api-key")
    return signIn?.state === "failed" ? resolve(msg("Key refused")) : null;
  const university = account.details && universityDetails(account.details);
  if (!signIn) return university ? resolve(msg("Not signed in yet")) : null;
  // Its session ended or is unknown, or a failure's hold has lifted, which Scient mends by itself.
  // "Signed out" there would read as something for the person to fix; a failure is worth knowing.
  if (
    ready &&
    university &&
    (signIn.state === "signed-out" || signIn.state === "unknown" || signIn.state === "failed")
  ) {
    const detail =
      signIn.state === "failed"
        ? accountStatusLabel(account, relativeTime, resolve, interrupted)
        : resolve(READY_DETAIL);
    return `${resolve(UNIVERSITY_STATUS_LABELS.ready)} · ${detail}`;
  }
  switch (signIn.state) {
    case "signed-in": {
      if (university) return resolve(msg("Signed in"));
      const who = account.details?.kind === "website" ? account.details.username : undefined;
      const time = relativeTime(signIn.at);
      return who
        ? resolve(msg`Signed in as ${{ who }} · ${{ time }}`)
        : resolve(msg`Signed in · ${{ time }}`);
    }
    case "signed-out":
      // A university the person signed out of stays that way until they sign in.
      return university && signIn.by !== "action"
        ? resolve(msg("Sign in needed"))
        : resolve(msg("Signed out"));
    case "needs-you":
      return interrupted ? resolve(msg("Interrupted")) : resolve(msg("Needs you"));
    case "password-rejected":
      return resolve(msg("Password rejected"));
    case "code-rejected":
      return resolve(msg("Code rejected"));
    case "limited":
      return resolve(msg("Site is limiting access"));
    case "unknown":
      // The site wasn't reached from this computer: nothing is known about the sign-in.
      if (signIn.unreachable) return resolve(msg("Can't reach"));
      return signIn.from === "import"
        ? resolve(msg("Imported"))
        : signIn.from === "copy"
          ? resolve(msg("Copied"))
          : // An action that said nothing yet about the site, such as a changed password.
            signIn.by === "action" && signIn.detail
            ? signIn.detail
            : resolve(msg("Couldn't check"));
    // A failed attempt holds automatic sign-ins for a while (`signInHeld`); Sign in sits beside it.
    case "failed":
      return resolve(msg`Sign-in failed · ${{ time: relativeTime(signIn.at) }}`);
  }
}

const ACTIVITY_LABELS: Readonly<Record<AccountUseAction, string>> = {
  "sign-in": msg("Signed in"),
  credentials: msg("Read its credentials"),
  request: msg("Made a request"),
  "browser-session": msg("Used its sign-in in a script"),
  "open-profile": msg("Opened a browser tab"),
};
const DENIED_LABELS: Readonly<Record<AccountUseAction, string>> = {
  "sign-in": msg("Denied: signed in"),
  credentials: msg("Denied: read its credentials"),
  request: msg("Denied: made a request"),
  "browser-session": msg("Denied: used its sign-in in a script"),
  "open-profile": msg("Denied: opened a browser tab"),
};
const FAILED_LABELS: Readonly<Record<AccountUseAction, string>> = {
  "sign-in": msg("Failed: signed in"),
  credentials: msg("Failed: read its credentials"),
  request: msg("Failed: made a request"),
  "browser-session": msg("Failed: used its sign-in in a script"),
  "open-profile": msg("Failed: opened a browser tab"),
};
const SIGN_IN_OUTCOME_LABELS: Readonly<
  Record<NonNullable<AccountActivityEntry["signInOutcome"]>, string>
> = {
  "signed-in": msg("Signed in"),
  "needs-user": msg("Needed you"),
  "password-rejected": msg("Password rejected"),
  "code-rejected": msg("Code rejected"),
  limited: msg("Site limited access"),
  failed: msg("Sign-in failed"),
};

/** One line of an account's activity; `where` names the conversation. */
function activityLine(
  entry: AccountActivityEntry,
  where: string | undefined,
  resolve: MessageResolver,
) {
  const what = resolve(
    entry.keptTyped === "kept"
      ? msg("Kept the password you typed")
      : entry.keptTyped === "linked"
        ? msg("The typed password wasn't kept: it lives in its linked password store")
        : entry.decision === "denied"
          ? DENIED_LABELS[entry.action]
          : entry.signInOutcome
            ? SIGN_IN_OUTCOME_LABELS[entry.signInOutcome]
            : entry.outcome === "error"
              ? FAILED_LABELS[entry.action]
              : ACTIVITY_LABELS[entry.action],
  );
  // A failed sign-in names the page it ended on and what that page said.
  const ended =
    entry.lastPage && entry.detail && URL.canParse(entry.detail)
      ? [new URL(entry.detail).host, ...(entry.lastPage.said ? [`“${entry.lastPage.said}”`] : [])]
      : [];
  return [what, ...ended, ...(where ? [where] : [])].join(" · ");
}

/** Keys Scient kept from removed agents of this kind: the latest for each setting. */
export function keptAgentKeys(accounts: ReadonlyArray<AccountSummary>, agent: string) {
  const bySetting = new Map<string, AccountSummary>();
  for (const account of accounts.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const from = account.details.kind === "api-key" ? account.details.keptFrom : undefined;
    if (from?.agent === agent) bySetting.set(from.setting, account);
  }
  return [...bySetting.values()];
}

/** A place that uses a key, and the settings page where it does. */
export interface KeyUse {
  readonly label: string;
  readonly href:
    | "/settings/providers"
    | "/settings/custom-models"
    | "/settings/voice"
    | "/settings/extensions/installed"
    | "/settings/documents";
  readonly consumerName?: string;
  readonly consumerId?: string;
  /** The service refused the key here, as it is now. */
  readonly refused?: boolean;
  /** A connector's own page, where it is repaired. */
  readonly connectorId?: string;
  /** The agent variable that follows the key. */
  readonly link?: { readonly instanceId: string; readonly variable: string };
}

/** One key in the API keys card, wherever it is stored; never its value. */
export type ApiKeyRow = {
  readonly id: string;
  readonly name: string;
  readonly service: string | undefined;
  readonly uses: ReadonlyArray<KeyUse>;
} & (
  | {
      readonly stored: "accounts";
      readonly account: AccountSummary;
      /** Files with their own copy of this key, which editing here doesn't rewrite. */
      readonly files: ReadonlyArray<string>;
    }
  /** Custom models' own store, which Accounts seals: kept already. */
  | { readonly stored: "custom-models" }
  | { readonly stored: "agent"; readonly instanceId: string; readonly variable: string }
  /** Each file's copy is its own key until Scient has compared their values. */
  | { readonly stored: "files"; readonly file: string }
);

/** Search only metadata shown in Accounts. Never search free-form notes, files or secret fields. */
export function matchesAccount({ name, details }: AccountSummary, query: string) {
  const text = query.trim().toLowerCase();
  return (
    !text ||
    [
      name,
      ...("sites" in details ? details.sites : []),
      details.kind === "website" ? details.username : undefined,
      details.kind === "database" ? details.host : undefined,
      details.kind === "cli-login"
        ? details.simpleSecret
          ? details.simpleSecret.identifier
          : details.tool
        : undefined,
    ].some((value) => value?.toLowerCase().includes(text))
  );
}

export function matchesKey(row: ApiKeyRow, query: string) {
  const text = query.trim().toLowerCase();
  return (
    !text ||
    (row.stored === "accounts" && matchesAccount(row.account, text)) ||
    [row.name, row.service, ...row.uses.flatMap((use) => [use.label, use.consumerName])].some(
      (value) => value?.toLowerCase().includes(text),
    )
  );
}

/** Where a key not kept in Accounts lives, or nothing when it is kept. */
export function onlyIn(row: ApiKeyRow, resolve: MessageResolver) {
  if (row.stored === "agent")
    return resolve(msg`Only in ${{ agent: row.uses[0]?.label ?? "" }} settings`);
  return row.stored === "files" ? resolve(msg`Only in ${{ file: row.file }}`) : undefined;
}

/**
 * Every key Scient knows, one row each: API-key accounts with the agent variables and Custom
 * models connection that use them, then agent secret variables and plain-file keys not kept here.
 */
export function apiKeyRows(input: {
  readonly accounts: ReadonlyArray<AccountSummary>;
  readonly keyLinks: AccountsSnapshot["keyLinks"];
  readonly instances: Readonly<
    Record<
      string,
      {
        readonly displayName?: string | undefined;
        readonly driver: string;
        readonly environment?:
          | ReadonlyArray<{ readonly name: string; readonly sensitive: boolean }>
          | undefined;
      }
    >
  >;
  readonly customModelKeys: AccountsSnapshot["customModelKeys"];
  readonly keyConsumers?: AccountsSnapshot["keyConsumers"];
  readonly keyRefusals?: KeyUseSources["keyRefusals"];
  readonly connectors?: KeyUseSources["connectors"];
  readonly libraryKeys?: KeyUseSources["libraryKeys"];
  readonly textGenerators?:
    | Readonly<Record<string, { readonly label?: string | undefined; readonly apiKey: unknown }>>
    | undefined;
  readonly plainKeys: ReadonlyArray<AccountPlainKey>;
  readonly driverName: (driver: string) => string;
  readonly resolve: MessageResolver;
}): ReadonlyArray<ApiKeyRow> {
  const { resolve } = input;
  const uses = new Map<string, KeyUse[]>();
  const keys = input.accounts.filter((account) => account.details.kind === "api-key");
  const used = (accountId: string, use: KeyUse) =>
    uses.set(accountId, [...(uses.get(accountId) ?? []), use]);
  const byReference = (sources: KeyUseSources) => {
    for (const [accountId, found] of referencedKeyUses(sources, resolve))
      for (const use of found) used(accountId, use);
  };
  byReference({
    keyConsumers: input.keyConsumers,
    accounts: input.accounts,
    keyLinks: input.keyLinks,
    instances: input.instances,
    driverName: input.driverName,
    textGenerators: input.textGenerators,
    connectors: input.connectors,
    libraryKeys: input.libraryKeys,
    keyRefusals: input.keyRefusals,
  });
  const migratedIds = new Set(
    (input.keyConsumers ?? []).filter(({ kind }) => kind === "custom-model").map(({ id }) => id),
  );
  const others: ApiKeyRow[] = [];
  for (const [instanceId, instance] of Object.entries(input.instances))
    for (const variable of instance.environment ?? []) {
      if (!variable.sensitive) continue;
      const label = instance.displayName ?? input.driverName(instance.driver);
      const accountId = input.keyLinks?.find(
        (link) => link.instanceId === instanceId && link.variable === variable.name,
      )?.accountId;
      const link = { instanceId, variable: variable.name };
      // A link to a removed account leaves its last key in the variable only.
      if (!accountId || !keys.some((account) => account.accountId === accountId))
        others.push({
          id: `agent:${instanceId}:${variable.name}`,
          name: variable.name,
          service: undefined,
          uses: [{ label, href: "/settings/providers" }],
          stored: "agent",
          ...link,
        });
    }

  for (const connection of input.customModelKeys.filter(
    ({ connectionId }) => !migratedIds.has(connectionId),
  )) {
    const use = { label: resolve(msg("Custom models")), href: "/settings/custom-models" } as const;
    const account = keys.find(({ secrets }) => {
      const source = secrets.token?.source;
      return source?.type === "custom-model" && source.connectionId === connection.connectionId;
    });
    if (account) used(account.accountId, use);
    else
      others.push({
        id: `custom-model:${connection.connectionId}`,
        name: connection.name,
        service: connection.origin,
        uses: [use],
        stored: "custom-models",
      });
  }
  const byName = (a: ApiKeyRow, b: ApiKeyRow) =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  return [
    ...[
      ...keys.map((account): ApiKeyRow => ({
        id: `account:${account.accountId}`,
        name: account.name,
        service:
          account.details.kind === "api-key"
            ? account.details.sites.join(", ") || account.details.envName
            : undefined,
        uses: uses.get(account.accountId) ?? [],
        stored: "accounts",
        account,
        files: input.plainKeys.flatMap(({ file, name, kept }) =>
          kept && account.details.kind === "api-key" && account.details.envName === name
            ? [file]
            : [],
        ),
      })),
      ...others.filter((row) => row.stored === "custom-models"),
    ].toSorted(byName),
    ...[
      ...others.filter((row) => row.stored === "agent"),
      ...input.plainKeys.flatMap((key): ApiKeyRow[] =>
        key.kept
          ? []
          : [
              {
                id: `files:${key.file}:${key.name}`,
                name: key.name,
                service: undefined,
                uses: [],
                stored: "files",
                file: key.file,
              },
            ],
      ),
    ].toSorted(byName),
  ];
}

/**
 * What a typed sign-in leads to once it works: `update` the same login with its new password (no
 * card), `save-new` another username where a saved one was refused, `offer` the Save card for
 * anything else new, `none` for the saved password.
 */
export function captureFollowUp(
  result: {
    readonly result: "new" | "password-changed" | "same";
    readonly accountId?: string | undefined;
    readonly choices?: ReadonlyArray<string> | undefined;
  },
  sameSite: ReadonlyArray<AccountSummary>,
): "update" | "save-new" | "offer" | "none" {
  if (result.result === "same") return "none";
  if (result.result === "password-changed")
    return (result.choices?.length ?? 0) > 1 || result.accountId === undefined ? "offer" : "update";
  const refused = sameSite.some(
    (account) =>
      isSavedPassword(account) &&
      (account.secrets.password?.refusedAt !== undefined ||
        account.signIn?.state === "password-rejected"),
  );
  return refused ? "save-new" : "offer";
}

/** One line of an account's Activity: a use, or a change an agent made (AMENDMENTS 56). */
export type ActivityItem = AccountActivityEntry | AccountChange;

const CHANGE_LABELS: Readonly<Record<AccountChange["change"], string>> = {
  edit: msg("Edited by an agent"),
  controls: msg("Controls tightened by an agent"),
  remove: msg("Removed by an agent"),
  restore: msg("Brought back by an agent"),
  "save-offer": msg("Offer to save turned back on by an agent"),
  clear: msg("Cleared by an agent"),
  "sign-out": msg("Signed out by an agent"),
  copy: msg("Copied by an agent"),
  move: msg("Moved by an agent"),
  merge: msg("Merged by an agent"),
  fold: msg("Merged into Main by an agent"),
  refresh: msg("Refreshed from its browser by an agent"),
};

/** An account's uses and agents' changes to it, newest first. */
export function activityWithChanges(
  entries: ReadonlyArray<AccountActivityEntry>,
  changes: ReadonlyArray<AccountChange> | undefined,
  target: AccountTarget,
): ReadonlyArray<ActivityItem> {
  const same = (other: AccountTarget) =>
    other.type === target.type &&
    (other.type === "account"
      ? target.type === "account" && other.accountId === target.accountId
      : target.type === "profile" && other.profileId === target.profileId);
  return [...entries, ...(changes ?? []).filter((change) => same(change.target))].toSorted((a, b) =>
    b.at.localeCompare(a.at),
  );
}

export function activityItemLine(
  item: ActivityItem,
  where: string | undefined,
  resolve: MessageResolver,
) {
  if (!("change" in item)) return activityLine(item, where, resolve);
  const what = item.detail
    ? `${resolve(CHANGE_LABELS[item.change])}: ${item.detail}`
    : resolve(CHANGE_LABELS[item.change]);
  return where ? `${what} · ${where}` : what;
}
