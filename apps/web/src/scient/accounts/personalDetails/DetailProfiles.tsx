import type { DetailKind, DetailSummary } from "@t3tools/contracts/scient/accounts";
import { useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Input } from "~/components/ui/input";
import { Button } from "~/components/ui/button";
import {
  type Browse,
  inProfile,
  profileName,
  profilePath,
  roleSeparator,
} from "./profileMembership";

export function DetailFilters({
  children,
  kinds,
  items,
  paths,
  view,
  select,
  disabled,
  rename,
  managing,
  setManaging,
}: {
  children: ReactNode;
  kinds: Record<DetailKind, string>;
  items: readonly DetailSummary[];
  paths: readonly string[];
  view: Browse;
  select: (next: Browse) => void;
  disabled: boolean;
  managing: boolean;
  setManaging: (open: boolean) => void;
  rename: (from: string, to: string) => void;
}) {
  const gt = useGT();

  const savedKinds = new Set(items.map((item) => item.kind));
  const active = view.by === "profile" ? view.path : null;
  const root = active ? profileName(active) : active;
  const roles = paths.filter((path) => path !== root && profileName(path) === root);
  function choose(next: Browse) {
    setManaging(false);
    select(next);
  }
  const button = (key: string, title: string, pressed: boolean, next: Browse) => (
    <Button
      key={key}
      size="sm-pill"
      disabled={disabled || managing}
      variant={pressed ? "info-outline" : "ghost-muted"}
      className="max-w-full"
      aria-label={next.by === "type" && next.kind ? gt`Filter by ${{ title }}` : title}
      aria-pressed={pressed}
      onClick={() => choose(next)}
    >
      <span className="truncate">{title}</span>
    </Button>
  );
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          aria-label={gt`Browse personal details`}
          disabled={disabled || managing}
          value={[view.by]}
          onValueChange={([by]) => {
            if (by === "profile") choose({ by, path: null });
            if (by === "type") choose({ by });
          }}
        >
          <Toggle value="type">{gt`By type`}</Toggle>
          <Toggle value="profile">{gt`By profile`}</Toggle>
        </ToggleGroup>
        {children}
        {active && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            aria-expanded={managing}
            onClick={() => setManaging(!managing)}
          >
            {active === root ? gt`Edit profile` : gt`Edit role`}
          </Button>
        )}
      </div>
      <div className="flex min-w-0 flex-wrap gap-1">
        {view.by === "type" ? (
          <>
            {button("all", gt`All types`, !view.kind, { by: "type" })}
            {(Object.keys(kinds) as DetailKind[])
              .filter((kind) => savedKinds.has(kind) || kind === view.kind)
              .map((kind) => button(kind, kinds[kind], view.kind === kind, { by: "type", kind }))}
          </>
        ) : (
          <>
            {button("all", gt`All profiles`, active === null, { by: "profile", path: null })}
            {button("none", gt`Unassigned`, active === "", { by: "profile", path: "" })}
            {[...new Set(paths.map(profileName))].map((name) =>
              button("profile-" + name, name, root === name, { by: "profile", path: name }),
            )}
          </>
        )}
      </div>
      {!!roles.length && root && (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {button("roles", gt`All roles`, active === root, { by: "profile", path: root })}
          {roles.map((path) =>
            button(path, path.slice(root.length + roleSeparator.length), active === path, {
              by: "profile",
              path,
            }),
          )}
        </div>
      )}
      {view.by === "profile" && active === null && (
        <p className="text-xs text-muted-foreground">
          {gt`Choose a profile or create one when adding or editing a detail. Unassigned details work on their own.`}
        </p>
      )}
      {managing && active && (
        <RenameProfile
          key={active}
          name={active}
          disabled={disabled}
          paths={paths}
          affected={items.filter((item) => inProfile(item.cards, active))}
          apply={(to) => rename(active, to)}
          cancel={() => setManaging(false)}
        />
      )}
    </div>
  );
}

