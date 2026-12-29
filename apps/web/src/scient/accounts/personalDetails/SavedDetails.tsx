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
import { resolveBrowserProfiles } from "@t3tools/contracts/browserProfile";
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

function useKinds() {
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
function Collection({ environmentId }: { environmentId: EnvironmentId }) {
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
  const [card, setCard] = useState("");
  const [editing, setEditing] = useState<DetailSummary | DetailKind>();
  const profiles = resolveBrowserProfiles(useClientSettings((s) => s.browserProfiles));
  const [current, setCurrent] = useState("");
  const [shown, setShown] = useState<{ id: string; value: string }>();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState("");
  const load = useEffectEvent(() => {
    if (!editing) void change({ action: "list" });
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
      setError(result.message ?? gt`Could not open personal details.`);
      return;
    }
    const { value, ...next } = result.value;
    setBook(next);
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
      setCard("");
    }
  }
  const cards = [...new Set(book?.items.flatMap((item) => item.cards))].sort();
  const active = cards.includes(card) ? card : "";
  const items =
    book?.items.filter(
      (item) =>
        (!active || item.cards.includes(active)) &&
        [item.label, item.purpose, kinds[item.kind], ...item.cards]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase()),
    ) ?? [];
  const editor = (item: DetailSummary | DetailKind) => (
    <Editor
      key={typeof item === "string" ? item : item.id}
      item={item}
      initialCard={active}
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
  if (!allowed && !editing) return <p>{gt`Waiting for access to Accounts on this computer.`}</p>;
  return (
    <>
      <p className="text-sm text-muted-foreground">{gt`Keep a detail once and group it on several cards. Everything starts private on this computer.`}</p>
      {error && (
        <div role="alert" className="flex flex-wrap gap-2 text-sm">
          {error}
          {editing ? (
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
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1">
              <Input
                aria-label={gt`Find a detail`}
                placeholder={gt`Search labels, cards and uses`}
                value={query}
                disabled={!!editing}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              disabled={busy || !!editing}
              aria-expanded={adding}
              onClick={() => {
                setAdding(!adding);
                setShown(undefined);
                setRemoving("");
              }}
            >
              <PlusIcon />
              {gt`Add detail`}
            </Button>
          </div>
          {!!cards.length && (
            <div className="flex flex-wrap gap-1">
              {["", ...cards].map((c) => (
                <Button
                  key={c}
                  size="sm"
                  variant={active === c ? "outline" : "ghost"}
                  disabled={!!editing}
                  aria-pressed={active === c}
                  onClick={() => setCard(c)}
                >
                  <span className="truncate">{c || gt`All cards`}</span>
                </Button>
              ))}
            </div>
          )}
          {adding && (
            <SettingsSection title={gt`What would you like to save?`}>
              <SettingsRow
                title={gt`Choose a type`}
                description={gt`For a website password, use Accounts and link the login to a detail.`}
              >
                <div className="flex flex-wrap gap-2 py-2">
                  {(Object.keys(kinds) as DetailKind[]).map((kind) => (
                    <Button
                      key={kind}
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
          )}
          {typeof editing === "string" && (
            <SettingsSection title={kinds[editing]}>
              <SettingsRow title={gt`New detail`}>{editor(editing)}</SettingsRow>
            </SettingsSection>
          )}
          {!items.length && !adding && !editing && (
            <SettingsSection title={gt`Saved details`} hideTitle>
              <SettingsRow
                title={book.items.length ? gt`No matching details` : gt`No details yet`}
                description={
                  book.items.length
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
                    (id) => profiles.find((p) => p.id === id)?.name ?? gt`Unavailable`,
                  );
                  const linked = item.accounts.map(
                    (id) =>
                      data?.accounts.find((a) => a.accountId === id)?.name ?? gt`Unavailable login`,
                  );
                  return (
                    <SettingsRow
                      key={item.id}
                      title={<span className="wrap-anywhere">{item.label}</span>}
                      description={
                        <span className="wrap-anywhere">
                          {[...item.cards, ...linked, ...profileNames, item.purpose]
                            .filter(Boolean)
                            .join(" · ")}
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
                          <Button
                            variant="outline"
                            size="compact"
                            disabled={busy || !!editing}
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
                            disabled={busy || !!editing}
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
                              {gt`Remove this detail from every card?`}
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
  environmentId,
  busy,
  cancel,
  save,
}: {
  item: DetailSummary | DetailKind;
  initialValue: string;
  initialCard: string;
  environmentId: EnvironmentId;
  busy: boolean;
  cancel: () => void;
  save: (input: Save) => void;
}) {
  const gt = useGT();
  const { data } = useAccounts(environmentId);
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.isScratch);
  const profiles = resolveBrowserProfiles(useClientSettings((s) => s.browserProfiles));
  const prior = typeof item === "string" ? undefined : item;
  const kind = typeof item === "string" ? item : item.kind;
  const [label, setLabel] = useState(prior?.label ?? "");
  const [value, setValue] = useState(initialValue);
  const [cards, setCards] = useState(prior?.cards.join(", ") ?? initialCard);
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
  const groups = [
    ...new Set(
      cards
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  ];
  const single = ["name", "email", "phone"].includes(kind);
  const canSave =
    !!label.trim() &&
    (!!value.trim() || (!!prior && hidden)) &&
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
      <label>
        {gt`Cards (separate with commas)`}
        <Input
          autoComplete="off"
          value={cards}
          placeholder={gt`University, Research`}
          onChange={(e) => setCards(e.target.value)}
        />
      </label>
      <label>
        {gt`When to use this`}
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
          {sharing && (
            <>
              <p>{gt`Agents and scheduled tasks in selected projects can read this value, label, cards and uses. These may appear in chat history. Never share a password here.`}</p>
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
