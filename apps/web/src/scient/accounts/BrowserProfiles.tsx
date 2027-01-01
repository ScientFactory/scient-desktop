import { Switch } from "~/components/ui/switch";
import { getLocale, msg, T, useGT, useMessages, Var, plural, part } from "gt-react";
import { clickableAccountRow } from "./clickableAccountRow";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import * as DateTime from "effect/DateTime";
import { useEffect, useEffectEvent, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  DEFAULT_BROWSER_PROFILE_ID,
  BrowserProfileId,
  isBuiltInBrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import {
  BrowserProfileRecordUpdateInput,
  GOOGLE_SITE,
  verificationCheckboxEnabled,
  type AccountsSnapshot,
  type AccountSummary,
  type BrowserProfileRecord,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BrowserImportSource } from "@t3tools/contracts/browserImport";
import { browserImportFailureMessage } from "@t3tools/client-runtime/contract-labels";
import { sitesNest } from "@t3tools/shared/scientSiteMatch";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { DraftInput } from "~/components/ui/draft-input";
import { ArrowRightIcon, CheckIcon, ChevronRightIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import {
  Menu,
  MenuTrigger,
  MenuPopup,
  MenuItem,
  MenuCheckboxItem,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "~/components/ui/menu";
import { QuitStep } from "~/components/settings/BrowserImportWizard";
import { usePermissionStatus } from "~/components/permissions/usePermissionStatus";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "~/components/ui/collapsible";
import { DiscoveryList, DiscoveryListRow } from "~/components/ui/discovery-list";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogPanel,
  DialogFooter,
} from "~/components/ui/dialog";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import {
  clearBrowserProfileData,
  importBrowserCookiesIntoTarget,
} from "~/components/settings/IntegrationsSettings";
import { previewBridge } from "~/components/preview/previewBridge";
import {
  persistClientSettingsUpdate,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";
import { useForgetBrowserProfile } from "~/scient/browser/useForgetBrowserProfile";
import { useEnvironments } from "~/state/environments";
import { useServerConfigs } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import { randomUUID } from "~/lib/utils";
import { readLocalApi } from "~/localApi";
import { toastManager } from "~/components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { accountsState } from "./accountsState";
import { NewProfileSignIn } from "./SignInLink";
import { addBrowserProfile } from "./addBrowserProfile";
import { forgetGoogleCopy } from "./googleCopyObservation";
import { useSiteSignOut } from "./siteSignOut";
import { useProfileOperations } from "./profileOperations";
import { recordImportedSessions } from "./importedSessions";
import { protectedNotice } from "./importSummary";
import { copySignInIntoMain } from "./mainFill";
import { browserProfileTarget } from "./accountContinuity";
import { GoogleProfileRecovery } from "./GoogleProfileRecovery";
import {
  GoogleCheckFinished,
  checkGoogle,
  googleAddresses,
  missingGoogleAddresses,
} from "./googleRecovery";
import { ChromeProfiles, useCanConnectChrome } from "./ChromeProfiles";
import { useChromeSignIn } from "./ChromeSignIn";
import {
  BrowserConnectStep,
  REMOTE_DEBUGGING_QUESTION,
  REMOTE_DEBUGGING_SETTING,
  isConnectable,
  type ConnectableSource,
} from "./BrowserConnectStep";
import { ProfilePicture } from "./ProfilePicture";
import { useAccountCommand } from "./useAccounts";
import { AccessChip, ControlsMenu, ScopeSubmenu } from "./AccountControls";
import {
  browserName,
  importProfileName,
  mergeProfiles,
  matchExistingProfile,
  mergeSourceProfiles,
  changedSourceProfile,
  foldedNotice,
  loadSourceProfiles,
  cookiesLabel,
  importedLabel,
  renamedSourceLabel,
  isBrowserSignIn,
  unlistedProfiles,
  sitesToKeep,
  activityWithChanges,
  type ActivityItem,
} from "./accountsView";

const RUNNING_BROWSER_COPY = msg("open, quit to import");

/** "Chrome and Edge" in the UI language, for toasts outside React. */
const andList = (items: Iterable<string>) =>
  new Intl.ListFormat(getLocale(), { type: "conjunction" }).format([...items]);

const decodeProfileUpdate = Schema.decodeOption(BrowserProfileRecordUpdateInput);

type SourceMatch = NonNullable<ReturnType<typeof matchExistingProfile>>;

/** Links a Scient profile to the browser profile it came from, with that profile's picture. */
function sourceRecord(
  profileId: string,
  browser: SourceMatch["source"]["id"],
  profile: SourceMatch["profile"],
  importedAt = DateTime.formatIso(DateTime.nowUnsafe()),
) {
  return decodeProfileUpdate({
    profileId,
    ...(profile.picture ? { picture: profile.picture } : {}),
    ...(profile.color ? { color: profile.color } : {}),
    source: {
      browser,
      profileName: profile.name,
      directory: profile.directory,
      ...(profile.email ? { email: profile.email } : {}),
      importedAt,
    },
  });
}

/** One browser import at a time, even after its dialog closed and was opened again. */
let importRunning = false;

/** Whether a browser import is still adding saved passwords, for the Accounts page to say so. */
let importingPasswords = false;
const importingPasswordsListeners = new Set<() => void>();
function setImportingPasswords(value: boolean) {
  importingPasswords = value;
  for (const listener of importingPasswordsListeners) listener();
}
export function useImportingPasswords() {
  return useSyncExternalStore(
    (listener) => {
      importingPasswordsListeners.add(listener);
      return () => importingPasswordsListeners.delete(listener);
    },
    () => importingPasswords,
  );
}

function profileError(messages: MessageResolver) {
  toastManager.add({ type: "error", title: messages(msg("Browser profile action failed")) });
}

type RenderSignIn = (account: AccountSummary, menu: ReactNode) => ReactNode;

/** A profile's browser sign-ins: the rows naming it, Main's also those naming no profile. */
const signInsOf = (accounts: ReadonlyArray<AccountSummary>, profileId: string) =>
  accounts.filter(
    (account) =>
      isBrowserSignIn(account) &&
      account.details.kind === "website" &&
      (account.details.profileId ?? DEFAULT_BROWSER_PROFILE_ID) === profileId,
  );

const rowSites = (row: AccountSummary) => ("sites" in row.details ? row.details.sites : []);

/** The sites a profile's jar holds cookies for that none of its sign-in rows names. */
const unlistedSites = (
  rows: ReadonlyArray<AccountSummary>,
  sites: ReadonlyArray<{ domain: string }>,
) => sites.filter((site) => !rows.some((row) => sitesNest([site.domain], rowSites(row))));

/** How many sites a profile's list shows: its sign-ins' sites, then its other cookie sites. */
const siteCount = (rows: ReadonlyArray<AccountSummary>, sites: ReadonlyArray<{ domain: string }>) =>
  new Set(rows.map((row) => rowSites(row)[0] ?? row.accountId)).size +
  unlistedSites(rows, sites).length;

/** A profile's cookie sites, read from the computer that holds them, again on each sign-in change. */
function useProfileSites(profileId: string, environmentId: EnvironmentId) {
  const [sites, setSites] = useState<ReadonlyArray<{ domain: string }> | null>(null);
  // Another computer's sign-ins live in its own browser, not in this desktop's partitions.
  const remote = environmentId !== usePrimaryEnvironmentId();
  const listRemote = useAccountCommand(accountsState.sessionsList, environmentId);
  const load = useEffectEvent(() =>
    (remote
      ? listRemote({ profileId: BrowserProfileId.make(profileId) }).then((listed) =>
          listed.ok ? listed.value.sites.map(({ site }) => ({ domain: site })) : [],
        )
      : window.desktopBridge?.accounts?.signedInSites(profileId, environmentId)
    )
      ?.then(setSites)
      .catch(() => setSites([])),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read this profile's signed-in sites from the computer that holds them, and again when a sign-in changes.
  useEffect(() => {
    void load();
    const reload = () => void load();
    window.addEventListener("scient-accounts-session-changed", reload);
    return () => window.removeEventListener("scient-accounts-session-changed", reload);
  }, []);
  return { sites, remote, reload: () => load() };
}

/** What a profile row says it holds: the same sites its list shows. */
function SitesCount({
  profileId,
  environmentId,
  rows,
}: {
  profileId: string;
  environmentId: EnvironmentId;
  rows: ReadonlyArray<AccountSummary>;
}) {
  const { sites } = useProfileSites(profileId, environmentId);
  const gt = useGT();
  const count = siteCount(rows, sites ?? []);
  if (count === 0) return null;
  return (
    <span className="text-xs text-muted-foreground">
      {gt`${plural({ count }, { one: part`${{ count }} site`, other: part`${{ count }} sites` })}`}{" "}
      ›
    </span>
  );
}

/**
 * A profile's sites: its sign-ins as rows, each with its access and status, then the other sites
 * its jar holds cookies for. Either can be signed out of here.
 */
function SignedInSitesDialog({
  profile,
  environmentId,
  canWrite,
  rows,
  renderSignIn,
  onClose,
}: {
  profile: { id: string; name: string; record: BrowserProfileRecord };
  environmentId: EnvironmentId;
  canWrite: boolean;
  rows: ReadonlyArray<AccountSummary>;
  renderSignIn: RenderSignIn;
  onClose: () => void;
}) {
  const { sites, remote, reload } = useProfileSites(profile.id, environmentId);
  const messages = useMessages();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const gt = useGT();
  const remoteLabel = useEnvironment(environmentId)?.label ?? gt`this computer`;
  const sender = profile.record.received?.[0]?.label;
  const siteSignOut = useSiteSignOut(environmentId);
  const signOut = async (site: string) => {
    setBusy(site);
    const done = await siteSignOut.signOut(profile.id, site, false, profile.name);
    if (!done) profileError(messages);
    // Every count and list of this profile reads again, this one too.
    else window.dispatchEvent(new Event("scient-accounts-session-changed"));
    if (!done) await reload();
    setBusy(null);
  };
  const canSignOut = siteSignOut.available;
  const find = query.trim().toLowerCase();
  const cookieSiteOf = (row: AccountSummary) =>
    sites?.find((site) => sitesNest([site.domain], rowSites(row)))?.domain;
  const shownRows = rows.filter(
    (row) =>
      row.name.toLowerCase().includes(find) ||
      rowSites(row).some((site) => site.toLowerCase().includes(find)),
  );
  const others = unlistedSites(rows, sites ?? []);
  const shown = others.filter((site) => site.domain.includes(find));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup data-accounts-dialog>
        <DialogHeader>
          <div className="flex items-center gap-3">
            <ProfilePicture
              name={profile.name}
              picture={profile.record.picture}
              color={profile.record.color}
              id={profile.id}
              browser={profile.record.source?.browser}
            />
            <div className="grid">
              <DialogTitle>{profile.name}</DialogTitle>
              {profile.record.source?.email ? (
                <span className="text-sm text-muted-foreground">{profile.record.source.email}</span>
              ) : null}
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-3">
            <Input
              type="search"
              aria-label={gt`Find a site`}
              placeholder={
                sites
                  ? gt`${plural({ count: siteCount(rows, sites) }, { one: part`${{ count: siteCount(rows, sites) }} signed-in site`, other: part`${{ count: siteCount(rows, sites) }} signed-in sites` })}`
                  : gt`Signed-in sites`
              }
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="max-h-96 overflow-y-auto rounded-lg border">
              {shownRows.map((row) => {
                const cookieSite = cookieSiteOf(row);
                return renderSignIn(
                  row,
                  canSignOut && cookieSite ? (
                    <MenuItem
                      disabled={!canWrite || busy !== null}
                      onClick={() => void signOut(cookieSite)}
                    >
                      <T>
                        Sign out of <Var>{cookieSite}</Var>
                      </T>
                    </MenuItem>
                  ) : null,
                );
              })}
              {shown.map((site) => (
                <div
                  key={site.domain}
                  className="group flex items-center justify-between gap-3 border-b px-3 py-1.5 text-sm last:border-b-0"
                >
                  <span className="truncate">{site.domain}</span>
                  {canSignOut ? (
                    <span className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={!canWrite || busy !== null}
                        onClick={() => void signOut(site.domain)}
                      >
                        <T>Sign out</T>
                      </Button>
                    </span>
                  ) : null}
                </div>
              ))}
              {sites && shown.length === 0 && shownRows.length === 0 ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  <T>No sign-ins</T>
                </div>
              ) : null}
            </div>
            {remote && sender ? (
              <p className="text-sm text-muted-foreground">
                <T>
                  Signs out on <Var>{remoteLabel}</Var>. <Var>{sender}</Var>'s next sign-in to this
                  site copies it again.
                </T>
              </p>
            ) : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BrowserImportDialog({
  environmentId,
  canWrite,
  snapshot,
  onClose,
}: {
  environmentId: EnvironmentId;
  canWrite: boolean;
  snapshot: AccountsSnapshot;
  onClose: () => void;
}) {
  const messages = useMessages();
  const [sources, setSources] = useState<ReturnType<typeof mergeSourceProfiles>>([]);
  const [passwords, setPasswords] = useState(true);
  // Only the local desktop can read another browser's saved passwords.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const readPasswords =
    environmentId === primaryEnvironmentId
      ? window.desktopBridge?.accounts?.importBrowserPasswords
      : undefined;
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Closing never stops an import: it finishes in the background and reports in a toast.
  const close = () => {
    if (busy)
      toastManager.add({
        type: "info",
        title: messages(msg("The import continues in the background")),
      });
    onClose();
  };
  const updateRecord = useAccountCommand(accountsState.updateProfile, environmentId);
  const [quitting, setQuitting] = useState<ReturnType<typeof mergeSourceProfiles>[number] | null>(
    null,
  );
  // A browser that hands its sign-ins over itself: the step before its import, then which one
  // is asking the person to allow the connection.
  const [connecting, setConnecting] = useState<ConnectableSource<
    ReturnType<typeof mergeSourceProfiles>[number]
  > | null>(null);
  const [connectReady, setConnectReady] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<string | null>(null);
  // What each profile imported here brought, by its key.
  const [brought, setBrought] = useState<ReadonlyMap<string, string>>(new Map());
  const passwordsImporting = useImportingPasswords();
  const chromeSignIn = useChromeSignIn(environmentId);
  const gt = useGT();
  // The browser a sign-in window would open in, by its own name; null when there is none.
  const [windowBrowser, setWindowBrowser] = useState<string | null>(null);
  const windowAction =
    windowBrowser && chromeSignIn.available
      ? /^[aeiou]/i.test(windowBrowser)
        ? gt`Sign in in an ${{ browser: windowBrowser }} window`
        : gt`Sign in in a ${{ browser: windowBrowser }} window`
      : undefined;
  // Windows keeps these browsers' sign-ins from other apps; an older desktop calls Chrome and
  // Edge unsupported there instead.
  const isProtected = (source: BrowserImportSource) =>
    !(isConnectable(source) && source.profiles.length > 0) &&
    (source.unavailable === "appBoundEncryption" ||
      ((source.id === "chrome" || source.id === "edge") &&
        source.unavailable === "unsupportedPlatform"));
  /** Whether a selected profile of `source` can be imported now, or how it can be. */
  const importable = (source: BrowserImportSource) => !source.unavailable || isConnectable(source);
  const linkedProfile = (
    source: ReturnType<typeof mergeSourceProfiles>[number],
    profile: (typeof source.profiles)[number],
  ) =>
    snapshot.profiles.find(
      (item) =>
        item.source?.browser === source.id &&
        (item.source.directory
          ? item.source.directory === profile.directory
          : item.source.profileName === profile.name && item.source.email === profile.email),
    )?.profileId;
  const isImported = (
    source: ReturnType<typeof mergeSourceProfiles>[number],
    profile: (typeof source.profiles)[number],
  ) =>
    brought.has(JSON.stringify([source.id, profile.directory])) ||
    linkedProfile(source, profile) !== undefined;
  const load = async () => {
    const [sources, details] = await Promise.all([
      previewBridge?.listBrowserImportSources() ?? [],
      window.desktopBridge?.accounts?.sourceProfiles().catch(() => []) ?? [],
    ]);
    return mergeSourceProfiles(sources, details);
  };
  const permission = usePermissionStatus(
    async () => {
      const [loaded, browser] = await Promise.all([
        load(),
        window.desktopBridge?.accounts?.chromeSignInBrowser?.().catch(() => null),
      ]);
      setSources(loaded);
      setWindowBrowser(browser?.name ?? null);
      setLoaded(true);
      return {
        fullDiskAccess: !loaded.some((source) => source.unavailable === "needsFullDiskAccess"),
      };
    },
    { fullDiskAccess: false },
    !busy && (!loaded || sources.some((source) => source.unavailable === "needsFullDiskAccess")),
  );
  const selectedProfiles = sources.flatMap((source) =>
    source.profiles.filter((profile) =>
      selected.has(JSON.stringify([source.id, profile.directory])),
    ),
  );
  // Chromium profiles carry a count; other browsers' passwords come from their CSV exports.
  const withPasswords = selectedProfiles.filter((profile) => profile.passwordCount !== undefined);
  const selectedPasswordCount = withPasswords.length
    ? withPasswords.reduce((sum, profile) => sum + (profile.passwordCount ?? 0), 0)
    : undefined;
  const runImport = async (loaded = sources, ready = connectReady) => {
    if (!canWrite || !previewBridge) return;
    if (importRunning) {
      toastManager.add({
        type: "info",
        title: messages(msg("A browser import is already running")),
      });
      return;
    }
    const running = loaded.find(
      (source) =>
        source.unavailable === "browserRunning" &&
        source.profiles.some((profile) =>
          selected.has(JSON.stringify([source.id, profile.directory])),
        ),
    );
    if (running) {
      setQuitting(running);
      return;
    }
    setQuitting(null);
    // The step comes once per browser and dialog; after it the browser asks for each connection.
    const toConnect = loaded.find(
      (source): source is ConnectableSource<(typeof loaded)[number]> =>
        isConnectable(source) &&
        !ready.has(source.id) &&
        source.profiles.some(
          (profile) =>
            selected.has(JSON.stringify([source.id, profile.directory])) &&
            !isImported(source, profile),
        ),
    );
    if (toConnect) {
      setConnecting(toConnect);
      return;
    }
    setConnecting(null);
    importRunning = true;
    setBusy(true);
    const done = new Set<string>();
    const passwordSources: Array<{
      sourceId: (typeof loaded)[number]["id"];
      directory: string;
      profileId: string | undefined;
    }> = [];
    const passwordTotals = { imported: 0, skipped: 0, failed: false };
    const sessionsFrom: Array<{ profileId: string; from: string; filled: boolean }> = [];
    /** Browsers this import connected to, which keep remote debugging on until turned off. */
    const connected = new Map<string, ConnectableSource>();
    /** Browsers that didn't connect: their other profiles aren't asked about again. */
    const refused = new Set<string>();
    try {
      for (const source of loaded)
        for (const profile of source.profiles) {
          const key = JSON.stringify([source.id, profile.directory]);
          if (!selected.has(key) || !importable(source) || refused.has(source.id)) continue;
          let profileId: string | undefined = linkedProfile(source, profile);
          // A profile imported before keeps its sign-ins; only its passwords can still come in.
          if (!isImported(source, profile)) {
            profileId = `profile-${randomUUID()}`;
            // Its first profile opens the connection, which the browser asks about.
            if (isConnectable(source) && !connected.has(source.id)) setAsking(source.name);
            const outcome = await importBrowserCookiesIntoTarget(
              previewBridge,
              source,
              environmentId,
              {
                sourceProfileDirectory: profile.directory,
                target: { kind: "new", profileId },
                profileName: profile.name,
                fillMain: false,
              },
            );
            setAsking(null);
            if (outcome.kind === "blocked") {
              toastManager.add({
                type: "error",
                title: browserImportFailureMessage(outcome.reason, messages),
              });
              if (isConnectable(source) && outcome.reason.startsWith("connection"))
                refused.add(source.id);
              // Turned off since the step: the step shows again next time.
              if (outcome.reason === "connectionOff")
                setConnectReady(
                  (current) => new Set([...current].filter((id) => id !== source.id)),
                );
              continue;
            }
            if (isConnectable(source)) connected.set(source.id, source);
            // Before the passwords: an interrupted import still leaves a complete profile.
            const record = sourceRecord(profileId, source.id, profile);
            if (Option.isSome(record)) await updateRecord(record.value);
            else profileError(messages);
            const label = importedLabel(outcome.imported, outcome.importedSites, messages);
            setBrought((current) => new Map(current).set(key, label));
            const notice = protectedNotice(outcome.protectedSkipped, messages);
            if (notice)
              toastManager.add({
                type: "info",
                title: `${profile.name}: ${label}`,
                description: notice,
              });
          }
          done.add(key);
          if (profileId !== undefined)
            sessionsFrom.push({
              profileId,
              from: `${source.name} · ${profile.name}`,
              filled: !isImported(source, profile),
            });
          if (passwords && readPasswords && profile.passwordCount !== undefined)
            passwordSources.push({ sourceId: source.id, directory: profile.directory, profileId });
        }
      if (passwordSources.length) setImportingPasswords(true);
      for (const { profileId, ...input } of passwordSources) {
        // The desktop reads them and hands them to this computer's Accounts itself (round 6f).
        const saved =
          (await readPasswords?.({
            ...input,
            ...(profileId === undefined ? {} : { profileId }),
          }).catch(() => null)) ?? null;
        if (saved?.result) {
          passwordTotals.imported += saved.result.created + saved.result.updated;
          passwordTotals.skipped += saved.skipped + saved.result.skipped;
        } else passwordTotals.failed = true;
      }
      // After the passwords: a site with a saved password is one whose session gets a row.
      for (const { profileId, from, filled } of sessionsFrom)
        await recordImportedSessions(environmentId, profileId, from, { fillMain: filled });
      if (passwordTotals.failed)
        toastManager.add({
          type: "error",
          title: messages(msg("Could not import saved passwords")),
        });
      else if (passwordTotals.imported || passwordTotals.skipped)
        toastManager.add({
          type: "success",
          title: passwordTotals.skipped
            ? messages(
                msg`Imported ${{ imported: passwordTotals.imported }} passwords, ${{ skipped: passwordTotals.skipped }} skipped`,
              )
            : messages(msg`Imported ${{ imported: passwordTotals.imported }} passwords`),
        });
      for (const source of connected.values())
        toastManager.add({
          type: "info",
          title: messages(msg`Remote debugging is still on in ${{ browser: source.name }}`),
          description: messages(
            msg`To turn it off, open ${{ url: source.connection.settingsUrl }} in ${{ browser: source.name }}.`,
          ),
          actionProps: {
            children: messages(msg("Copy address")),
            onClick: () => void writeTextToClipboard(source.connection.settingsUrl),
          },
        });
      setSelected((current) => new Set([...current].filter((key) => !done.has(key))));
    } catch {
      profileError(messages);
    }
    setAsking(null);
    setImportingPasswords(false);
    importRunning = false;
    setBusy(false);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup data-accounts-dialog>
        {connecting ? (
          <BrowserConnectStep
            source={connecting}
            onCancel={() => setConnecting(null)}
            {...(windowAction
              ? {
                  alternative: {
                    label: gt`${{ action: windowAction }} instead`,
                    onSelect: () => {
                      setConnecting(null);
                      chromeSignIn.start({ id: DEFAULT_BROWSER_PROFILE_ID, name: "Main" });
                    },
                  },
                }
              : {})}
            onContinue={() => {
              const ready = new Set([...connectReady, connecting.id]);
              setConnectReady(ready);
              setConnecting(null);
              void runImport(sources, ready);
            }}
          />
        ) : quitting ? (
          <QuitStep
            source={quitting}
            onCancel={() => setQuitting(null)}
            onRechecked={() => {
              void load()
                .then((loaded) => {
                  setSources(loaded);
                  void runImport(loaded);
                })
                .catch(profileError);
            }}
          />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>Import from a browser</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel scrollAreaClassName="min-h-0 flex-1">
              <DiscoveryList>
                {sources
                  .filter((source) => source.unavailable !== "notInstalled")
                  .flatMap((source) =>
                    isProtected(source)
                      ? [
                          <div
                            key={source.id}
                            className="flex min-h-15 items-center gap-3 px-3 py-2"
                          >
                            <ProfilePicture name={source.name} browser={source.id} />
                            <span className="grid min-w-0 flex-1 text-sm">
                              <span>{source.name}</span>
                              <span className="text-xs text-muted-foreground">
                                {browserImportFailureMessage("appBoundEncryption", messages)}
                              </span>
                            </span>
                            {windowAction ? (
                              <div className="shrink-0">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={busy || !canWrite}
                                  onClick={() =>
                                    chromeSignIn.start({
                                      id: DEFAULT_BROWSER_PROFILE_ID,
                                      name: "Main",
                                    })
                                  }
                                >
                                  {windowAction}
                                </Button>
                              </div>
                            ) : null}
                          </div>,
                        ]
                      : source.unavailable === "needsFullDiskAccess"
                        ? [
                            <div
                              key={source.id}
                              className="flex min-h-15 items-center gap-3 px-3 py-2"
                            >
                              <ProfilePicture name={source.name} browser={source.id} />
                              <span className="grid min-w-0 flex-1 text-sm">
                                <span>{source.name}</span>
                                <span className="text-xs text-muted-foreground">
                                  <T>Needs Full Disk Access to see what it holds</T>
                                </span>
                              </span>
                              <div className="shrink-0">
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() =>
                                    void readLocalApi()
                                      ?.shell.openSystemSettings("full-disk-access")
                                      .catch(profileError)
                                  }
                                >
                                  <T>Open Settings</T> <ArrowRightIcon />
                                </Button>
                              </div>
                            </div>,
                          ]
                        : source.profiles.map((profile) => {
                            const key = JSON.stringify([source.id, profile.directory]);
                            const alreadyImported = isImported(source, profile);
                            const passwordsOnly =
                              alreadyImported &&
                              !!readPasswords &&
                              profile.passwordCount !== undefined;
                            const checked = selected.has(key);
                            return (
                              <DiscoveryListRow
                                key={key}
                                role="checkbox"
                                aria-checked={checked}
                                aria-label={`${profile.name} · ${source.name}`}
                                disabled={
                                  busy ||
                                  !canWrite ||
                                  (alreadyImported && !passwordsOnly) ||
                                  (!importable(source) && source.unavailable !== "browserRunning")
                                }
                                icon={
                                  <ProfilePicture
                                    name={profile.name}
                                    picture={profile.picture}
                                    color={profile.color}
                                    browser={source.id}
                                  />
                                }
                                title={profile.name}
                                description={
                                  alreadyImported
                                    ? [
                                        source.name,
                                        profile.email,
                                        brought.get(key) ?? (passwordsOnly && gt`Imported`),
                                      ]
                                        .filter(Boolean)
                                        .join(" · ")
                                    : source.unavailable === "browserRunning"
                                      ? `${source.name} · ${messages(RUNNING_BROWSER_COPY)}`
                                      : source.unavailable && !isConnectable(source)
                                        ? browserImportFailureMessage(source.unavailable, messages)
                                        : [
                                            source.name,
                                            profile.email,
                                            cookiesLabel(profile.cookieCount, messages),
                                          ]
                                            .filter(Boolean)
                                            .join(" · ")
                                }
                                action={
                                  alreadyImported && !passwordsOnly ? (
                                    <span className="text-xs text-muted-foreground">
                                      <T>Imported</T>
                                    </span>
                                  ) : (
                                    <span
                                      aria-hidden
                                      className={`flex size-4 shrink-0 items-center justify-center rounded border ${checked ? "border-primary bg-primary text-primary-foreground" : "border-input"}`}
                                    >
                                      {checked ? <CheckIcon className="size-3" /> : null}
                                    </span>
                                  )
                                }
                                onClick={() =>
                                  setSelected((current) => {
                                    const next = new Set(current);
                                    if (next.has(key)) next.delete(key);
                                    else next.add(key);
                                    return next;
                                  })
                                }
                              />
                            );
                          }),
                  )}
                {loaded &&
                sources.every(
                  (source) =>
                    source.unavailable === "notInstalled" ||
                    (source.profiles.length === 0 &&
                      source.unavailable !== "needsFullDiskAccess" &&
                      !isProtected(source)),
                ) ? (
                  <div className="px-3 py-3 text-sm text-muted-foreground">
                    <T>No browsers found</T>
                  </div>
                ) : null}
                {sources.some((source) => source.unavailable === "notInstalled") ? (
                  <Collapsible>
                    <CollapsibleTrigger
                      render={
                        <DiscoveryListRow
                          icon={null}
                          title={
                            <span className="text-muted-foreground">
                              <T>More browsers</T>
                            </span>
                          }
                          description={null}
                          action={
                            <ChevronRightIcon className="size-4 text-muted-foreground in-data-panel-open:rotate-90 rtl:-scale-x-100 rtl:in-data-panel-open:scale-x-100" />
                          }
                        />
                      }
                    />
                    <CollapsiblePanel animate={false}>
                      {sources
                        .filter((source) => source.unavailable === "notInstalled")
                        .map((source) => (
                          <div
                            key={source.id}
                            className="flex items-center gap-3 border-t border-border/60 px-3 py-3"
                          >
                            <ProfilePicture name={source.name} browser={source.id} />
                            <div className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-sm font-medium">{source.name}</span>
                              <span className="text-xs text-muted-foreground">
                                <T>Not installed</T>
                              </span>
                            </div>
                          </div>
                        ))}
                    </CollapsiblePanel>
                  </Collapsible>
                ) : null}
              </DiscoveryList>
              {asking ? (
                <p role="status" className="py-3 text-sm text-muted-foreground">
                  {gt`${{ browser: asking }} asks “${{ question: messages(REMOTE_DEBUGGING_QUESTION) }}”: click Allow in ${{ browser: asking }}.`}
                </p>
              ) : passwordsImporting ? (
                <p role="status" className="py-3 text-sm text-muted-foreground">
                  <T>Importing saved passwords…</T>
                </p>
              ) : readPasswords && selectedPasswordCount !== undefined ? (
                <label className="flex items-center gap-2 py-3 text-sm">
                  <Checkbox
                    checked={passwords}
                    onCheckedChange={setPasswords}
                    disabled={busy || !canWrite}
                  />
                  <T>
                    Also import saved passwords (<Var>{selectedPasswordCount}</Var>)
                  </T>
                </label>
              ) : null}
              {permission.error ? (
                <p role="status" className="mt-2 text-xs text-muted-foreground">
                  {permission.error}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={close}>
                {busy || brought.size ? gt`Close` : gt`Cancel`}
              </Button>
              <Button
                disabled={busy || !canWrite || selected.size === 0}
                onClick={() => void runImport()}
              >
                <T>
                  Import (<Var>{selected.size}</Var>)
                </T>
              </Button>
            </DialogFooter>
          </>
        )}
        {chromeSignIn.dialog}
      </DialogPopup>
    </Dialog>
  );
}

/** After a renamed imported profile's name: where it came from, "· Chrome · Yaacov". */
function RenamedSource({ name, source }: { name: string; source: BrowserProfileRecord["source"] }) {
  const label = renamedSourceLabel(name, source);
  return label ? (
    <span className="min-w-0 truncate text-xs text-muted-foreground">· {label}</span>
  ) : null;
}

/** Google signed this profile out; Google refuses signing in from Scient's browser, so the way back is a browser's sign-in. */
export const GOOGLE_SIGNED_OUT = msg("Signed out of Google.");

export function BrowserProfiles({
  environmentId,
  snapshot,
  canWrite,
  onImport,
  onActivity,
  onChromeWindow,
  renderSignIn,
}: {
  environmentId: EnvironmentId;
  snapshot: AccountsSnapshot;
  canWrite: boolean;
  /** A profile's Activity: its uses and what agents changed on it. */
  onActivity?: ((entries: ReadonlyArray<ActivityItem>) => void) | undefined;
  /** A sign-in's row in its profile's sites, with `menu` added to the row's own. */
  renderSignIn: RenderSignIn;
  onImport: () => void;
  /** Signs the profile in to Google in a Chrome window; absent where the desktop can't. */
  onChromeWindow?:
    | ((profile: {
        readonly id: string;
        readonly name: string;
        readonly expectedGoogle?: readonly string[];
      }) => void)
    | undefined;
}) {
  const settings = useClientSettings();
  const hydrated = useClientSettingsHydrated();
  const { environments, isReady } = useEnvironments();
  const configs = useServerConfigs();
  const runClear = useAtomCommand(previewEnvironment.clearProfile, {
    reportFailure: false,
    reportDefect: false,
  });
  const setControls = useAccountCommand(accountsState.setControls, environmentId);
  const activity = useAccountCommand(accountsState.activity, environmentId);
  const operations = useProfileOperations(environmentId);
  const updateRecord = useAccountCommand(accountsState.updateProfile, environmentId);
  const retireRecord = useAccountCommand(accountsState.retireProfile, environmentId);
  const removeRecord = useAccountCommand(accountsState.removeProfile, environmentId);
  const forgetBrowsing = useForgetBrowserProfile();
  // Only the local desktop can read another browser's saved passwords.
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const readPasswords =
    environmentId === primaryEnvironmentId
      ? window.desktopBridge?.accounts?.importBrowserPasswords
      : undefined;
  const [inviting, setInviting] = useState<EnvironmentId | null>(null);
  const importPreference = "scient.browser-refresh-passwords." + environmentId;
  const [includePasswords, setIncludePasswords] = useState(
    () => window.localStorage.getItem(importPreference) !== "off",
  );
  const [renaming, setRenaming] = useState<string | null>(null);
  const [viewingSites, setViewingSites] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const gt = useGT();
  const messages = useMessages();
  const seen = useAccountCommand(accountsState.googleSessionsSeen, environmentId);
  const setup = useState(false);
  const canConnect = useCanConnectChrome(environmentId);
  const listed = mergeProfiles(settings.browserProfiles, snapshot.profiles);
  const unlisted = unlistedProfiles(snapshot, listed);
  const isUnlisted = (profileId: string) => unlisted.some((profile) => profile.id === profileId);
  const profiles = [...listed, ...unlisted];
  const disabled = !canWrite || !hydrated || busy;
  const linkedProfiles = listed.filter((profile) => profile.record.source);
  const folded = foldedNotice(snapshot, DateTime.nowUnsafe().epochMilliseconds, messages);
  /** Each profile back in use; it was never off this client's list. Stops at the first failure. */
  const undoFold = async (merged: ReadonlyArray<{ profileId: string }>) => {
    for (const { profileId } of merged)
      if (!(await retireRecord({ profileId: BrowserProfileId.make(profileId), undo: true })).ok)
        return;
  };
  const changeSettings = async (update: Parameters<typeof persistClientSettingsUpdate>[0]) => {
    try {
      await persistClientSettingsUpdate(update);
    } catch {
      profileError(messages);
    }
  };
  const clear = async (profileId: string) => {
    if (!isReady || environments.length === 0) throw new Error("Browser data unavailable");
    await clearBrowserProfileData(
      previewBridge,
      environments.map((env) => env.environmentId),
      profileId,
      {
        environmentIds: environments
          .filter((env) => configs.get(env.environmentId)?.environment.capabilities.serverBrowser)
          .map((env) => env.environmentId),
        clear: async (environmentId, profileId) => {
          const result = await runClear({ environmentId, input: { profileId } });
          if (result._tag !== "Success") throw new Error("Browser data unavailable");
        },
      },
    );
    for (const env of environments) forgetGoogleCopy(env.environmentId, profileId);
  };
  /** Offer a source for Main only if it reports the same Google address. */
  const googleToCopy = (profileId: string, missing: readonly string[]) => {
    if (profileId !== DEFAULT_BROWSER_PROFILE_ID || !missing.length) return undefined;
    const candidates = snapshot.accounts.filter(
      ({ details, signIn, secrets }) =>
        details.kind === "website" &&
        !secrets.password &&
        details.profileId !== undefined &&
        details.profileId !== DEFAULT_BROWSER_PROFILE_ID &&
        details.sites.length === 1 &&
        details.sites[0] === GOOGLE_SITE &&
        missing.some((email) => email.toLowerCase() === details.username?.toLowerCase()) &&
        signIn?.state === "signed-in",
    );
    // Don't choose among source profiles on the user's behalf.
    const [row] = candidates;
    if (candidates.length !== 1 || row?.details.kind !== "website") return undefined;
    const { username, profileId: sourceId } = row.details;
    const from = listed.find((profile) => profile.id === sourceId);
    if (!username || !from) return undefined;
    return {
      label: gt`Copy from ${{ name: from.name }}`,
      run: () =>
        void act(async () => {
          const source = await checkGoogle(from.id, environmentId);
          const absent = missingGoogleAddresses([username], source);
          const target = await checkGoogle(profileId, environmentId);
          if (!absent || absent.length > 0 || !target || target.some((session) => session.valid)) {
            window.dispatchEvent(new Event("scient-accounts-session-changed"));
            toastManager.add({
              type: "info",
              title: gt`Google sign-ins changed or couldn’t be checked. Nothing was copied.`,
            });
            return;
          }
          const outcome = await copySignInIntoMain(environmentId, row);
          if (outcome === "copied" || outcome === "same") {
            const remaining = missingGoogleAddresses(
              missing,
              await checkGoogle(profileId, environmentId),
            );
            if (!remaining || remaining.length)
              toastManager.add({
                type: "info",
                title: gt`Couldn’t confirm all Google sign-ins`,
                description: (remaining ?? missing).join(", "),
              });
            else
              toastManager.add({
                type: "success",
                title: messages(msg`Copied ${{ from: from.name }}'s Google sign-in into Main`),
              });
            window.dispatchEvent(new Event("scient-accounts-session-changed"));
          } else profileError(messages);
        }),
    };
  };
  const act = async (operation: () => Promise<void>) => {
    if (disabled) return;
    setBusy(true);
    try {
      await operation();
    } catch {
      profileError(messages);
    }
    setBusy(false);
  };
  // A profile still named after its source follows a rename there; a name chosen in Scient stays.
  const followSourceNames = (renames: ReadonlyArray<{ id: string; from: string; to: string }>) =>
    renames.length
      ? changeSettings((current) => ({
          ...current,
          browserProfiles: current.browserProfiles.map((profile) => {
            const rename = renames.find(
              (rename) => rename.id === profile.id && rename.from === profile.name,
            );
            return rename
              ? {
                  ...profile,
                  name: importProfileName(
                    rename.to,
                    current.browserProfiles
                      .filter((other) => other.id !== profile.id)
                      .map((other) => other.name),
                  ),
                }
              : profile;
          }),
        }))
      : Promise.resolve();
  /** Everything the source browser has for these profiles: sign-ins, saved passwords and details. */
  const refresh = async (
    targets: ReadonlyArray<{ id: string; record: BrowserProfileRecord }>,
    recovery = false,
  ) => {
    if (!previewBridge) return;
    if (importRunning) {
      toastManager.add({
        type: "info",
        title: messages(msg("A browser import is already running")),
      });
      return;
    }
    const sources = await loadSourceProfiles();
    const running = new Set<string>();
    const unconfirmed = new Set<string>();
    const renames: Array<{ id: string; from: string; to: string }> = [];
    let failed = false;
    let protectedSkipped = 0;
    /** Browsers whose every readable sign-in Windows keeps from other apps. */
    const protectedOnly = new Set<string>();
    /** Browsers that hand sign-ins over themselves but didn't this time, with why. */
    const notConnected = new Map<string, { source: ConnectableSource; reason: string }>();
    const told = new Set<string>();
    const turnOnToRefresh = (source: ConnectableSource) =>
      messages(
        msg`Turn on “${{ setting: messages(REMOTE_DEBUGGING_SETTING) }}” at ${{ url: source.connection.settingsUrl }}, then Refresh.`,
      );
    for (const { id, record } of targets) {
      let refreshed = false;
      const linked = record.source;
      const source = sources.find((source) => source.id === linked?.browser);
      const profile = source?.profiles.find((profile) =>
        linked?.directory
          ? profile.directory === linked.directory
          : profile.name === linked?.profileName,
      );
      if (!linked || !source || !profile) {
        failed = true;
        continue;
      }
      // Sign-ins can only be read once the browser is closed; passwords and details can now.
      if (source.unavailable === "browserRunning") running.add(source.name);
      else if (source.unavailable && !isConnectable(source)) failed = true;
      // Off, or it didn't connect for an earlier profile: its profiles keep their sign-ins, and
      // their pictures, names and passwords still refresh below.
      else if (
        isConnectable(source) &&
        (notConnected.has(source.id) ||
          !(await window.desktopBridge?.accounts?.browserConnection?.(source.id).catch(() => null))
            ?.on)
      ) {
        if (!notConnected.has(source.id))
          notConnected.set(source.id, {
            source,
            reason: turnOnToRefresh(source),
          });
      } else {
        // Once per browser: its one connection serves every profile of the refresh.
        if (isConnectable(source) && !told.has(source.id)) {
          told.add(source.id);
          toastManager.add({
            type: "info",
            title: messages(
              msg`${{ browser: source.name }} asks “${{ question: messages(REMOTE_DEBUGGING_QUESTION) }}”: click Allow in ${{ browser: source.name }}`,
            ),
          });
        }
        // Asked now: Accounts may not have seen yet that Google signed this profile out.
        const google = await checkGoogle(id, environmentId);
        const expected = googleAddresses(snapshot.accounts, id).map((row) => row.email);
        // Google cookies cover all addresses together. Never overwrite a working
        // session, including a new one that hasn't made it to Accounts yet.
        const preserve = google === null || google.some((session) => session.valid);
        if (recovery && preserve) {
          window.dispatchEvent(new Event("scient-accounts-session-changed"));
          toastManager.add({
            type: "info",
            title: gt`Google sign-ins changed or couldn’t be checked. Nothing was copied.`,
          });
          return;
        }
        const keepSites = sitesToKeep(snapshot.accounts, id, preserve);
        if (preserve && !keepSites.includes(GOOGLE_SITE)) keepSites.push(GOOGLE_SITE);
        const result = await importBrowserCookiesIntoTarget(previewBridge, source, environmentId, {
          sourceProfileDirectory: profile.directory,
          target: { kind: "existing", profileId: id, name: linked.profileName },
          keepSites,
          fillMain: false,
        });
        protectedSkipped += result.protectedSkipped ?? 0;
        if (result.kind === "blocked" && result.reason === "appBoundEncryption")
          protectedOnly.add(source.name);
        else if (
          result.kind === "blocked" &&
          isConnectable(source) &&
          result.reason.startsWith("connection")
        )
          notConnected.set(source.id, {
            source,
            reason:
              result.reason === "connectionOff"
                ? turnOnToRefresh(source)
                : browserImportFailureMessage(result.reason, messages),
          });
        else if (result.kind === "blocked") failed = true;
        else refreshed = true;
        if (refreshed && expected.length) {
          const after = preserve ? google : await checkGoogle(id, environmentId);
          for (const email of missingGoogleAddresses(expected, after) ?? expected)
            unconfirmed.add(email);
        }
      }
      const metadata = sourceRecord(id, source.id, profile, linked.importedAt);
      if (Option.isSome(metadata)) await updateRecord(metadata.value);
      if (profile.name !== linked.profileName)
        renames.push({ id, from: linked.profileName, to: profile.name });
      if (!recovery && includePasswords && readPasswords && profile.passwordCount !== undefined) {
        const saved = await readPasswords({
          sourceId: source.id,
          directory: profile.directory,
          profileId: id,
          refresh: true,
        }).catch(() => null);
        if (!saved?.result) failed = true;
      }
      await recordImportedSessions(environmentId, id, `${source.name} · ${profile.name}`, {
        fillMain: refreshed && !recovery,
      });
    }
    await followSourceNames(renames);
    // Google and every row look again at what the refresh brought.
    window.dispatchEvent(new Event("scient-accounts-session-changed"));
    if (failed) profileError(messages);
    else if (notConnected.size)
      for (const { source, reason } of notConnected.values())
        toastManager.add({
          type: "error",
          title: messages(msg`Couldn't refresh sign-ins from ${{ browser: source.name }}`),
          description: reason,
        });
    else if (protectedOnly.size)
      toastManager.add({
        type: "error",
        title: messages(msg`Couldn't refresh sign-ins from ${{ browser: andList(protectedOnly) }}`),
        description: browserImportFailureMessage("appBoundEncryption", messages),
      });
    else if (unconfirmed.size)
      toastManager.add({
        type: "info",
        title: gt`Couldn’t confirm all Google sign-ins`,
        description: andList(unconfirmed),
      });
    else if (running.size)
      toastManager.add({
        type: "info",
        title: messages(msg`Quit ${{ browser: andList(running) }} to refresh sign-ins too`),
        description:
          !recovery && includePasswords
            ? messages(msg("Passwords, pictures and names are up to date."))
            : gt`Passwords were left unchanged.`,
      });
    else {
      const notice = protectedNotice(protectedSkipped, messages);
      toastManager.add({
        type: notice ? "info" : "success",
        title: messages(msg("Browser profiles refreshed")),
        ...(notice ? { description: notice } : {}),
      });
    }
  };
  const profileDetails = (profile: (typeof profiles)[number]) => {
    const source = profile.record.source;
    const addresses = googleAddresses(snapshot.accounts, profile.id);
    if (!source?.email && !addresses.length) return null;
    const missing = addresses.filter((row) => row.state !== "signed-in").map((row) => row.email);
    return (
      <span className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground empty:hidden">
        {source?.email ? <span className="truncate">{source.email}</span> : null}
        {addresses.some((row) => row.state === "signed-out") ? (
          <T>Signed out of Google</T>
        ) : addresses.some((row) => row.state === "pending") ? (
          <T>Checking again within a minute</T>
        ) : missing.length ? (
          <T>Couldn't check</T>
        ) : null}
        {previewBridge && window.desktopBridge?.accounts?.googleSessions ? (
          <GoogleProfileRecovery
            key={browserProfileTarget(environmentId, profile.id)}
            environmentId={environmentId}
            profileId={profile.id}
            name={profile.name}
            states={addresses}
            addresses={addresses.map((row) => row.email)}
            newProfile={
              settings.browserProfiles.length < BROWSER_PROFILE_MAX_COUNT
                ? () =>
                    void act(async () => {
                      await addBrowserProfile(environmentId);
                    })
                : undefined
            }
            onChecked={async (sessions) => {
              const response = await seen(
                { profileId: BrowserProfileId.make(profile.id), sessions },
                { quiet: true },
              );
              if (!response.ok) return false;
              const delay = response.value?.recheckAfterMs;
              window.dispatchEvent(new GoogleCheckFinished(environmentId, profile.id, delay));
              return delay ? "pending" : true;
            }}
            disabled={disabled}
            connectChrome={canConnect ? () => setup[1](true) : undefined}
            signIn={
              onChromeWindow
                ? () =>
                    onChromeWindow({
                      id: profile.id,
                      name: profile.name,
                      expectedGoogle: addresses.map((row) => row.email),
                    })
                : undefined
            }
            copy={
              source
                ? {
                    label: gt`Refresh from ${{ browser: browserName(source.browser) }}`,
                    run: () => void act(() => refresh([profile], true)),
                  }
                : (googleToCopy(
                    profile.id,
                    addresses.map((row) => row.email),
                  ) ?? {
                    label: gt`Import from a browser…`,
                    run: onImport,
                  })
            }
          />
        ) : null}
      </span>
    );
  };
  const linkSource = async (profileId: string, match: SourceMatch) => {
    const metadata = sourceRecord(profileId, match.source.id, match.profile);
    if (Option.isSome(metadata)) await updateRecord(metadata.value);
  };
  const [linking, setLinking] = useState<string | null>(null);
  const [sources, setSources] = useState<Awaited<ReturnType<typeof loadSourceProfiles>>>([]);
  const profileIds = listed.map((profile) => profile.id).join("\u0001");
  // Linked profiles follow their source's picture, colour and name; older imports get linked once.
  const syncSources = useEffectEvent((loaded: Awaited<ReturnType<typeof loadSourceProfiles>>) => {
    setSources(loaded);
    const renames: Array<{ id: string; from: string; to: string }> = [];
    for (const profile of listed) {
      if (isBuiltInBrowserProfileId(profile.id)) continue;
      const linked = profile.record.source;
      if (linked) {
        const changed = changedSourceProfile(profile.record, loaded);
        const record =
          changed && sourceRecord(profile.id, linked.browser, changed, linked.importedAt);
        if (record && Option.isSome(record)) void updateRecord(record.value);
        if (changed && changed.name !== linked.profileName)
          renames.push({ id: profile.id, from: linked.profileName, to: changed.name });
        continue;
      }
      const match = matchExistingProfile(profile.name, loaded);
      if (match) void linkSource(profile.id, match);
    }
    void followSourceNames(renames);
  });
  const fetchSources = useEffectEvent(loadSourceProfiles);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Each time Accounts opens, read what the source browsers show without quitting them: names, emails, pictures and colours.
  useEffect(() => {
    if (!canWrite || !hydrated || profileIds === "") return;
    let live = true;
    void fetchSources()
      .then((loaded) => {
        if (live) syncSources(loaded);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canWrite, hydrated, profileIds]);
  return (
    <SettingsSection
      id="accounts-browser-profiles"
      title={gt`Browser profiles`}
      titleAction={
        <span className="flex items-center gap-1">
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Add profile`}
                  disabled={
                    disabled || settings.browserProfiles.length >= BROWSER_PROFILE_MAX_COUNT
                  }
                />
              }
            >
              <PlusIcon />
            </MenuTrigger>
            <MenuPopup>
              <MenuItem
                onClick={() =>
                  void act(async () => {
                    await addBrowserProfile(environmentId);
                  })
                }
              >
                <T>New profile</T>
              </MenuItem>
              <MenuItem onClick={() => setInviting(environmentId)}>
                <T>Sign in on another device…</T>
              </MenuItem>
              {previewBridge ? (
                <MenuItem onClick={onImport}>
                  <T>Import from a browser…</T>
                </MenuItem>
              ) : null}
            </MenuPopup>
          </Menu>
          {previewBridge && linkedProfiles.length ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Refresh from browsers`}
                    disabled={disabled}
                    onClick={() => void act(() => refresh(linkedProfiles))}
                  />
                }
              >
                <RefreshCwIcon className={busy ? "animate-spin" : undefined} />
              </TooltipTrigger>
              <TooltipPopup>
                {includePasswords
                  ? gt`Refresh sign-ins, passwords and pictures from your browsers`
                  : gt`Refresh sign-ins and pictures from your browsers`}
              </TooltipPopup>
            </Tooltip>
          ) : null}
        </span>
      }
    >
      <NewProfileSignIn
        key={environmentId}
        environmentId={environmentId}
        canWrite={!disabled}
        open={inviting === environmentId}
        onOpenChange={(open) =>
          setInviting((current) =>
            open ? environmentId : current === environmentId ? null : current,
          )
        }
      />
      {!folded && readPasswords && linkedProfiles.length > 0 && (
        <SettingsRow
          title={gt`Include passwords on refresh`}
          description={gt`Imports newer browser passwords. Changes in Scient stay here.`}
          control={
            <Switch
              aria-label={gt`Include passwords on refresh`}
              checked={includePasswords}
              disabled={disabled}
              onCheckedChange={(on) => {
                window.localStorage.setItem(importPreference, on ? "on" : "off");
                setIncludePasswords(on);
              }}
            />
          }
        />
      )}
      {folded ? (
        <SettingsRow
          title={folded.text}
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => void act(() => undoFold(folded.merged))}
            >
              <T>Undo</T>
            </Button>
          }
        />
      ) : null}
      {profiles.map((profile) => (
        <SettingsRow
          key={profile.id}
          id={browserProfileTarget(environmentId, profile.id)}
          {...clickableAccountRow(() => setViewingSites(profile.id))}
          aria-label={gt`Signed-in sites for ${{ name: profile.name }}`}
          title={
            <div className="flex items-center gap-3">
              <ProfilePicture
                name={profile.name}
                picture={profile.record.picture}
                color={profile.record.color}
                id={profile.id}
                browser={profile.record.source?.browser}
              />
              {renaming === profile.id ? (
                <DraftInput
                  aria-label={gt`Profile name`}
                  autoFocus
                  nativeInput
                  size="sm"
                  value={profile.name}
                  disabled={disabled}
                  maxLength={BROWSER_PROFILE_NAME_MAX_LENGTH}
                  onCommit={(value) => {
                    const name = value.trim();
                    if (name)
                      void changeSettings((current) => ({
                        ...current,
                        browserProfiles: current.browserProfiles.map((item) =>
                          item.id === profile.id ? { ...item, name } : item,
                        ),
                      }));
                  }}
                />
              ) : (
                <span className="grid min-w-0 gap-1 text-start">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm text-foreground">{profile.name}</span>
                    <RenamedSource name={profile.name} source={profile.record.source} />
                    {settings.browserDefaultProfileId === profile.id ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        <T>New tabs</T>
                      </span>
                    ) : null}
                    {profile.record.unavailable ? (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        <T>Unavailable</T>
                      </span>
                    ) : null}
                  </span>
                  {profileDetails(profile)}
                </span>
              )}
            </div>
          }
          control={
            <div className="flex items-center gap-2">
              <SitesCount
                profileId={profile.id}
                environmentId={environmentId}
                rows={signInsOf(snapshot.accounts, profile.id)}
              />
              {profile.record.received?.[0] ? (
                <span className="text-xs text-muted-foreground">
                  <T>
                    Set on <Var>{profile.record.received[0].label}</Var>
                  </T>
                </span>
              ) : null}
              <AccessChip
                environmentId={environmentId}
                target={{ type: "profile", profileId: profile.id }}
                access={profile.record.access}
                disabled={disabled || profile.record.received !== undefined}
              />
              <ControlsMenu disabled={disabled}>
                <MenuCheckboxItem
                  variant="switch"
                  disabled={profile.record.received !== undefined}
                  checked={profile.record.scriptSignIn}
                  onCheckedChange={(scriptSignIn) =>
                    void setControls({
                      target: { type: "profile", profileId: profile.id },
                      scriptSignIn,
                    })
                  }
                >
                  <T>Share with scripts</T>
                </MenuCheckboxItem>
                {snapshot.supportsVerificationCheckbox && !profile.record.received ? (
                  <MenuCheckboxItem
                    variant="switch"
                    checked={verificationCheckboxEnabled(profile.record)}
                    onCheckedChange={(verificationCheckbox) =>
                      void setControls({
                        target: { type: "profile", profileId: profile.id },
                        verificationCheckbox,
                      })
                    }
                  >
                    <T>Let agents click verification checkboxes</T>
                  </MenuCheckboxItem>
                ) : null}
                {window.desktopBridge?.accounts ? (
                  <MenuItem onClick={() => setViewingSites(profile.id)}>
                    <T>Signed-in sites</T>
                  </MenuItem>
                ) : null}
                {onActivity ? (
                  <MenuItem
                    onClick={async () => {
                      const target = {
                        type: "profile" as const,
                        profileId: BrowserProfileId.make(profile.id),
                      };
                      const result = await activity({ target });
                      if (result.ok)
                        onActivity(activityWithChanges(result.value, snapshot.changes, target));
                    }}
                  >
                    <T>Activity</T>
                  </MenuItem>
                ) : null}
                {isBuiltInBrowserProfileId(profile.id) || isUnlisted(profile.id) ? null : (
                  <MenuItem onClick={() => setRenaming(profile.id)}>
                    <T>Rename</T>
                  </MenuItem>
                )}
                {isBuiltInBrowserProfileId(profile.id) ||
                isUnlisted(profile.id) ||
                profile.record.source ||
                !previewBridge ? null : (
                  <MenuItem
                    onClick={() => {
                      setLinking(profile.id);
                      void loadSourceProfiles()
                        .then(setSources)
                        .catch(() => undefined);
                    }}
                  >
                    <T>Match to browser profile…</T>
                  </MenuItem>
                )}
                {profile.record.received ? null : (
                  <ScopeSubmenu
                    environmentId={environmentId}
                    target={{ type: "profile", profileId: profile.id }}
                    scope={profile.record.scope}
                  />
                )}
                {isUnlisted(profile.id) ? null : (
                  <MenuItem
                    disabled={settings.browserDefaultProfileId === profile.id}
                    onClick={() =>
                      void changeSettings((current) => ({
                        ...current,
                        browserDefaultProfileId: profile.id,
                      }))
                    }
                  >
                    <T>Use for new tabs</T>
                  </MenuItem>
                )}
                {onChromeWindow && window.desktopBridge?.accounts?.forgetChromeSignIn ? (
                  <MenuItem
                    onClick={() =>
                      void window.desktopBridge?.accounts
                        ?.forgetChromeSignIn?.(profile.id)
                        .then((forgot) => {
                          if (forgot)
                            toastManager.add({
                              type: "success",
                              title: messages(msg("Forgot the sign-in window")),
                            });
                        })
                        .catch(() => undefined)
                    }
                  >
                    <T>Forget the sign-in window</T>
                  </MenuItem>
                ) : null}
                {previewBridge && profile.record.source && !isUnlisted(profile.id) ? (
                  <MenuItem onClick={() => void act(() => refresh([profile]))}>
                    <T>
                      Refresh from <Var>{browserName(profile.record.source.browser)}</Var>
                    </T>
                  </MenuItem>
                ) : null}
                {profile.record.source?.email && profile.record.source.browser === "chrome" ? (
                  <MenuItem
                    onClick={() =>
                      void readLocalApi()
                        ?.shell.openExternal("https://passwords.google.com")
                        .catch(() => undefined)
                    }
                  >
                    <T>Manage passwords in Google</T>
                  </MenuItem>
                ) : null}
                <MenuItem
                  onClick={() =>
                    void act(async () => {
                      // With Undo: the profile opens in fresh data; the old waits for the hour.
                      if ((await operations.run("clear", profile)) !== undefined) return;
                      await clear(profile.id);
                      toastManager.add({
                        type: "success",
                        title: messages(msg("Cookies and cache cleared")),
                      });
                    })
                  }
                >
                  <T>Clear cookies and cache</T>
                </MenuItem>
                {operations.supported && !profile.record.received
                  ? (
                      [
                        ["copy", gt`Copy to`],
                        ["move", gt`Move to`],
                        ...(isBuiltInBrowserProfileId(profile.id)
                          ? []
                          : [["merge", gt`Merge into`] as const]),
                      ] as const
                    ).map(([kind, label]) => (
                      <MenuSub key={kind}>
                        <MenuSubTrigger>{label}</MenuSubTrigger>
                        <MenuSubPopup>
                          {listed
                            .filter((other) => other.id !== profile.id && !other.record.received)
                            .map((other) => (
                              <MenuItem
                                key={other.id}
                                onClick={() =>
                                  void act(async () => {
                                    await operations.run(kind, profile, undefined, other);
                                  })
                                }
                              >
                                {other.name}
                              </MenuItem>
                            ))}
                        </MenuSubPopup>
                      </MenuSub>
                    ))
                  : null}
                {!isBuiltInBrowserProfileId(profile.id) ? (
                  <MenuItem
                    onClick={() =>
                      void act(async () => {
                        // With Undo: hidden at once, its data kept for the hour, then purged.
                        if ((await operations.run("remove", profile)) !== undefined) return;
                        await clear(profile.id);
                        const result = await removeRecord({ profileId: profile.id });
                        if (!result.ok) return;
                        await persistClientSettingsUpdate((current) => ({
                          ...current,
                          browserProfiles: current.browserProfiles.filter(
                            (item) => item.id !== profile.id,
                          ),
                          ...(current.browserDefaultProfileId === profile.id
                            ? { browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID }
                            : {}),
                        }));
                        forgetBrowsing(profile.id);
                        toastManager.add({
                          type: "success",
                          title: messages(msg`Removed ${{ name: profile.name }}`),
                        });
                      })
                    }
                  >
                    <T>Remove and sign out</T>
                  </MenuItem>
                ) : null}
              </ControlsMenu>
            </div>
          }
        />
      ))}
      <ChromeProfiles
        setup={setup}
        environmentId={environmentId}
        disabled={disabled}
        records={snapshot.profiles}
      />
      {viewingSites && profiles.some((profile) => profile.id === viewingSites) ? (
        <SignedInSitesDialog
          profile={profiles.find((profile) => profile.id === viewingSites)!}
          environmentId={environmentId}
          canWrite={canWrite}
          rows={signInsOf(snapshot.accounts, viewingSites)}
          renderSignIn={renderSignIn}
          onClose={() => setViewingSites(null)}
        />
      ) : null}
      {linking ? (
        <Dialog open onOpenChange={(open) => !open && setLinking(null)}>
          <DialogPopup data-accounts-dialog>
            <DialogHeader>
              <DialogTitle>
                <T>Match to browser profile</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <DiscoveryList>
                {sources.flatMap((source) =>
                  source.profiles.map((sourceProfile) => (
                    <DiscoveryListRow
                      key={`${source.id}:${sourceProfile.directory}`}
                      icon={
                        <ProfilePicture
                          name={sourceProfile.name}
                          picture={sourceProfile.picture}
                          color={sourceProfile.color}
                          browser={source.id}
                        />
                      }
                      title={sourceProfile.name}
                      description={[source.name, sourceProfile.email].filter(Boolean).join(" · ")}
                      onClick={() => {
                        const profileId = linking;
                        setLinking(null);
                        void act(() => linkSource(profileId, { source, profile: sourceProfile }));
                      }}
                    />
                  )),
                )}
              </DiscoveryList>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </SettingsSection>
  );
}
