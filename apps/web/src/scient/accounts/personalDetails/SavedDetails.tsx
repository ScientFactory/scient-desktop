import { useEffect, useEffectEvent, useState } from "react";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import * as Redacted from "effect/Redacted";
import {
  ArrowLeftIcon,
  LockKeyholeIcon,
  PlusIcon,
  MailIcon,
  PhoneIcon,
  MapPinIcon,
  UserRoundIcon,
  FileTextIcon,
  IdCardIcon,
  SignatureIcon,
  SearchIcon,
  LinkIcon,
  ChevronDownIcon,
  UsersRoundIcon,
  EyeIcon,
  EyeOffIcon,
  PencilIcon,
  Trash2Icon,
  BookmarkMinusIcon,
} from "lucide-react";
import {
  privateDetail,
  type DetailKind,
  type DetailSummary,
  type PersonalDetailsResult,
  type PersonalDetailsInput,
} from "@t3tools/contracts/scient/accounts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { mergeProfiles } from "../accountsView";
import { AddExisting, DetailFilters, ProfileFields } from "./DetailProfiles";
import {
  type Browse,
  inView,
  inProfile,
  profilePaths,
  profileName,
  draftPath,
} from "./profileMembership";
import { useClientSettings } from "~/hooks/useSettings";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { Checkbox } from "~/components/ui/checkbox";
import { useAccounts, useAccountCommand } from "../useAccounts";
import { accountsState } from "../accountsState";

const symbols = {
  name: [UserRoundIcon, "bg-primary/10 text-primary"],
  email: [MailIcon, "bg-blue-500/10 text-blue-600 dark:text-blue-400"],
  phone: [PhoneIcon, "bg-teal-500/10 text-teal-700 dark:text-teal-400"],
  address: [MapPinIcon, "bg-orange-500/10 text-orange-700 dark:text-orange-400"],
  text: [FileTextIcon, "bg-muted text-muted-foreground"],
  private: [LockKeyholeIcon, "bg-muted text-muted-foreground"],
  id: [IdCardIcon, "bg-violet-500/10 text-violet-600 dark:text-violet-400"],
  signature: [SignatureIcon, "bg-amber-500/10 text-amber-700 dark:text-amber-400"],
} as const satisfies Record<DetailKind, readonly [typeof MailIcon, string]>;

function DetailIcon({ kind }: { kind: DetailKind }) {
  const [Icon, tone] = symbols[kind];
  return (
    <span
      aria-hidden
      className={`flex size-9 shrink-0 items-center justify-center rounded-xl ${tone}`}
    >
      <Icon className="size-[18px] text-current" />
    </span>
  );
}