function RenameProfile({
  name,
  paths,
  affected,
  disabled,
  apply,
  cancel,
}: {
  name: string;
  paths: readonly string[];
  affected: readonly DetailSummary[];
  disabled: boolean;
  apply: (to: string) => void;
  cancel: () => void;
}) {
  const gt = useGT();
  const root = profileName(name);
  const isRole = root !== name;
  const [value, setValue] = useState(
    isRole ? name.slice(root.length + roleSeparator.length) : name,
  );
  const [remove, setRemove] = useState(false);
  const to = isRole ? profilePath(root, value) : value.trim();
  const valid =
    value.trim() &&
    !value.includes(roleSeparator) &&
    to !== name &&
    !paths.some(
      (path) =>
        inProfile([path], to) ||
        (inProfile([path], name) && to.length + path.length - name.length > 100),
    );
  return (
    <fieldset
      disabled={disabled}
      className="grid min-w-0 gap-3 rounded-xl border border-border/60 bg-card/40 p-4 text-sm [&_label]:grid [&_label]:gap-1.5"
    >
      {remove ? (
        <p className="wrap-anywhere">{gt`Remove ${{ name }} from these details? The details and their access settings stay in place.`}</p>
      ) : (
        <label>
          {isRole ? gt`Role name` : gt`Profile name`}
          <Input
            value={value}
            maxLength={100}
            autoComplete="off"
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
      )}
      <p className="max-h-24 overflow-auto text-xs wrap-anywhere text-muted-foreground">{gt`Applies to ${{ items: affected.map((item) => item.label).join(", ") }}`}</p>
      {affected.some((item) => item.projects.length) && (
        <p>{gt`Agents in projects with access can see changes to profile names and roles.`}</p>
      )}
      {!remove && to !== name && value.trim() && !valid && (
        <p role="alert">{gt`Use a shorter, unique name without a role separator.`}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {remove ? (
          <Button
            variant="destructive"
            size="sm"
            onClick={() => apply("")}
          >{gt`Remove from details`}</Button>
        ) : (
          <Button size="sm" disabled={!valid} onClick={() => apply(to)}>{gt`Rename`}</Button>
        )}
        <Button size="sm" variant="ghost" onClick={cancel}>{gt`Cancel`}</Button>
        {!remove && (
          <Button size="sm" variant="ghost" onClick={() => setRemove(true)}>
            {isRole ? gt`Remove role` : gt`Remove profile`}
          </Button>
        )}
      </div>
    </fieldset>
  );
}

export function ProfileFields({
  paths,
  selected,
  update,
  draft,
  onDraft,
}: {
  paths: readonly string[];
  selected: readonly string[];
  update: (list: readonly string[]) => void;
  draft: { name: string; role: string } | null;
  onDraft: (draft: { name: string; role: string } | null) => void;
}) {
  const gt = useGT();
  const [choosing, setChoosing] = useState(false);
  const path = draft && profilePath(draft.name, draft.role);
  const valid =
    draft?.name.trim() &&
    !draft.name.includes(roleSeparator) &&
    !draft.role.includes(roleSeparator) &&
    path &&
    path.length <= 100 &&
    !selected.includes(path);
  const available = [...new Set(paths.flatMap((path) => [profileName(path), path]))].filter(
    (name) => !selected.includes(name),
  );
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="pb-1.5 font-medium">{gt`Profiles`}</legend>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {!selected.length && <span className="text-muted-foreground">{gt`Unassigned`}</span>}
        {selected.map((name) => (
          <Button
            key={name}
            variant="info-outline"
            className="max-w-full"
            size="sm-pill"
            aria-label={gt`Unlink ${{ name }}`}
            onClick={() => update(selected.filter((n) => n !== name))}
          >
            <span className="truncate">{name}</span>
            <XIcon />
          </Button>
        ))}
        {!draft && selected.length < 32 && (
          <Button
            size="sm"
            variant="ghost-primary"
            aria-expanded={choosing}
            onClick={() => {
              setChoosing(!choosing);
              onDraft(!choosing && !available.length ? { name: "", role: "" } : null);
            }}
          >
            {choosing ? (
              gt`Done`
            ) : (
              <>
                <PlusIcon />
                {gt`Add to profile`}
              </>
            )}
          </Button>
        )}
      </div>
      {choosing && selected.length < 32 && (
        <div className="grid min-w-0 gap-3 rounded-lg bg-muted/50 p-3">
          {!draft && !!available.length && (
            <div className="flex max-h-32 min-w-0 flex-wrap gap-1 overflow-y-auto">
              {available.map((name) => (
                <Button
                  key={name}
                  className="max-w-full"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    update([...selected, name]);
                    onDraft(null);
                  }}
                >
                  <span className="truncate">{name}</span>
                </Button>
              ))}
            </div>
          )}
          {draft ? (
            <>
              <div className="grid min-w-0 gap-2 sm:grid-cols-2">
                <label>
                  {gt`Profile name`}
                  <Input
                    autoComplete="off"
                    value={draft.name}
                    placeholder={gt`University`}
                    maxLength={100}
                    onChange={(event) => onDraft({ ...draft, name: event.target.value })}
                  />
                </label>
                <label>
                  {gt`Role (optional)`}
                  <Input
                    autoComplete="off"
                    value={draft.role}
                    placeholder={gt`Teaching`}
                    maxLength={100}
                    onChange={(event) => onDraft({ ...draft, role: event.target.value })}
                  />
                </label>
              </div>
              {path && !valid && (
                <p className="text-xs text-muted-foreground">{gt`Choose a profile and role that fit in 100 characters and aren’t already linked.`}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!valid}
                  onClick={() => {
                    if (valid && path) {
                      update([...selected, path]);
                      onDraft(null);
                      setChoosing(false);
                    }
                  }}
                >{gt`Add profile`}</Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    onDraft(null);
                    setChoosing(false);
                  }}
                >{gt`Cancel profile`}</Button>
              </div>
            </>
          ) : (
            <div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onDraft({ name: "", role: "" })}
              >{gt`New profile or role`}</Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{gt`Profiles group this detail. Link a browser profile separately for website suggestions.`}</p>
        </div>
      )}
    </fieldset>
  );
}

