import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT } from "gt-react";
import { GripIcon, MoreVerticalIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";

import { useFaviconForThreadUrl } from "~/browserFaviconStore";
import { FaviconImage } from "~/components/preview/PreviewFaviconIcon";
import { ScientSymbol } from "~/components/ScientSymbol";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { Label } from "~/components/ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { ScrollArea } from "~/components/ui/scroll-area";
import { profileAddressDomain, profileSignInSites } from "~/scient/accounts/accountsView";
import { useAccounts } from "~/scient/accounts/useAccounts";

import {
  canAddShortcut,
  GMAIL,
  GOOGLE_APPS,
  type HomeSite,
  parseSiteUrl,
  type Shortcut,
  universitySite,
  useBrowserShortcuts,
  useProfileShortcuts,
  visibleShortcuts,
} from "./browserShortcuts";
import { BrowserSuggestionInput, BrowserSuggestions } from "./BrowserSuggestions";

const TILE_CLASS =
  "flex w-full flex-col items-center gap-1.5 rounded-lg p-1.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";
const CIRCLE_CLASS =
  "flex size-11 items-center justify-center overflow-hidden rounded-full border border-border/60";
const TILE_LABEL_CLASS = "w-full truncate text-center text-xs text-muted-foreground";
/** The menu button sits on the tile, so the tile stays lit under it and while its menu is open. */
const SHORTCUT_TILE_CLASS = `${TILE_CLASS} group-hover/row:bg-accent group-has-data-popup-open/row:bg-accent`;
/** Darker than the tile in both themes, whatever the tile beneath it shows. */
const SHORTCUT_MENU_CLASS =
  "absolute end-0.5 top-0.5 flex size-5 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-foreground/10 data-popup-open:text-foreground data-popup-open:opacity-100 group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100";
/** Four rows of apps, and the fade that shows there are more. */
const APPS_HEIGHT_CLASS = "h-[17.75rem]";
const MAX_NAME_LENGTH = 60;

function SiteIcon({
  threadRef,
  site,
  className,
}: {
  threadRef: ScopedThreadRef;
  site: HomeSite;
  className: string;
}) {
  const captured = useFaviconForThreadUrl(threadRef, site.url);
  return (
    <FaviconImage
      sources={[site.icon, captured, `${new URL(site.url).origin}/favicon.ico`]}
      fallback={
        <span aria-hidden className="text-sm font-medium text-neutral-600">
          {site.name.charAt(0).toUpperCase()}
        </span>
      }
      className={className}
    />
  );
}

function GoogleApps({
  threadRef,
  onOpenUrl,
}: {
  threadRef: ScopedThreadRef;
  onOpenUrl: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button size="sm" variant="ghost" />}>
        <GripIcon />
        <T context="Google apps menu">Apps</T>
      </PopoverTrigger>
      <PopoverPopup padding="tight">
        <ScrollArea scrollFade className={APPS_HEIGHT_CLASS}>
          <div className="grid w-64 grid-cols-3 gap-1">
            {GOOGLE_APPS.map((app) => (
              <button
                key={app.name}
                type="button"
                className={TILE_CLASS}
                onClick={() => {
                  setOpen(false);
                  onOpenUrl(app.url);
                }}
              >
                <SiteIcon threadRef={threadRef} site={app} className="size-7 object-contain" />
                <span className={TILE_LABEL_CLASS}>{app.name}</span>
              </button>
            ))}
          </div>
        </ScrollArea>
      </PopoverPopup>
    </Popover>
  );
}