export default function SavedDetails({ onBack }: { onBack: () => void }) {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const scope = useOptionalSettingsScope();
  const local = scope === null || scope.environment?.environmentId === primary;
  return (
    <div className="flex-1 overflow-y-auto" data-settings-page-scroll>
      <WorkspacePageContainer className="gap-4 px-3 sm:px-6">
        <header className="flex items-center gap-2">
          <Button variant="ghost" size="icon-sm" aria-label={gt`Back to Accounts`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
          <h1 className="text-xl font-semibold tracking-tight">{gt`Personal details`}</h1>
        </header>
        {primary && local ? (
          <Collection key={primary} environmentId={primary} />
        ) : (
          gt`Open Personal details on this computer.`
        )}
      </WorkspacePageContainer>
    </div>
  );
}

export function useKinds() {
  const gt = useGT();
  return {
    name: gt`Name`,
    email: gt`Email`,
    phone: gt`Phone`,
    address: gt`Address`,
    text: gt`Custom text`,
    private: gt`Private note`,
    id: gt`ID number`,
    signature: gt`Signature image`,
  } satisfies Record<DetailKind, string>;
}
export function Collection({
  environmentId,
  onlyId,
}: {
  environmentId: EnvironmentId;
  onlyId?: string;
}) {
  const gt = useGT();
  const kinds = useKinds();
  const { data, canWrite } = useAccounts(environmentId);
  const permitted = useAtomValue(accountsState.details.permissionAtom(environmentId));
  const allowed = canWrite && permitted;
  const run = useAccountCommand(accountsState.details, environmentId);
  const [book, setBook] = useState<PersonalDetailsResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useState<Browse>({ by: "type" });
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.isScratch);
  const unavailable = gt`Unavailable`;
  const projectTitles = new Map(projects.map((project) => [project.id, project.title]));
  const [editing, setEditing] = useState<DetailSummary | DetailKind>();
  const profiles = mergeProfiles(
    useClientSettings((s) => s.browserProfiles),
    data?.profiles ?? [],
  );
  const [current, setCurrent] = useState("");
  const [shown, setShown] = useState<{ id: string; value: string }>();
  const [managing, setManaging] = useState(false);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState("");
  const load = useEffectEvent(() => {
    if (!editing && !managing) void change({ action: "list" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read from the local vault only after this window obtains Accounts access.
  useEffect(() => {
    if (allowed) load();
  }, [allowed]);
  async function change(input: PersonalDetailsInput, edit?: DetailSummary) {
    if (busy) return;
    setBusy(true);
    setError("");
    setShown(undefined);
    const result = await run(input, { quiet: true });
    setBusy(false);
    if (!result.ok) {
      // The metadata still permits owner removal or replacement after an unreadable value.
      // An ordinary empty editor cannot save until a replacement is entered.
      if (edit && input.action === "show" && result.unavailable) {
        setEditing(edit);
        setCurrent("");
        setRemoving("");
        setAdding(false);
      }
      setError(result.message ?? gt`Could not open personal details.`);
      return;
    }
    const { value, ...next } = result.value;
    setBook(next);
    setManaging(false);
    if (edit && value) {
      setEditing(edit);
      setCurrent(Redacted.value(value));
      setRemoving("");
      setAdding(false);
    } else if (input.action === "show" && value)
      setShown({ id: input.id, value: Redacted.value(value) });
    else {
      setCurrent("");
      setEditing(undefined);
      setRemoving("");
      setAdding(false);
    }
    if (input.action === "remove" && !next.items.length) setView({ by: "type" });
    if (input.action === "save") {
      setQuery("");
      if (!inView(input.fields, view)) setView({ by: "type", kind: input.fields.kind });
    }
    if (input.action === "renameCard") {
      setQuery("");
      const parent = profileName(input.from);
      setView({ by: "profile", path: input.to || (parent !== input.from ? parent : null) });
    }
  }
  const paths = profilePaths(book?.items ?? []);
  const active =
    view.by === "profile" && view.path && paths.some((path) => inProfile([path], view.path))
      ? view.path
      : "";
  const currentView =
    view.by === "profile" && view.path && !active ? ({ by: "profile", path: null } as const) : view;
  const profilesById = new Map(profiles.map((profile) => [profile.id, profile.name]));
  const accountsById = new Map(data?.accounts.map((account) => [account.accountId, account.name]));
  const items =
    book?.items.filter((item) =>
      onlyId
        ? item.id === onlyId
        : inView(item, currentView) &&
          [
            item.label,
            item.purpose,
            kinds[item.kind],
            ...item.cards,
            ...item.accounts.map((id) => accountsById.get(id)),
            ...item.profiles.map((id) => profilesById.get(id)),
            ...item.projects.map((id) => projectTitles.get(id)),
          ]
            .join(" ")
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
    ) ?? [];
  const browsing = !editing && !adding;
  const editor = (item: DetailSummary | DetailKind) => (
    <Editor
      key={typeof item === "string" ? item : item.id}
      item={item}
      remove={typeof item === "object" && !removing ? () => setRemoving(item.id) : undefined}
      initialCard={active}
      paths={paths}
      environmentId={environmentId}
      initialValue={current}
      busy={busy || !allowed}
      cancel={() => {
        setCurrent("");
        setEditing(undefined);
        setRemoving("");
      }}
      save={(input) => void change({ ...input, action: "save", revision: book?.revision ?? "" })}
    />
  );
  if (!allowed) return <p>{gt`Waiting for access to Accounts on this computer.`}</p>;
  return (
    <>
      {!onlyId && browsing && !book?.items.length && (
        <p className="text-sm text-muted-foreground">{gt`Save a detail once. Use it on its own or in several profiles. It starts private on this computer.`}</p>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap gap-2 text-sm">
          {error}
          {editing || managing ? (
            <p>{gt`Your draft is still here. Copy any changes you need before cancelling and reloading.`}</p>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void change({ action: "list" })}
            >{gt`Reload saved details`}</Button>
          )}
        </div>
      )}
      {book && (
        <>
          {!onlyId && browsing && (
            <>
              <DetailFilters
                key={book.revision}
                items={book.items}
                kinds={kinds}
                paths={paths}
                view={currentView}
                disabled={busy}
                managing={managing}
                setManaging={(open) => {
                  setShown(undefined);
                  setManaging(open);
                }}
                select={(next) => {
                  setShown(undefined);
                  setAdding(false);
                  setView(next);
                  setQuery("");
                }}
                rename={(from, to) =>
                  void change({ action: "renameCard", from, to, revision: book.revision })
                }
              >
                {" "}
                <div className="flex w-full min-w-0 items-center gap-2 sm:ms-auto sm:w-auto sm:max-w-[28rem] sm:flex-1">
                  <InputGroup className="min-w-0 flex-1">
                    <InputGroupAddon>
                      <SearchIcon aria-hidden className="size-4" />
                    </InputGroupAddon>
                    <InputGroupInput
                      autoComplete="off"
                      aria-label={gt`Find a detail`}
                      placeholder={gt`Search`}
                      aria-description={gt`Search details, profiles and connections`}
                      value={query}
                      disabled={managing}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </InputGroup>
                  <Button
                    size="default"
                    disabled={busy || managing}
                    onClick={() => {
                      if (view.by === "type" && view.kind) setEditing(view.kind);
                      else setAdding(true);
                      setShown(undefined);
                      setRemoving("");
                    }}
                  >
                    <PlusIcon />
                    {gt`Add detail`}
                  </Button>
                </div>
              </DetailFilters>
            </>
          )}
          {adding && (
            <>
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-medium">{gt`What would you like to save?`}</h2>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setAdding(false)}
                  >{gt`Cancel`}</Button>
                </div>
                <div
                  role="group"
                  aria-label={gt`Choose a type`}
                  className="grid grid-cols-2 gap-2 md:grid-cols-4"
                >
                  {(Object.keys(kinds) as DetailKind[]).map((kind) => (
                    <Button
                      key={kind}
                      disabled={busy}
                      variant="outline"
                      size="multiline"
                      className="min-w-0 text-start"
                      onClick={() => {
                        setEditing(kind);
                        setAdding(false);
                      }}
                    >
                      <span className="flex min-h-12 w-full min-w-0 flex-col items-center justify-center gap-2 text-center sm:flex-row sm:justify-start sm:text-start">
                        <DetailIcon kind={kind} />
                        <span className="min-w-0 wrap-anywhere">{kinds[kind]}</span>
                      </span>
                    </Button>
                  ))}
                </div>
                <p className="text-sm text-muted-foreground">{gt`For a website password, use Accounts and link the login to a detail.`}</p>
              </div>
              {active && (
                <AddExisting
                  items={book.items}
                  profile={active}
                  kinds={kinds}
                  busy={busy}
                  add={({ id, version, ...fields }) =>
                    void change({
                      action: "save",
                      id,
                      version,
                      revision: book.revision,
                      fields: { ...fields, cards: [...fields.cards, active] },
                    })
                  }
                />
              )}
            </>
          )}
          {editing && (
            <SettingsSection title={gt`Saved details`} hideTitle>
              <div className="flex items-center gap-3 px-4 py-4 sm:px-5">
                <DetailIcon kind={typeof editing === "string" ? editing : editing.kind} />
                <div className="min-w-0">
                  <h2 className="text-base font-semibold wrap-anywhere">
                    {typeof editing === "string" ? kinds[editing] : editing.label}
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    {typeof editing === "string" ? gt`New detail` : kinds[editing.kind]}
                  </p>
                </div>
              </div>
              {editor(editing)}
              {typeof editing === "object" && removing === editing.id && (
                <div className="flex flex-wrap items-center gap-2 p-4 text-sm" role="alert">
                  <p className="flex-auto">{gt`Remove this detail from all profiles and stop sharing it with projects?`}</p>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setRemoving("")}
                  >{gt`Keep`}</Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void change({ action: "remove", id: editing.id, revision: book.revision })
                    }
                  >{gt`Remove everywhere`}</Button>
                </div>
              )}
            </SettingsSection>
          )}
          {!items.length && !adding && !editing && (
            <SettingsSection title={gt`Saved details`} hideTitle>
              <SettingsRow
                title={
                  onlyId
                    ? gt`This detail is unavailable.`
                    : book.items.length
                      ? gt`No matching details`
                      : gt`No details yet`
                }
                description={
                  book.items.length || onlyId
                    ? undefined
                    : gt`Start with an email address. Give it a label and describe when to use it.`
                }
              />
            </SettingsSection>
          )}
          {browsing && !!items.length && (
            <SettingsSection title={gt`Saved details`} hideTitle>
              {(Object.keys(kinds) as DetailKind[]).flatMap((kind) =>
                items
                  .filter((item) => item.kind === kind)
                  .map((item) => {
                    const open = shown?.id === item.id;
                    const profileNames = item.profiles.map(
                      (id) => profilesById.get(id) ?? gt`Browser profile unavailable`,
                    );
                    const linked = item.accounts.map(
                      (id) => accountsById.get(id) ?? gt`Account unavailable`,
                    );
                    return (
                      <article
                        key={item.id}
                        aria-label={item.label}
                        className="@container/detail px-3 py-3.5 sm:px-4"
                      >
                        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 @min-[32rem]/detail:grid-cols-[auto_minmax(0,1fr)_minmax(0,30%)_auto]">
                          <DetailIcon kind={kind} />
                          <div className="min-w-0 space-y-0.5 wrap-anywhere">
                            <div className="flex flex-wrap items-baseline gap-x-2">
                              <h3 className="text-sm font-medium">{item.label}</h3>
                              {item.label !== kinds[kind] && (
                                <span className="text-xs text-muted-foreground">{kinds[kind]}</span>
                              )}
                            </div>
                            {(!!item.cards.length || !!item.purpose) && (
                              <p className="text-sm text-muted-foreground">
                                {[...item.cards, item.purpose].filter(Boolean).join(" · ")}
                              </p>
                            )}
                            {(linked.length > 0 || profileNames.length > 0) && (
                              <p className="text-xs text-muted-foreground">{gt`Linked to ${{ names: [...linked, ...profileNames].join(", ") }}`}</p>
                            )}
                          </div>
                          <div className="col-start-2 row-start-2 flex min-w-0 items-center gap-1.5 text-xs wrap-anywhere text-muted-foreground @min-[32rem]/detail:col-start-3 @min-[32rem]/detail:row-start-1 @min-[32rem]/detail:justify-end">
                            {item.projects.length ? (
                              <>
                                <UsersRoundIcon className="size-3.5 shrink-0" aria-hidden />
                                <span>
                                  {data?.agentAccess && (
                                    <span className="sr-only">
                                      {gt`Shared with project agents`}{" "}
                                      {gt`Projects · ${{ names: item.projects.map((id) => projectTitles.get(id) ?? unavailable).join(", ") }}`}
                                    </span>
                                  )}
                                  {data?.agentAccess ? (
                                    <span aria-hidden>
                                      {item.projects
                                        .map((id) => projectTitles.get(id) ?? unavailable)
                                        .join(", ")}
                                    </span>
                                  ) : (
                                    gt`Agent access is off`
                                  )}
                                </span>
                              </>
                            ) : (
                              <>
                                <LockKeyholeIcon className="size-3.5 shrink-0" aria-hidden />
                                {gt`Private`}
                              </>
                            )}
                          </div>
                          <div className="col-start-3 row-start-1 flex items-center gap-1 @min-[32rem]/detail:col-start-4">
                            {book.remembered?.includes(item.id) && (
                              <SharedTooltipTrigger
                                label={gt`Forget remembered fields`}
                                render={
                                  <Button
                                    aria-label={gt`Forget remembered fields`}
                                    variant="ghost-muted"
                                    size="icon-sm"
                                    disabled={busy || managing}
                                    onClick={() =>
                                      void change({
                                        action: "forget",
                                        id: item.id,
                                        revision: book.revision,
                                      })
                                    }
                                  >
                                    <BookmarkMinusIcon />
                                  </Button>
                                }
                              />
                            )}
                            <SharedTooltipTrigger
                              label={open ? gt`Hide` : gt`Show`}
                              render={
                                <Button
                                  variant="ghost-muted"
                                  size="icon"
                                  aria-expanded={open}
                                  aria-label={open ? gt`Hide` : gt`Show`}
                                  disabled={busy || managing}
                                  onClick={() =>
                                    open
                                      ? setShown(undefined)
                                      : void change({
                                          action: "show",
                                          id: item.id,
                                          revision: book.revision,
                                        })
                                  }
                                >
                                  {open ? <EyeOffIcon /> : <EyeIcon />}
                                </Button>
                              }
                            />
                            <SharedTooltipTrigger
                              label={gt`Edit`}
                              render={
                                <Button
                                  variant="ghost-muted"
                                  size="icon"
                                  aria-label={gt`Edit`}
                                  disabled={busy || managing}
                                  onClick={() => {
                                    if (!privateDetail(item.kind)) {
                                      void change(
                                        {
                                          action: "show",
                                          revision: book.revision,
                                          id: item.id,
                                          version: item.version,
                                        },
                                        item,
                                      );
                                      return;
                                    }
                                    setCurrent("");
                                    setEditing(item);
                                    setShown(undefined);
                                    setRemoving("");
                                    setAdding(false);
                                  }}
                                >
                                  <PencilIcon />
                                </Button>
                              }
                            />
                          </div>
                        </div>
                        {open &&
                          (kind === "signature" ? (
                            <div className="mt-2">
                              <img
                                className="max-h-36 max-w-full bg-white"
                                alt={gt`Signature`}
                                src={shown.value}
                              />
                              <a
                                className="text-sm underline"
                                download="signature.png"
                                href={shown.value}
                              >{gt`Save a PNG copy`}</a>
                            </div>
                          ) : (
                            <p
                              className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-sm wrap-anywhere whitespace-pre-wrap select-all"
                              dir="auto"
                            >
                              {shown.value}
                            </p>
                          ))}
                      </article>
                    );
                  }),
              )}
            </SettingsSection>
          )}
        </>
      )}
    </>
  );
}

type Save = Omit<Extract<PersonalDetailsInput, { action: "save" }>, "action" | "revision">;
// The editor replaces its trigger. Move focus once, without refocusing as the draft changes.
const focusOnMount = (field: HTMLInputElement | null) => field?.focus();
function Editor({
  initialValue,
  remove,
  item,
  initialCard,
  paths,
  environmentId,
  busy,
  cancel,
  save,
}: {
  item: DetailSummary | DetailKind;
  initialValue: string;
  remove: (() => void) | undefined;
  initialCard: string;
  paths: readonly string[];
  environmentId: EnvironmentId;
  busy: boolean;
  cancel: () => void;
  save: (input: Save) => void;
}) {
  const gt = useGT();
  const { data } = useAccounts(environmentId);
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.isScratch);
  const profiles = mergeProfiles(
    useClientSettings((s) => s.browserProfiles),
    data?.profiles ?? [],
  );
  const prior = typeof item === "string" ? undefined : item;
  const kind = typeof item === "string" ? item : item.kind;
  const [label, setLabel] = useState(prior?.label ?? "");
  const [value, setValue] = useState(initialValue);
  const [groups, setGroups] = useState<readonly string[]>(
    prior?.cards ?? (initialCard ? [initialCard] : []),
  );
  const [draft, onDraft] = useState<{ name: string; role: string } | null>(null);
  const [purpose, setPurpose] = useState(prior?.purpose ?? "");
  const [linked, setLinked] = useState({
    accounts: prior?.accounts ?? [],
    profiles: prior?.profiles ?? [],
    projects: prior?.projects ?? [],
  });
  const [links, setLinks] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState("");
  const hidden = privateDetail(kind);
  const single = ["name", "email", "phone"].includes(kind);
  const pendingProfile = draftPath(draft, groups);
  const canSave =
    !!label.trim() &&
    (!!value.trim() || (!!prior && hidden)) &&
    (!!pendingProfile || !(draft?.name.trim() || draft?.role.trim())) &&
    groups.length <= 32 &&
    groups.every((c) => c.length <= 100) &&
    !reading &&
    !imageError;
  async function signature(file: File) {
    setReading(true);
    setValue("");
    setImageError(false);
    try {
      setValue(await signaturePng(file));
    } catch {
      setImageError(true);
    }
    setReading(false);
  }
  const linkCount = linked.accounts.length + linked.profiles.length;
  return (
    <fieldset disabled={busy} className="@container/editor min-w-0 text-sm">
      <div className="grid min-w-0 gap-4 p-4 sm:p-5 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5 [&_label]:font-medium">
        <div
          className={
            single
              ? "grid min-w-0 gap-4 @min-[30rem]/editor:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
              : "grid min-w-0 gap-4"
          }
        >
          <label>
            {gt`Label`}
            <Input
              autoComplete="off"
              ref={focusOnMount}
              value={label}
              maxLength={100}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          {kind === "signature" ? (
            <>
              <label>
                {gt`Upload your signature as a PNG or JPEG`}
                <Input
                  type="file"
                  accept="image/png,image/jpeg"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void signature(file);
                  }}
                />
              </label>
              {imageError && <p role="alert">{gt`Try a smaller PNG or JPEG.`}</p>}
              {value && (
                <img
                  className="max-h-36 max-w-full self-start bg-white"
                  src={value}
                  alt={gt`Signature preview`}
                />
              )}
              <p className="text-xs text-muted-foreground">{gt`Only you can download this image. Saving it does not sign anything.`}</p>
            </>
          ) : (
            <label>
              {prior && hidden
                ? gt`Replacement value (leave blank to keep the current value)`
                : gt`Value`}
              {single || kind === "id" ? (
                <Input
                  type={single ? "text" : "password"}
                  autoComplete={single ? "off" : "new-password"}
                  maxLength={8000}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              ) : (
                <Textarea
                  autoComplete="off"
                  spellCheck={false}
                  rows={3}
                  maxLength={8000}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              )}
            </label>
          )}
        </div>
        <label>
          {gt`When to use this (optional)`}
          <Input
            maxLength={320}
            autoComplete="off"
            value={purpose}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>
        <ProfileFields
          selected={groups}
          paths={paths}
          update={setGroups}
          draft={draft}
          onDraft={onDraft}
        />
        {prior && prior.cards.length > 1 && (
          <p className="text-xs text-muted-foreground">{gt`Editing the value changes it in every linked profile.`}</p>
        )}
      </div>
      <div className="border-t border-border/60 px-2 py-1.5 sm:px-3">
        <Button variant="ghost" size="row" aria-expanded={links} onClick={() => setLinks(!links)}>
          <LinkIcon />
          <span className="min-w-0 flex-1 text-start">{gt`Linked accounts and browser profiles`}</span>
          <span className="text-muted-foreground">({linkCount})</span>
          <ChevronDownIcon className={links ? "rotate-180" : ""} />
        </Button>
        {links && (
          <div className="grid gap-3 px-2 pt-1 pb-3 text-sm">
            <p className="text-muted-foreground">{gt`Links help rank suggestions. They don’t grant access or sign you in.`}</p>
            <Input
              aria-label={gt`Filter links`}
              placeholder={gt`Search`}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <div className="max-h-52 space-y-2 overflow-y-auto">
              <Options
                title={gt`Accounts`}
                filter={filter}
                options={(data?.accounts ?? []).map((a) => ({
                  id: a.accountId,
                  title: [a.name, "username" in a.details ? a.details.username : ""]
                    .filter(Boolean)
                    .join(" · "),
                }))}
                selected={linked.accounts}
                set={(accounts) => setLinked({ ...linked, accounts })}
              />
              <Options
                title={gt`Browser profiles`}
                filter={filter}
                options={profiles.map((p) => ({ id: p.id, title: p.name }))}
                selected={linked.profiles}
                set={(profiles) => setLinked({ ...linked, profiles })}
              />
            </div>
          </div>
        )}
      </div>
      <div className="border-t border-border/60 px-2 py-1.5 sm:px-3">
        {hidden ? (
          <p className="flex items-center gap-2 px-2 py-2 text-muted-foreground">
            <LockKeyholeIcon className="size-4 shrink-0" />
            {gt`Agents can’t look this up. Only you can approve an ID or signature on a form.`}
          </p>
        ) : (
          <>
            <Button
              size="row"
              variant="ghost"
              aria-expanded={sharing}
              onClick={() => setSharing(!sharing)}
            >
              {linked.projects.length ? <UsersRoundIcon /> : <LockKeyholeIcon />}
              <span className="min-w-0 flex-1 text-start">{gt`Agent access`}</span>
              <span className="max-w-1/2 text-end wrap-anywhere text-muted-foreground">
                {linked.projects.length
                  ? linked.projects
                      .map(
                        (id) =>
                          projects.find((project) => project.id === id)?.title ?? gt`Unavailable`,
                      )
                      .join(", ")
                  : gt`Private`}
              </span>
              <ChevronDownIcon className={sharing ? "rotate-180" : ""} />
            </Button>
            {linked.projects.length > 0 && !sharing && (
              <p className="px-2 pb-2 text-xs text-muted-foreground">
                {gt`Shared details include profile names, roles, notes and permitted links.`}
              </p>
            )}
            {sharing && (
              <div className="grid gap-3 px-2 pt-1 pb-3">
                <p className="leading-relaxed text-muted-foreground">{gt`Agents and scheduled tasks in selected projects can read this value, its label, profiles, roles, note and links they can access. This may appear in chat history. Never share a password here.`}</p>
                {projects.length === 0 && <p>{gt`No projects available`}</p>}
                <div className="max-h-52 space-y-2 overflow-y-auto">
                  <Options
                    title={gt`Projects`}
                    filter=""
                    options={projects}
                    selected={linked.projects}
                    set={(projects) => setLinked({ ...linked, projects })}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border/60 bg-muted/25 px-4 py-3">
        {remove && (
          <Button className="me-auto" size="sm" variant="ghost-destructive" onClick={remove}>
            <Trash2Icon />
            {gt`Remove detail`}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel`}</Button>
        <Button
          size="sm"
          disabled={!canSave || busy}
          onClick={() =>
            save({
              ...(prior ? { id: prior.id, version: prior.version } : {}),
              fields: {
                kind,
                label: label.trim(),
                purpose: purpose.trim(),
                cards: pendingProfile ? [...groups, pendingProfile] : groups,
                ...linked,
              },
              ...(value.trim() ? { value: Redacted.make(single ? value.trim() : value) } : {}),
            })
          }
        >{gt`Save`}</Button>
      </div>
    </fieldset>
  );
}
function Options<T extends string>({
  title,
  options,
  filter,
  selected,
  set,
}: {
  title: string;
  options: readonly { id: T; title: string }[];
  filter: string;
  selected: readonly T[];
  set: (next: readonly T[]) => void;
}) {
  const gt = useGT();
  const rows = [
    ...options,
    ...selected
      .filter((id) => !options.some((o) => o.id === id))
      .map((id) => ({ id, title: gt`Unavailable` })),
  ].filter((o) => o.title.toLowerCase().includes(filter.toLowerCase()));
  if (!rows.length) return null;
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 font-medium">{title}</legend>
      {rows.map((o) => (
        <label key={o.id} className="flex items-center gap-2 wrap-anywhere">
          <Checkbox
            checked={selected.includes(o.id)}
            onCheckedChange={(on) =>
              set(on ? [...selected, o.id] : selected.filter((id) => id !== o.id))
            }
          />
          {o.title}
        </label>
      ))}
    </fieldset>
  );
}

async function signaturePng(file: File) {
  if (!["image/png", "image/jpeg"].includes(file.type) || file.size > 4000000) throw new Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    for (let scale = Math.min(1, 1000 / bitmap.width, 500 / bitmap.height); ; scale *= 0.75) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error();
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/png");
      if (url.length <= 360000) return url;
      if (canvas.width <= 1 && canvas.height <= 1) throw new Error();
    }
  } finally {
    bitmap.close();
  }
}
