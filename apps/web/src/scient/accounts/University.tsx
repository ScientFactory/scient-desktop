import { msg, T, useGT, useMessages } from "gt-react";
import {
  ACCOUNTS_PROTOCOL_13,
  type AccountDetails,
  type BrowserProfileRecord,
  type AccountId,
  type AccountSummary,
  type Institution,
  type UniversitySignOutTarget,
} from "@t3tools/contracts/scient/accounts";
import { DEFAULT_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { libraryLink, universitiesOf } from "@t3tools/shared/scientPaperLinks";
import {
  manualUniversityLogin,
  glanceKey,
  type UniversityGroup,
} from "@t3tools/shared/scientUniversityGroups";
import { signedOutOnPurpose } from "@t3tools/shared/scientAccountSignIn";
import { siteMatchesUrl, siteOf } from "@t3tools/shared/scientSiteMatch";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, GraduationCapIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import { useClientSettings } from "~/hooks/useSettings";
import { Checkbox } from "~/components/ui/checkbox";
import { NativeSelect } from "~/components/ui/select";
import { Input } from "~/components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { activeProfiles } from "./activeProfiles";
import { libraryLinkTemplate } from "./accountsView";
import { accountsState } from "./accountsState";
import { SiteFavicon } from "./AccountLogo";
import { useAccountCommand, useAccounts } from "./useAccounts";
import { useNowPast } from "./useNowPast";
import { useSignIn } from "./useSignIn";
import { useRemoveWithUndo } from "./removeWithUndo";
import { useSiteSignOut } from "./siteSignOut";
import {
  failedSaying,
  holdEnds,
  lastEndOf,
  openSignOut,
  readyDetail,
  recentEnd,
  signingIn,
  universityHandoff,
  unclearedHost,
  shownUniversities,
  signInRow,
  UNIVERSITY_STATUS_LABELS,
  universityStatus,
  speaksUniversityProtocol,
  universityWaiting,
} from "./universityView";
import { parseUrl } from "@t3tools/shared/url";

const SEARCH_DELAY_MS = 300;

/** The domain of a university address among saved sign-ins. Only a domain is ever searched. */
function universityDomain(accounts: ReadonlyArray<AccountSummary>) {
  for (const { details } of accounts) {
    if (details.kind !== "website") continue;
    const domain = details.username?.split("@")[1]?.toLowerCase();
    if (domain && /\.(?:edu|ac\.[a-z]{2}|edu\.[a-z]{2})$/.test(domain)) return domain;
  }
  return undefined;
}

export function UniversityIcon({ site, className }: { site: string; className?: string }) {
  return (
    <SiteFavicon
      site={site}
      className={className ?? "size-7"}
      fallback={<GraduationCapIcon className="size-4 text-muted-foreground" />}
    />
  );
}

type UniversityScope = NonNullable<
  Extract<AccountDetails, { kind: "website" }>["universityProfiles"]
>;

export function UniversityProfiles({
  home,
  records,
  value,
  onChange,
  disabled,
}: {
  home: string;
  records: ReadonlyArray<BrowserProfileRecord>;
  value: UniversityScope;
  onChange: (value: UniversityScope) => void;
  disabled?: boolean;
}) {
  const gt = useGT();
  const profiles = activeProfiles(
    useClientSettings((s) => s.browserProfiles),
    records,
  ).filter((p) => p.kind === "persistent");
  const name = profiles.find((p) => p.id === home)?.name ?? gt`Sign-in profile`;
  return (
    <div className="grid min-w-0 gap-1.5 text-sm">
      <label className="grid min-w-0 gap-1">
        <T>University access</T>
        <NativeSelect
          disabled={disabled}
          value={typeof value === "string" ? value : "selected"}
          onChange={(event) => {
            const next = event.target.value;
            onChange(next === "all" || next === "matching" ? next : []);
          }}
        >
          <option value="matching">{gt`${{ name }} and matching profile`}</option>
          <option value="selected">{gt`Selected profiles`}</option>
          <option value="all">{gt`All browser profiles`}</option>
        </NativeSelect>
      </label>
      {typeof value !== "string" && (
        <div className="grid max-h-36 gap-1.5 overflow-y-auto">
          {profiles.map(({ id, name: label }) => (
            <label className="flex min-w-0 items-center gap-2" key={id}>
              <Checkbox
                checked={id === home || value.includes(id)}
                disabled={disabled || id === home}
                onCheckedChange={(checked) =>
                  onChange(checked ? [...value, id] : value.filter((p) => p !== id))
                }
              />
              <span className="truncate">{label}</span>
            </label>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {value === "matching"
          ? gt`For journal articles, include the profile with the same university email.`
          : value === "all"
            ? gt`Use for journal articles in current and future profiles, except private browsing.`
            : gt`Use for journal articles in these profiles. Each signs in separately.`}
      </p>
    </div>
  );
}

/**
 * Finds the user's university and goes straight to its sign-in. A university that isn't listed, or
 * only gives its people a library link, connects by that link.
 */
export function UniversityPicker({
  environmentId,
  threadId,
  autoFocus = false,
  onChosen,
}: {
  environmentId: EnvironmentId;
  /** The conversation the sign-in opens beside. */
  threadId?: ThreadId;
  autoFocus?: boolean;
  onChosen?: () => void;
}) {
  const { data, canWrite } = useAccounts(environmentId);
  const search = useAccountCommand(accountsState.searchUniversities, environmentId);
  const save = useAccountCommand(accountsState.save, environmentId);
  const startSignIn = useSignIn(environmentId);
  // A university sign-in lives in Main, so every conversation and profile choice reaches it.
  const profileId = DEFAULT_BROWSER_PROFILE_ID;
  const [scope, setScope] = useState<UniversityScope>("matching");
  const supportsProfiles = (data?.accountsProtocol ?? 0) >= ACCOUNTS_PROTOCOL_13;
  const browsing = supportsProfiles ? { universityProfiles: scope } : {};
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<ReadonlyArray<Institution>>([]);
  const [lookup, setLookup] = useState<"idle" | "searching" | "empty" | "unavailable">("idle");
  const [adding, setAdding] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [link, setLink] = useState("");
  const searchTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const searchId = useRef(0);
  const gt = useGT();

  const find = (text: string) => {
    setQuery(text);
    clearTimeout(searchTimer.current);
    const asked = (searchId.current += 1);
    setFound([]);
    if (text.trim().length < 2) return setLookup("idle");
    setLookup("searching");
    searchTimer.current = setTimeout(() => {
      void search({ query: text.trim() }).then((result) => {
        if (asked !== searchId.current) return;
        if (!result.ok) return setLookup("unavailable");
        setFound(result.value);
        setLookup(result.value.length ? "idle" : "empty");
      });
    }, SEARCH_DELAY_MS);
  };

  const connect = async (start: () => Promise<void>) => {
    if (adding) return;
    setAdding(true);
    await start().finally(() => setAdding(false));
  };
  const choose = async (university: Institution) => {
    const known = universitiesOf(data?.accounts ?? []).find(
      ({ details }) =>
        details.kind === "website" && details.institution?.entityId === university.entityId,
    );
    const saved = known
      ? undefined
      : await save({
          name: university.name,
          details: {
            kind: "website",
            sites: [university.domain],
            profileId,
            ...browsing,
            institution: university,
          },
          secrets: {},
        });
    const accountId = known?.accountId ?? (saved?.ok ? saved.value.accountId : undefined);
    if (!accountId) return;
    onChosen?.();
    await startSignIn(accountId, { university: true, ...(threadId ? { threadId } : {}) });
  };

  const address = parseUrl(link.trim());
  const valid = address?.protocol === "https:" && !address.username && !address.password;
  const addLink = async () => {
    if (!valid) return;
    const pasted = libraryLinkTemplate(link);
    const proxyUrl = pasted.includes("{url}")
      ? pasted
      : `${pasted}${pasted.includes("?") ? "&" : "?"}url={url}`;
    const pastedUrl = parseUrl(pasted);
    if (pastedUrl === null) return;
    const { hostname } = pastedUrl;
    // Named after its university; an OpenAthens link also gets the directory's entry, if listed.
    const kind = libraryLink(proxyUrl);
    const asked = kind?.kind === "openathens" ? kind.domain : hostname;
    const found = await search({ query: asked });
    const institution = found.ok
      ? found.value.find(({ domain }) => siteMatchesUrl(domain, `https://${asked}`))
      : undefined;
    const saved = await save({
      name: institution?.name ?? (kind?.kind === "openathens" ? kind.domain : hostname),
      details: {
        kind: "website",
        sites: [kind?.kind === "openathens" ? kind.domain : hostname],
        profileId,
        ...browsing,
        proxyUrl,
        ...(institution && kind?.kind === "openathens" ? { institution } : {}),
      },
      secrets: {},
    });
    if (!saved.ok) return;
    onChosen?.();
    await startSignIn(saved.value.accountId, {
      university: true,
      ...(threadId ? { threadId } : {}),
    });
  };

  return (
    <div className="grid gap-1.5">
      <Input
        autoFocus={autoFocus}
        type="search"
        aria-label={gt`Find your university`}
        placeholder={gt`University name or email domain`}
        disabled={!canWrite || adding}
        value={query}
        onChange={(event) => find(event.target.value)}
        onFocus={() => {
          const guess = universityDomain(data?.accounts ?? []);
          if (!query && guess) find(guess);
        }}
      />
      {lookup !== "idle" ? (
        <div role="status" className="px-1 text-xs text-muted-foreground">
          {lookup === "searching"
            ? gt`Searching…`
            : lookup === "empty"
              ? gt`No matches. Try your email domain or paste a library link.`
              : gt`University search is unavailable. Try again or paste a library link.`}
        </div>
      ) : null}
      {found.map((university) => (
        <button
          key={university.entityId}
          type="button"
          className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
          disabled={adding || !canWrite}
          onClick={() => void connect(() => choose(university))}
        >
          <UniversityIcon site={university.domain} />
          <span className="min-w-0">
            <span className="block truncate text-sm">{university.name}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {university.domain}
            </span>
          </span>
        </button>
      ))}
      {showLink || lookup === "empty" || lookup === "unavailable" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void connect(addLink);
          }}
        >
          <Input
            autoFocus
            type="url"
            aria-label={gt`Your library's link`}
            placeholder={gt`Paste a link from your library's website`}
            disabled={adding || !canWrite}
            value={link}
            onChange={(event) => setLink(event.target.value)}
          />
          <div className="mt-1.5 flex items-center justify-end gap-2">
            {link.trim() && !valid ? (
              <span
                role="status"
                className="text-xs text-muted-foreground"
              >{gt`Enter an https:// library link.`}</span>
            ) : null}
            <Button
              type="submit"
              size="xs"
              disabled={!canWrite || !valid || adding}
            >{gt`Continue`}</Button>
          </div>
        </form>
      ) : (
        <Button
          size="xs"
          variant="ghost-muted"
          className="justify-self-start"
          onClick={() => setShowLink(true)}
        >
          <T>My university isn't listed</T>
        </Button>
      )}
      {supportsProfiles && canWrite && (
        <UniversityProfiles
          home={profileId}
          records={data?.profiles ?? []}
          value={scope}
          onChange={setScope}
          disabled={adding}
        />
      )}
    </div>
  );
}

/**
 * Signs every membership of a university out: the server records it and names the university's
 * own hosts, which are cleared where the profile's cookies live.
 */
function useUniversitySignOut(environmentId: EnvironmentId) {
  const signOutRows = useAccountCommand(accountsState.universitySignOut, environmentId);
  const siteSignOut = useSiteSignOut(environmentId);
  const gt = useGT();
  const readSnapshot = useAccountCommand(accountsState.readSnapshot, environmentId);
  return async (group: UniversityGroup) => {
    const missed: string[] = [];
    for (const membership of group.memberships) {
      const accountId = membership.rows[0]!.accountId;
      const started = await signOutRows({ accountId });
      if (!started.ok) return;
      const { opId } = started.value;
      const cleared: Array<UniversitySignOutTarget> = [];
      for (const target of started.value.sites) {
        // A newer sign-in ended this sign-out: its session is not this sign-out's to clear.
        const now = await readSnapshot({});
        if (!now.ok || !now.value.universitySignOuts?.some((op) => op.opId === opId)) break;
        if (await siteSignOut.signOut(target.profileId, target.site, true)) cleared.push(target);
        else missed.push(target.site);
      }
      // What's left stays with the sign-out, shown and on offer until it is cleared.
      if (opId) await signOutRows({ accountId, opId, cleared });
    }
    window.dispatchEvent(new Event("scient-accounts-session-changed"));
    const host = missed.find((site) => siteOf(site) !== site);
    if (missed.length)
      toastManager.add({
        type: "error",
        title: host
          ? gt`Couldn't fully sign out · ${{ host }}`
          : gt`Couldn't sign out of ${{ name: group.name }} everywhere`,
      });
  };
}

/** Removes a university with all its rows at once; one Undo brings every row back. */
export function useRemoveUniversity(environmentId: EnvironmentId) {
  const { removeAccounts } = useRemoveWithUndo(environmentId);
  return (group: UniversityGroup) => removeAccounts(group.rows, group.name);
}

/** Another of a university's rows to sign in through: by its username, else by its route. */
function signInLabel(row: AccountSummary, group: UniversityGroup) {
  const username = row.details.kind === "website" ? row.details.username : undefined;
  if (username && group.memberships.length > 1) return msg`Sign in as ${{ username }}`;
  return row.details.kind === "website" && row.details.proxyUrl
    ? msg("Sign in through the library link")
    : msg("Sign in through the university");
}

/** What each of a university's rows is, for its Edit item. */
function routeLabel(row: AccountSummary) {
  if (row.details.kind !== "website") return msg("Edit");
  if (row.details.proxyUrl) return msg("Edit library link");
  return msg("Edit university sign-in");
}

/**
 * A university's Settings row stands for all of its rows: Sign out signs every membership out, and
 * each other row keeps its own Edit.
 */
export function UniversityRowMenu({
  environmentId,
  group,
  onEdit,
}: {
  environmentId: EnvironmentId;
  group: UniversityGroup;
  onEdit: (account: AccountSummary) => void;
}) {
  const { data } = useAccounts(environmentId);
  const signOut = useUniversitySignOut(environmentId);
  const messages = useMessages();
  // While a sign-in runs, its end comes first; Sign out follows it.
  const signedIn =
    (group.rows.some(({ signIn }) => signIn?.state === "signed-in") ||
      (data ? openSignOut(group, data) !== undefined : false)) &&
    !(data ? signingIn(group, data) : false);
  return (
    <>
      {signedIn && speaksUniversityProtocol(data) ? (
        <MenuItem onClick={() => void signOut(group)}>
          <T>Sign out</T>
        </MenuItem>
      ) : null}
      {group.rows.slice(1).map((row) => (
        <MenuItem key={row.accountId} onClick={() => onEdit(row)}>
          {messages(routeLabel(row))}
        </MenuItem>
      ))}
    </>
  );
}

/** The server skips a university it saw recently; an older server ignores the glance and checks. */
const GLANCE_AGAIN_MS = 2 * 60 * 1000;
/**
 * When this window last asked about each membership, route and profile, so an older server is
 * asked at most as often.
 */
const glancedAt = new Map<string, number>();

/**
 * The university slot beside the Sources title. Connected: the crest, answering whether Scient
 * can get papers through it now, naming the university that waits for a sign-in. Opening it takes
 * a glance, which shows what was last seen until the answer changes. None connected: a quiet
 * Connect your university that opens the picker where it stands.
 */
export function UniversityCrest({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const { data, canWrite } = useAccounts(environmentId);
  const startSignIn = useStableCallback(useSignIn(environmentId));
  const check = useAccountCommand(accountsState.check, environmentId);
  const signOut = useUniversitySignOut(environmentId);
  const navigate = useNavigate();
  const messages = useMessages();
  const [pressed, setPressed] = useState<
    ReadonlyMap<string, { readonly lastEnd: string | undefined }>
  >(new Map());
  const [checking, setChecking] = useState<ReadonlySet<AccountId>>(new Set());
  const [unclear, setUnclear] = useState<ReadonlySet<AccountId>>(new Set());
  const [connecting, setConnecting] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const groups = shownUniversities(data);
  const newServer = speaksUniversityProtocol(data);
  const mark = (set: ReadonlySet<AccountId>, accountId: AccountId, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(accountId);
    else next.delete(accountId);
    return next;
  };
  const askAgain = useStableCallback((open: boolean) => {
    if (!open || !canWrite) return;
    const now = Date.now();
    for (const row of groups
      .filter((group) => !data || !signingIn(group, data))
      .flatMap(({ rows }) => rows)) {
      if (signedOutOnPurpose(row.signIn) || checking.has(row.accountId)) continue;
      const key = JSON.stringify([environmentId, glanceKey(row)]);
      if (now - (glancedAt.get(key) ?? 0) < GLANCE_AGAIN_MS) continue;
      glancedAt.set(key, now);
      // A request that failed, or was turned away by a running check, is asked again next open.
      void check({ accountId: row.accountId, glance: true }, { quiet: true }).then((result) => {
        if (!result.ok || result.value.alreadyRunning) glancedAt.delete(key);
        if (!result.ok || result.value.alreadyRunning || !result.value.checked) return;
        const couldNotTell = result.value.unclear === true;
        setUnclear((current) => mark(current, row.accountId, couldNotTell));
      });
    }
  });
  const verify = async (accountId: AccountId) => {
    setChecking((current) => mark(current, accountId, true));
    const result = await check({ accountId, glance: true, verifyUniversity: true });
    setChecking((current) => mark(current, accountId, false));
    if (result.ok && !result.value.alreadyRunning && result.value.checked)
      setUnclear((current) => mark(current, accountId, result.value.unclear === true));
  };
  const gt = useGT();
  const nowMs = useNowPast(holdEnds(data));
  const statusOf = (group: UniversityGroup) =>
    universityStatus(
      group,
      data ?? {},
      pressed.get(group.key),
      group.rows.some((row) => unclear.has(row.accountId)),
      nowMs,
    );
  const picker = (
    <UniversityPicker
      environmentId={environmentId}
      threadId={threadId}
      autoFocus
      onChosen={() => setConnecting(false)}
    />
  );
  if (!data) return null;
  if (groups.length === 0) {
    if (!canWrite) return null;
    return (
      <Popover open={connecting} onOpenChange={setConnecting}>
        <PopoverTrigger
          render={
            <Button size="xs" variant="ghost-muted" aria-label={gt`Connect your university`} />
          }
        >
          <GraduationCapIcon />
          <span className="@max-[30rem]:hidden">
            <T>Connect your university</T>
          </span>
        </PopoverTrigger>
        <PopoverPopup align="end" width="md">
          {picker}
        </PopoverPopup>
      </Popover>
    );
  }
  const waiting = groups.find((group) => universityWaiting(statusOf(group)));
  const activeRow = (group: UniversityGroup) =>
    group.rows.find((row) => universityHandoff(row.accountId, data));
  const running =
    groups.find(activeRow) ?? groups.find((group) => statusOf(group) === "signing-in");
  const needsInput = running && activeRow(running);
  const progress = needsInput
    ? gt`Continue sign-in`
    : messages(UNIVERSITY_STATUS_LABELS["signing-in"]);
  const shown = running ?? waiting ?? groups[0]!;
  const actionLabel = (row: AccountSummary) =>
    manualUniversityLogin(row) ? gt`Sign in manually` : gt`Sign in`;
  const signIn = (group: UniversityGroup, row = signInRow(group)) => {
    const lastEnd = lastEndOf(group, data);
    setPressed((current) => new Map(current).set(group.key, { lastEnd }));
    void startSignIn(row.accountId, { threadId }).then((started) => {
      // An older server keeps no end, so the press ends when the tab opens.
      if (started && newServer) return;
      setPressed((current) => {
        const next = new Map(current);
        next.delete(group.key);
        return next;
      });
    });
  };
  return (
    <>
      <Menu onOpenChange={askAgain}>
        <MenuTrigger
          ref={anchor}
          render={
            <Button
              size="xs"
              variant="ghost"
              aria-label={
                running
                  ? progress
                  : waiting
                    ? gt`University: ${{ name: waiting.name }}, sign in needed`
                    : gt`University: ${{ name: shown.name }}`
              }
            />
          }
        >
          {running && !needsInput ? (
            <Spinner size="xs" tone="muted" />
          ) : (
            <UniversityIcon site={shown.domain ?? ""} className="size-5" />
          )}
          {running && canWrite ? (
            <span role="status">{progress}</span>
          ) : waiting && canWrite ? (
            <span className="@max-[28rem]:hidden">{actionLabel(signInRow(waiting))}</span>
          ) : null}
          <ChevronDownIcon className="size-3 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup align="end" side="bottom" className="max-w-72 min-w-56">
          {groups.map((group) => {
            const status = statusOf(group);
            const ended = status === "signed-in" ? recentEnd(group, data) : undefined;
            const busy = group.rows.some((row) => checking.has(row.accountId));
            const active = activeRow(group);
            const preferred = active ?? signInRow(group);
            const manual = manualUniversityLogin(preferred);
            return (
              <div key={group.key}>
                <div className="px-2 py-1.5">
                  <div className="truncate text-sm">{group.name}</div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    {status === "sign-out-unfinished" && unclearedHost(openSignOut(group, data))
                      ? gt`Couldn't fully sign out · ${{ host: unclearedHost(openSignOut(group, data))! }}`
                      : messages(UNIVERSITY_STATUS_LABELS[status])}
                    {ended && ended !== "signed-in"
                      ? ` · ${messages(UNIVERSITY_STATUS_LABELS[ended])}`
                      : null}
                    {status === "ready" ? ` · ${messages(readyDetail(group, data))}` : null}
                    {busy ? <Spinner size="xs" tone="muted" /> : null}
                  </div>
                  {manual && status !== "signed-in" ? (
                    <div className="text-xs text-muted-foreground">{gt`Check your username and password on the sign-in page.`}</div>
                  ) : failedSaying(group, data) ? (
                    <div className="line-clamp-3 text-xs text-muted-foreground">
                      {failedSaying(group, data)}
                    </div>
                  ) : null}
                </div>
                {(status === "signed-in" || status === "sign-out-unfinished") && newServer ? (
                  <MenuItem disabled={!canWrite} onClick={() => void signOut(group)}>
                    <T>Sign out</T>
                  </MenuItem>
                ) : null}
                {status === "signing-in" ? (
                  active ? (
                    <MenuItem
                      disabled={!canWrite}
                      onClick={() => void startSignIn(active.accountId, { threadId })}
                    >{gt`Continue sign-in`}</MenuItem>
                  ) : null
                ) : (
                  <>
                    {status === "signed-in" ? null : (
                      <MenuItem disabled={!canWrite} onClick={() => signIn(group, preferred)}>
                        {status === "ready" ? gt`Sign in now` : actionLabel(preferred)}
                      </MenuItem>
                    )}
                    {(status === "unclear" || status === "needs-you") &&
                    newServer &&
                    canWrite &&
                    !manual ? (
                      <MenuItem
                        disabled={busy}
                        closeOnClick={false}
                        onClick={() => void verify(preferred.accountId)}
                      >{gt`Check again`}</MenuItem>
                    ) : null}
                    {manual && canWrite ? (
                      <MenuItem
                        onClick={() =>
                          void navigate({
                            to: "/settings/accounts",
                            search: { machine: environmentId, account: preferred.accountId },
                          })
                        }
                      >{gt`Edit saved login`}</MenuItem>
                    ) : null}
                    {group.rows
                      .filter((row) =>
                        status === "signed-in"
                          ? row.signIn?.state !== "signed-in"
                          : row !== preferred,
                      )
                      .map((row) => (
                        <MenuItem
                          key={row.accountId}
                          disabled={!canWrite}
                          onClick={() => signIn(group, row)}
                        >
                          {messages(signInLabel(row, group))}
                        </MenuItem>
                      ))}
                  </>
                )}
                <MenuSeparator />
              </div>
            );
          })}
          {canWrite ? (
            <MenuItem onClick={() => setConnecting(true)}>
              <T>Add university</T>
            </MenuItem>
          ) : null}
          <MenuItem
            onClick={() =>
              void navigate({ to: "/settings/accounts", search: { machine: environmentId } })
            }
          >
            <T>Accounts & secrets</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      <Popover open={connecting} onOpenChange={setConnecting}>
        <PopoverPopup anchor={anchor} align="end" width="md">
          {picker}
        </PopoverPopup>
      </Popover>
    </>
  );
}
