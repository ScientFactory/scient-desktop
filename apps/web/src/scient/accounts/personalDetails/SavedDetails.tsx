import { useEffect, useEffectEvent, useState } from "react";
import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import * as Redacted from "effect/Redacted";
import { ArrowLeftIcon, LockKeyholeIcon, PlusIcon } from "lucide-react";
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
import { type Browse, inView, inProfile, profilePaths } from "./profileMembership";
import { useClientSettings } from "~/hooks/useSettings";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { useOptionalSettingsScope } from "~/components/settings/SettingsScopeContext";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { WorkspacePageContainer } from "~/components/WorkspacePageContainer";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { Checkbox } from "~/components/ui/checkbox";
import { useAccounts, useAccountCommand } from "../useAccounts";
import { accountsState } from "../accountsState";

export default function SavedDetails({ onBack }: { onBack: () => void }) {
  const gt = useGT();
  const primary = usePrimaryEnvironmentId();
  const scope = useOptionalSettingsScope();
  const local = scope === null || scope.environment?.environmentId === primary;
  return (
    <div className="flex-1 overflow-y-auto" data-settings-page-scroll>
      <WorkspacePageContainer className="gap-5 px-3 sm:px-6">
        <header className="flex items-center gap-2">
          <Button variant="ghost" size="icon-sm" aria-label={gt`Back to Accounts`} onClick={onBack}>
            <ArrowLeftIcon />
          </Button>
          <h1 className="text-lg font-semibold">{gt`Personal details`}</h1>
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
      if (edit && input.action === "show") {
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
    if (input.action === "save") {
      setQuery("");
      if (!inView(input.fields, view)) setView({ by: "type", kind: input.fields.kind });
    }
    if (input.action === "renameCard") {
      setQuery("");
      setView({ by: "profile", path: input.to || null });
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
  const editor = (item: DetailSummary | DetailKind) => (
    <Editor
      key={typeof item === "string" ? item : item.id}
      item={item}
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
      {!onlyId && (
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
          {!onlyId && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={gt`Find a detail`}
                    placeholder={gt`Search details, profiles and connections`}
                    value={query}
                    disabled={!!editing}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                <Button
                  size="sm"
                  disabled={busy || !!editing || managing}
                  aria-expanded={adding}
                  onClick={() => {
                    if (view.by === "type" && view.kind) setEditing(view.kind);
                    else setAdding(!adding);
                    setShown(undefined);
                    setRemoving("");
                  }}
                >
                  {!adding && <PlusIcon />}
                  {adding ? gt`Cancel` : gt`Add detail`}
                </Button>
              </div>
              <DetailFilters
                key={book.revision}
                items={book.items}
                kinds={kinds}
                paths={paths}
                view={currentView}
                disabled={busy || !!editing || adding}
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
              />
            </>
          )}
          {adding && (
            <>
              <SettingsSection title={gt`What would you like to save?`}>
                <SettingsRow
                  title={gt`Choose a type`}
                  description={gt`For a website password, use Accounts and link the login to a detail.`}
                >
                  <div className="flex flex-wrap gap-2 py-2">
                    {(Object.keys(kinds) as DetailKind[]).map((kind) => (
                      <Button
                        key={kind}
                        disabled={busy}
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setEditing(kind);
                          setAdding(false);
                        }}
                      >
                        {privateDetail(kind) && <LockKeyholeIcon />}
                        {kinds[kind]}
                      </Button>
                    ))}
                  </div>
                </SettingsRow>
              </SettingsSection>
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
          {typeof editing === "string" && (
            <SettingsSection title={kinds[editing]}>
              <SettingsRow title={gt`New detail`}>{editor(editing)}</SettingsRow>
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
          {(Object.keys(kinds) as DetailKind[]).map((kind) => {
            const group = items.filter((item) => item.kind === kind);
            if (!group.length) return null;
            return (
              <SettingsSection key={kind} title={kinds[kind]}>
                {group.map((item) => {
                  const open = shown?.id === item.id;
                  const profileNames = item.profiles.map(
                    (id) => profilesById.get(id) ?? gt`Browser profile unavailable`,
                  );
                  const linked = item.accounts.map(
                    (id) => accountsById.get(id) ?? gt`Account unavailable`,
                  );
                  return (
                    <SettingsRow
                      key={item.id}
                      title={<span className="wrap-anywhere">{item.label}</span>}
                      description={
                        <span className="wrap-anywhere">
                          {[...item.cards, item.purpose].filter(Boolean).join(" · ")}
                          {(linked.length > 0 || profileNames.length > 0) && (
                            <span className="block">
                              {gt`Linked to ${{ names: [...linked, ...profileNames].join(", ") }}`}
                            </span>
                          )}
                          {!!item.projects.length && (
                            <span className="block">
                              {gt`Projects · ${{ names: item.projects.map((id) => projectTitles.get(id) ?? unavailable).join(", ") }}`}
                            </span>
                          )}
                        </span>
                      }
                      status={
                        item.projects.length ? (
                          data?.agentAccess ? (
                            gt`Shared with project agents`
                          ) : (
                            gt`Agent access is off`
                          )
                        ) : (
                          <LockKeyholeIcon className="size-3" aria-label={gt`Private`} />
                        )
                      }
                      control={
                        <div className="flex flex-wrap gap-1">
                          {book.remembered?.includes(item.id) && (
                            <Button
                              variant="ghost"
                              size="compact"
                              disabled={busy || !!editing || managing}
                              onClick={() =>
                                void change({
                                  action: "forget",
                                  id: item.id,
                                  revision: book.revision,
                                })
                              }
                            >{gt`Forget remembered fields`}</Button>
                          )}
                          <Button
                            variant="outline"
                            size="compact"
                            disabled={busy || !!editing || managing}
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
                            {open ? gt`Hide` : gt`Show`}
                          </Button>
                          <Button
                            variant="ghost"
                            size="compact"
                            disabled={busy || !!editing || managing}
                            onClick={() => {
                              if (!privateDetail(item.kind)) {
                                void change(
                                  { action: "show", revision: book.revision, id: item.id },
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
                          >{gt`Edit`}</Button>
                        </div>
                      }
                    >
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
                            className="mt-2 text-sm wrap-anywhere whitespace-pre-wrap select-all"
                            dir="auto"
                          >
                            {shown.value}
                          </p>
                        ))}
                      {typeof editing === "object" && editing.id === item.id && (
                        <>
                          {editor(item)}
                          {removing === item.id ? (
                            <div className="flex flex-wrap gap-2 text-sm">
                              {gt`Remove this detail from all profiles and stop sharing it with projects?`}
                              <Button
                                variant="destructive"
                                size="sm"
                                disabled={busy}
                                onClick={() =>
                                  void change({
                                    action: "remove",
                                    id: item.id,
                                    revision: book.revision,
                                  })
                                }
                              >{gt`Remove everywhere`}</Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setRemoving("")}
                              >{gt`Keep`}</Button>
                            </div>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={busy}
                              onClick={() => setRemoving(item.id)}
                            >{gt`Remove detail`}</Button>
                          )}
                        </>
                      )}
                    </SettingsRow>
                  );
                })}
              </SettingsSection>
            );
          })}
        </>
      )}
    </>
  );
}

type Save = Omit<Extract<PersonalDetailsInput, { action: "save" }>, "action" | "revision">;
function Editor({
  initialValue,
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
  const [sharing, setSharing] = useState(!!prior?.projects.length);
  const [imageError, setImageError] = useState(false);
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState("");
  const hidden = privateDetail(kind);
  const single = ["name", "email", "phone"].includes(kind);
  const canSave =
    !!label.trim() &&
    (!!value.trim() || (!!prior && hidden)) &&
    !(draft?.name.trim() || draft?.role.trim()) &&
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
    <fieldset disabled={busy} className="mt-3 flex min-w-0 flex-col gap-3 border-t py-3 text-sm">
      <label>
        {gt`Label`}
        <Input
          autoComplete="off"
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
          <p>{gt`Only you can download this image. Saving it does not sign anything.`}</p>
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
      <label>
        {gt`When to use this (optional)`}
        <Input
          maxLength={320}
          autoComplete="off"
          value={purpose}
          onChange={(e) => setPurpose(e.target.value)}
        />
      </label>
      <Button variant="ghost" size="row" aria-expanded={links} onClick={() => setLinks(!links)}>
        {gt`Linked accounts and browser profiles`} ({linkCount})
      </Button>
      {links && (
        <>
          <p>{gt`Links help rank suggestions. They don’t grant access or sign you in.`}</p>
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
        </>
      )}
      {hidden ? (
        <p className="flex items-center gap-2">
          <LockKeyholeIcon className="size-4" />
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
            {gt`Agent access`} · {linked.projects.length ? gt`Selected projects` : gt`Private`}
          </Button>
          {linked.projects.length > 0 && !sharing && (
            <p className="text-xs text-muted-foreground">
              {gt`Shared details include profile names, roles, notes and permitted links.`}
            </p>
          )}
          {sharing && (
            <>
              <p>{gt`Agents and scheduled tasks in selected projects can read this value, its label, profiles, roles, note and links they can access. This may appear in chat history. Never share a password here.`}</p>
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
            </>
          )}
        </>
      )}
      <div className="flex gap-2">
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
                cards: groups,
                ...linked,
              },
              ...(value.trim() ? { value: Redacted.make(single ? value.trim() : value) } : {}),
            })
          }
        >{gt`Save`}</Button>
        <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel`}</Button>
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
      <legend>{title}</legend>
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