function ShortcutCircle({
  threadRef,
  shortcut,
  editable,
  onOpen,
  onEdit,
  onRemove,
}: {
  threadRef: ScopedThreadRef;
  shortcut: Shortcut;
  editable: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const gt = useGT();
  return (
    <div className="group/row relative w-20">
      <button type="button" className={SHORTCUT_TILE_CLASS} onClick={onOpen}>
        <span className={`${CIRCLE_CLASS} bg-white`}>
          <SiteIcon threadRef={threadRef} site={shortcut} className="size-6 object-contain" />
        </span>
        <span className={TILE_LABEL_CLASS}>{shortcut.name}</span>
      </button>
      {editable ? (
        <Menu>
          <MenuTrigger
            render={
              <button
                type="button"
                className={SHORTCUT_MENU_CLASS}
                aria-label={gt`${{ name: shortcut.name }} options`}
              />
            }
          >
            <MoreVerticalIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuItem onClick={onEdit}>
              <T context="verb, edits the shortcut">Edit</T>
            </MenuItem>
            <MenuItem onClick={onRemove}>
              <T context="verb, removes the shortcut">Remove</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}

/** Adds a shortcut, or edits `shortcut`. */
function ShortcutDialog({
  profileId,
  shortcut,
  onClose,
}: {
  profileId: string;
  shortcut: Shortcut | null;
  onClose: () => void;
}) {
  const gt = useGT();
  const save = useBrowserShortcuts((state) => state.save);
  const [name, setName] = useState(shortcut?.name ?? "");
  const [link, setLink] = useState(shortcut?.url ?? "");
  const [invalid, setInvalid] = useState(false);
  const formId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!parseSiteUrl(link)) {
      setInvalid(true);
      return;
    }
    save(profileId, shortcut, link, name);
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{shortcut ? gt`Edit shortcut` : gt`Add shortcut`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form id={formId} className="grid gap-4" onSubmit={submit}>
            <label className="grid gap-1.5">
              <Label render={<span />}>
                <T context="name of a browser shortcut">Name</T>
              </Label>
              <Input
                autoFocus={shortcut !== null}
                maxLength={MAX_NAME_LENGTH}
                placeholder={gt`Optional`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <div className="grid gap-1.5">
              <label className="grid gap-1.5">
                <Label render={<span />}>
                  <T context="web address of a browser shortcut">Link</T>
                </Label>
                <Input
                  autoFocus={shortcut === null}
                  aria-invalid={invalid}
                  placeholder="example.org"
                  value={link}
                  onChange={(event) => {
                    setLink(event.target.value);
                    setInvalid(false);
                  }}
                />
              </label>
              {invalid ? (
                <p className="text-xs text-destructive-foreground">
                  <T>Enter a web address.</T>
                </p>
              ) : null}
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button type="button" variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId}>
            {shortcut
              ? gt({ context: "saves the browser shortcut" })`Save`
              : gt({ context: "adds the browser shortcut" })`Add`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function HomeSearch({
  threadRef,
  profileId,
  incognito,
  onSearch,
}: {
  threadRef: ScopedThreadRef;
  profileId: string;
  incognito: boolean;
  onSearch: (query: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLFormElement>(null);
  return (
    <div className="flex w-full flex-col items-center gap-7 pt-8">
      <p className="flex items-center gap-1.5 text-xl tracking-tight">
        <ScientSymbol className="size-6" />
        <span>
          <span className="font-semibold">Scient</span>{" "}
          <span className="text-muted-foreground">
            <T context="the Scient Browser product name, after Scient">Browser</T>
          </span>
        </span>
      </p>
      <form
        ref={anchor}
        role="search"
        className="w-full max-w-md"
        onSubmit={(event) => event.preventDefault()}
      >
        <BrowserSuggestions
          threadRef={threadRef}
          profileId={profileId}
          text={query}
          active={!incognito}
          anchor={anchor}
          onTextChange={setQuery}
          onPick={onSearch}
        >
          <InputGroup className="h-11 [--control-radius:9999px]">
            <InputGroupAddon align="inline-start">
              <SearchIcon />
            </InputGroupAddon>
            <BrowserSuggestionInput
              render={
                <InputGroupInput
                  type="search"
                  aria-label={gt`Search or enter an address`}
                  placeholder={gt`Search or enter an address`}
                  spellCheck={false}
                  // The list's hidden field stops the browser submitting this form on Enter.
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    if (query.trim()) onSearch(query);
                  }}
                />
              }
            />
          </InputGroup>
        </BrowserSuggestions>
      </form>
    </div>
  );
}

/** What an empty browser tab offers first: Google's main apps, search and the user's shortcuts. */
export function BrowserHome({
  disabled = false,
  threadRef,
  profileId,
  incognito,
  onOpenUrl,
  onSearch,
}: {
  disabled?: boolean;
  threadRef: ScopedThreadRef;
  profileId: string;
  incognito: boolean;
  onOpenUrl: (url: string) => void;
  onSearch: (query: string) => void;
}) {
  const { data } = useAccounts(threadRef.environmentId);
  const saved = useProfileShortcuts(profileId);
  const university = universitySite(
    profileAddressDomain(data, profileId),
    profileSignInSites(data, profileId),
    saved.visits,
  );
  const onTopRow = university ? [university] : [];
  const remove = useBrowserShortcuts((state) => state.remove);
  const [dialog, setDialog] = useState<{ shortcut: Shortcut | null } | null>(null);
  return (
    <div
      inert={disabled}
      aria-disabled={disabled}
      className="flex flex-col items-center gap-10 pb-6"
    >
      <div className="flex flex-wrap items-center justify-center gap-1">
        {[GMAIL, ...onTopRow].map((site) => (
          <Button key={site.url} size="sm" variant="ghost" onClick={() => onOpenUrl(site.url)}>
            <SiteIcon threadRef={threadRef} site={site} className="size-5 object-contain" />
            {site.name}
          </Button>
        ))}
        <GoogleApps threadRef={threadRef} onOpenUrl={onOpenUrl} />
      </div>
      <HomeSearch
        threadRef={threadRef}
        profileId={profileId}
        incognito={incognito}
        onSearch={onSearch}
      />
      <div className="flex max-w-[calc(5rem*4+0.25rem*3)] flex-wrap justify-center gap-x-1 gap-y-2">
        {visibleShortcuts(saved, onTopRow).map((shortcut) => (
          <ShortcutCircle
            key={shortcut.url}
            threadRef={threadRef}
            shortcut={shortcut}
            editable={!incognito}
            onOpen={() => onOpenUrl(shortcut.url)}
            onEdit={() => setDialog({ shortcut })}
            onRemove={() => remove(profileId, shortcut)}
          />
        ))}
        {!incognito && canAddShortcut(saved.added) ? (
          <div className="w-20">
            <button
              type="button"
              className={TILE_CLASS}
              onClick={() => setDialog({ shortcut: null })}
            >
              <span className={`${CIRCLE_CLASS} bg-muted text-muted-foreground`}>
                <PlusIcon className="size-5" />
              </span>
              <span className={TILE_LABEL_CLASS}>
                <T context="adds a browser shortcut">Add</T>
              </span>
            </button>
          </div>
        ) : null}
      </div>
      {dialog ? (
        <ShortcutDialog
          profileId={profileId}
          shortcut={dialog.shortcut}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