export function AddExisting({
  items,
  profile,
  kinds,
  add,
  busy,
}: {
  items: readonly DetailSummary[];
  profile: string;
  kinds: Record<DetailKind, string>;
  add: (item: DetailSummary) => void;
  busy: boolean;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const available = items.filter(
    (item) => item.cards.length < 32 && !inProfile(item.cards, profile),
  );
  if (!available.length) return null;
  const filter = query.trim().toLowerCase();
  const shown = available.filter((item) =>
    [item.label, kinds[item.kind], ...item.cards, item.purpose].some((text) =>
      text.toLowerCase().includes(filter),
    ),
  );
  return (
    <fieldset
      disabled={busy}
      className="grid min-w-0 gap-3 rounded-xl border border-border/60 bg-card/40 p-4 text-sm [&_label]:grid [&_label]:gap-2 [&_label]:font-medium"
    >
      <label>
        {gt`Add a saved detail to ${{ profile }}`}
        <Input
          autoComplete="off"
          type="search"
          placeholder={gt`Search saved details`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <p className="text-xs text-muted-foreground">{gt`The same value is used everywhere. Agents with access to this detail can see the new profile.`}</p>
      <div className="max-h-56 divide-y overflow-y-auto">
        {!shown.length && <p className="p-2 text-muted-foreground">{gt`No matches`}</p>}
        {shown.map((item) => (
          <div key={item.id} className="flex min-w-0 items-center justify-between gap-2 py-2">
            <span className="min-w-0 wrap-anywhere">
              {item.label}
              <span className="block text-xs text-muted-foreground">
                {[
                  kinds[item.kind],
                  ...item.cards,
                  item.purpose,
                  item.projects.length ? gt`Selected projects` : gt`Private`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-label={gt`Add ${{ name: item.label }} to ${{ profile }}`}
              onClick={() => add(item)}
            >{gt`Add`}</Button>
          </div>
        ))}
      </div>
    </fieldset>
  );
}
