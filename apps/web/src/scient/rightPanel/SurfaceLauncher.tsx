import { useAtomValue } from "@effect/atom-react";
import type { BrowserProfile } from "@t3tools/contracts/browserProfile";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { KeybindingCommand, ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import {
  ChevronDown,
  FileDiff,
  FileText,
  Globe,
  HatGlasses,
  Ellipsis,
  LayoutGrid,
  Plus,
  Sigma,
  Smartphone,
  TerminalSquare,
  MessagesSquareIcon,
  type LucideIcon,
} from "lucide-react";
import { T, useGT, Var } from "gt-react";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";

import { useBrowserDefaults } from "~/browser/browserDefaults";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { shortcutLabelForCommand } from "~/keybindings";
import { cn } from "~/lib/utils";
import type { NewDocumentFormat } from "~/scient/documents/documentTemplates";
import {
  NEW_DOCUMENT_FORMATS,
  NewDocumentMenuItems,
  type NewDocumentChoice,
} from "~/scient/documents/NewDocumentMenuItems";
import { primaryServerKeybindingsAtom } from "~/state/server";

import { ProfilePicture } from "../accounts/ProfilePicture";
import { useAccounts } from "../accounts/useAccounts";
import { CollectionMenuItems } from "../sidebar/CollectionMenuItems";
import { ScientFilesIcon } from "./ScientRightPanelSurfaceIcon";

/** What the side panel can open, and whether each is possible in this thread. */
export interface ScientSurfaceLauncherProps {
  readonly environmentId: EnvironmentId | null;
  /** Called after a choice opens something; the New tab closes itself here. */
  readonly onPicked?: () => void;
  readonly onAddFiles: () => void;
  readonly onAddSideChat?: (() => void) | undefined;
  readonly sideChatAvailable?: boolean | undefined;
  readonly sideChatDisabledReason?: string | null | undefined;
  readonly onAddBrowser: () => void;
  readonly onAddBrowserInProfile: (profileId: string) => void;
  readonly onAddDocuments?: ((format: NewDocumentChoice) => void) | undefined;
  readonly onAddSources: () => void;
  readonly onAddPodcast?: (() => void) | undefined;
  readonly onAddRecordings?: (() => void) | undefined;
  readonly onAddCompute: () => void;
  readonly onAddTerminal: () => void;
  readonly onAddDiff: () => void;
  readonly onAddPullRequest: () => void;
  readonly onAddPullRequests: () => void;
  readonly onAddDevice: () => void;
  readonly filesAvailable: boolean;
  readonly browserAvailable: boolean;
  readonly documentsAvailable?: boolean | undefined;
  readonly sourcesAvailable: boolean;
  readonly computeAvailable: boolean;
  readonly terminalAvailable: boolean;
  readonly diffAvailable: boolean;
  readonly pullRequestAvailable: boolean;
  readonly pullRequestsAvailable: boolean;
  readonly deviceAvailable: boolean;
}

interface LauncherEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon | ((props: { className?: string }) => ReactNode);
  /** Opens it while this page shows, without a modifier. */
  readonly shortcut: string;
  readonly available: boolean;
  readonly unavailableHint: string;
  readonly onClick: () => void;
  /** An app-wide shortcut that opens the same thing, shown with its modifiers. */
  readonly command?: KeybindingCommand;
  /** What a click opens, and a menu to pick another for this time. */
  readonly choice?: ReactNode;
}

/** Read the active environment's pictures only while the menu is mounted. */
function BrowserChoices({
  profiles,
  environmentId,
  onChoose,
}: {
  readonly profiles: readonly BrowserProfile[];
  readonly environmentId: EnvironmentId | null;
  readonly onChoose: (id: string) => void;
}) {
  const { data } = useAccounts(environmentId);
  const records = new Map(data?.profiles.map((record) => [record.profileId, record]));
  return profiles.map((profile) => {
    const record = records.get(profile.id);
    return (
      <MenuItem key={profile.id} onClick={() => onChoose(profile.id)} className="max-w-56">
        <span
          className="grid size-5 shrink-0 place-items-center overflow-hidden rounded-full"
          aria-hidden
        >
          {profile.kind === "incognito" ? (
            <HatGlasses className="size-4 text-muted-foreground" />
          ) : (
            <ProfilePicture
              size="sm"
              id={profile.id}
              name={profile.name}
              picture={record?.picture}
              color={record?.color}
              browser={record?.source?.browser}
            />
          )}
        </span>
        <span className="min-w-0 truncate" dir="auto">
          {profile.name}
        </span>
      </MenuItem>
    );
  });
}

const DOCUMENT_FORMAT_STORAGE_KEY = "scient.launcher.documentFormat";

function readDocumentFormat(): NewDocumentFormat {
  return localStorage.getItem(DOCUMENT_FORMAT_STORAGE_KEY) === "latex" ? "latex" : "markdown";
}

const choiceTriggerProps = { openOnHover: true, delay: 80, closeDelay: 150 } as const;
const choicePopupProps = {
  align: "end",
  side: "bottom",
  sideOffset: 6,
  className: "min-w-40",
} as const;

/** A small button inside a card: names what a click opens, and lists the others. */
function CardChoice(props: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly children: ReactNode;
}) {
  return (
    <Menu>
      <MenuTrigger
        {...choiceTriggerProps}
        render={
          <button
            type="button"
            aria-label={props.ariaLabel}
            className="inline-flex h-6 cursor-pointer items-center gap-0.5 rounded-md border border-border/70 bg-card ps-1.5 pe-1 font-normal text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[popup-open]:bg-accent/50 data-[popup-open]:text-foreground"
          />
        }
      >
        <span className="max-w-28 truncate">{props.label}</span>
        <ChevronDown aria-hidden className="size-3 opacity-70" />
      </MenuTrigger>
      <MenuPopup {...choicePopupProps}>{props.children}</MenuPopup>
    </Menu>
  );
}

// Open popups own the keyboard; a letter typed into them must not open a surface.
const SHORTCUT_BLOCKING_LAYERS = [
  "dialog-popup",
  "alert-dialog-popup",
  "command-dialog-popup",
  "menu-popup",
  "select-popup",
  "popover-popup",
  "combobox-popup",
  "autocomplete-popup",
]
  .map((slot) => `[data-slot="${slot}"]:is([data-open],[data-ending-style])`)
  .join(",");

function focusOnMount(node: HTMLDivElement | null) {
  node?.focus();
}

/** The entry a plain letter opens; any modifier leaves the key to the app. */
function entryForKey(entries: readonly LauncherEntry[], event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  return entries.find((entry) => entry.available && entry.shortcut.toLowerCase() === key) ?? null;
}

function targetsTypingContext(target: Element) {
  return (
    target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !==
    null
  );
}

/**
 * The page the side panel shows when nothing is open in it: one card per
 * surface, the everyday ones first and the rest behind More.
 */
export function ScientSurfaceLauncher(props: ScientSurfaceLauncherProps) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const collectionsTriggerId = useId();
  const collectionsAnchor = useRef<HTMLSpanElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const pick =
    <Args extends unknown[]>(open: (...args: Args) => void) =>
    (...args: Args) => {
      open(...args);
      props.onPicked?.();
    };
  const browserDefaults = useBrowserDefaults();
  const defaultProfile =
    browserDefaults.profiles.find((profile) => profile.id === browserDefaults.profileId) ??
    browserDefaults.profiles[0];
  // The format a click creates follows the last one picked.
  const [documentFormat, setDocumentFormat] = useState(readDocumentFormat);
  const createDocument = (format: NewDocumentChoice) => {
    if (format !== "notebook") {
      localStorage.setItem(DOCUMENT_FORMAT_STORAGE_KEY, format);
      setDocumentFormat(format);
    }
    props.onAddDocuments?.(format);
    props.onPicked?.();
  };

  const main: readonly LauncherEntry[] = [
    ...(props.onAddSideChat
      ? [
          {
            id: "side-chat",
            label: gt`Side chat`,
            icon: MessagesSquareIcon,
            // S opens Collections here.
            shortcut: "A",
            available: props.sideChatAvailable !== false,
            unavailableHint: props.sideChatDisabledReason ?? gt`Available in a server thread.`,
            onClick: pick(props.onAddSideChat),
          },
        ]
      : []),
    {
      id: "files",
      label: gt({ context: "side panel tool" })`Files`,
      icon: ScientFilesIcon,
      shortcut: "F",
      available: props.filesAvailable,
      unavailableHint: gt`Available when a project is open.`,
      onClick: pick(props.onAddFiles),
    },
    {
      id: "browser",
      label: gt({ context: "side panel tool" })`Browser`,
      icon: Globe,
      shortcut: "B",
      available: props.browserAvailable,
      unavailableHint: gt`Only available in the desktop app.`,
      onClick: pick(props.onAddBrowser),
      command: "preview.toggle",
      choice:
        browserDefaults.profiles.length > 1 ? (
          <CardChoice
            label={defaultProfile?.name ?? gt({ context: "the default browser profile" })`Default`}
            ariaLabel={gt`Open browser in a profile`}
          >
            <BrowserChoices
              profiles={browserDefaults.profiles}
              environmentId={props.environmentId}
              onChoose={pick(props.onAddBrowserInProfile)}
            />
          </CardChoice>
        ) : undefined,
    },
    {
      id: "documents",
      label: gt({ context: "side panel tool: new document" })`Document`,
      icon: FileText,
      shortcut: "W",
      available: props.documentsAvailable === true && props.onAddDocuments !== undefined,
      unavailableHint: gt`Open a project to create documents.`,
      onClick: () => createDocument(documentFormat),
      choice: (
        <CardChoice
          label={NEW_DOCUMENT_FORMATS[documentFormat].label}
          ariaLabel={gt`Choose the document format`}
        >
          <NewDocumentMenuItems onChoose={createDocument} />
        </CardChoice>
      ),
    },
    {
      id: "collections",
      label: gt`Collections`,
      icon: LayoutGrid,
      shortcut: "S",
      available: props.sourcesAvailable || Boolean(props.onAddPodcast || props.onAddRecordings),
      unavailableHint: gt`Available inside a project.`,
      onClick: () => document.getElementById(collectionsTriggerId)?.click(),
    },
    {
      id: "compute",
      label: gt`Scientific computing`,
      icon: Sigma,
      shortcut: "C",
      available: props.computeAvailable,
      unavailableHint: gt`Available inside a project.`,
      onClick: pick(props.onAddCompute),
    },
    {
      id: "diff",
      label: gt({ context: "side panel tool: code changes" })`Diff`,
      icon: FileDiff,
      shortcut: "D",
      available: props.diffAvailable,
      unavailableHint: gt`Available for Git repositories.`,
      onClick: pick(props.onAddDiff),
      command: "diff.toggle",
    },
    {
      id: "terminal",
      label: gt({ context: "side panel tool" })`Terminal`,
      icon: TerminalSquare,
      shortcut: "T",
      available: props.terminalAvailable,
      unavailableHint: gt`Available when a project is open.`,
      onClick: pick(props.onAddTerminal),
    },
  ];
  const more: readonly LauncherEntry[] = [
    {
      id: "pull-request",
      label: gt`Pull request`,
      icon: PullRequestGlyph.pullRequest,
      shortcut: "P",
      available: props.pullRequestAvailable,
      unavailableHint: gt`No pull request on this branch yet.`,
      onClick: pick(props.onAddPullRequest),
    },
    {
      id: "pull-requests",
      label: gt`Linked items`,
      icon: PullRequestGlyph.link,
      shortcut: "L",
      available: props.pullRequestsAvailable,
      unavailableHint: gt`No linked pull requests available.`,
      onClick: pick(props.onAddPullRequests),
    },
    {
      id: "device",
      label: gt({ context: "side panel tool: phone simulator" })`Device`,
      icon: Smartphone,
      shortcut: "M",
      available: props.deviceAvailable,
      unavailableHint: gt`Available from a thread.`,
      onClick: pick(props.onAddDevice),
    },
  ];

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const entry = entryForKey([...main, ...more], event);
    if (!entry) return;
    if (document.querySelector(SHORTCUT_BLOCKING_LAYERS)) return;
    const target = event.composedPath()[0] ?? event.target;
    if (target instanceof Element && targetsTypingContext(target)) return;
    event.preventDefault();
    event.stopPropagation();
    entry.onClick();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The launcher's card shortcuts listen while it is shown.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, []);

  const card = (entry: LauncherEntry) => {
    const globalShortcut = entry.command
      ? shortcutLabelForCommand(keybindings, entry.command)
      : null;
    const cardButton = (
      <button
        type="button"
        aria-label={entry.label}
        className="absolute inset-0 cursor-pointer rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={entry.id === "collections" ? undefined : entry.onClick}
      />
    );
    // The card's own button lies under its content, so the small controls on
    // it stay separate buttons rather than buttons inside a button.
    return (
      <div
        key={entry.id}
        className={cn(
          "group relative flex h-14 w-full items-center gap-3 rounded-lg border border-border/60 bg-card px-3 text-[15px] text-card-foreground transition-colors",
          entry.available ? "hover:border-border hover:bg-accent/40" : "opacity-50",
        )}
      >
        {entry.available ? (
          entry.id === "collections" ? (
            <Menu>
              <MenuTrigger {...choiceTriggerProps} id={collectionsTriggerId} render={cardButton} />
              <MenuPopup {...choicePopupProps} anchor={collectionsAnchor}>
                <CollectionMenuItems
                  onLibrary={props.sourcesAvailable ? pick(props.onAddSources) : undefined}
                  onPodcasts={props.onAddPodcast ? pick(props.onAddPodcast) : undefined}
                  onSessions={props.onAddRecordings ? pick(props.onAddRecordings) : undefined}
                />
              </MenuPopup>
            </Menu>
          ) : (
            cardButton
          )
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <div
                  role="button"
                  tabIndex={0}
                  aria-disabled="true"
                  aria-label={entry.label}
                  className="absolute inset-0 cursor-default rounded-lg"
                />
              }
            />
            <TooltipPopup>{entry.unavailableHint}</TooltipPopup>
          </Tooltip>
        )}
        <span className="pointer-events-none grid size-8 shrink-0 place-items-center rounded-md border border-border/70 bg-muted/50 text-[color-mix(in_srgb,var(--sidebar-icon-color)_70%,var(--card-foreground))] transition-colors group-hover:text-foreground [&_svg]:[stroke-width:1.75]">
          <entry.icon className="size-4" />
        </span>
        <span className="pointer-events-none min-w-0 flex-1 truncate">{entry.label}</span>
        <div
          className={cn(
            "relative flex shrink-0 items-center gap-2",
            entry.id === "collections" && "pointer-events-none",
          )}
        >
          {entry.id === "collections" && (
            <span ref={collectionsAnchor} className="inline-flex h-6 items-center">
              <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
            </span>
          )}
          {entry.available ? entry.choice : null}
          {entry.available && globalShortcut ? (
            <Tooltip>
              <TooltipTrigger render={<span className="inline-flex" />}>
                <Kbd>{globalShortcut}</Kbd>
              </TooltipTrigger>
              <TooltipPopup>
                <T>From anywhere</T>
              </TooltipPopup>
            </Tooltip>
          ) : null}
          <Tooltip>
            <TooltipTrigger render={<span className="inline-flex" />}>
              <Kbd>{entry.shortcut}</Kbd>
            </TooltipTrigger>
            <TooltipPopup>
              <T>
                Press <Var>{entry.shortcut}</Var> to open
              </T>
            </TooltipPopup>
          </Tooltip>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={focusOnMount}
      tabIndex={-1}
      aria-label={gt`Open in side panel`}
      data-scient-launcher
      className="scient-reading-ui scrollbar-gutter-both @container/launcher flex min-h-0 flex-1 flex-col overflow-y-auto bg-sidebar px-4 pt-12 pb-6 outline-none"
    >
      {/* Lowers the list in a tall panel; a short panel gives this room up before it scrolls. */}
      <div aria-hidden className="basis-16" />
      <div className="mx-auto w-full max-w-3xl">
        <h2 className="mb-3 px-1 font-medium text-foreground text-sm">
          <T>Tools</T>
        </h2>
        <div className="grid gap-2 @[36rem]/launcher:grid-cols-2">
          {main.map(card)}
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
            className="group flex h-14 w-full cursor-pointer items-center gap-3 rounded-lg border border-border/60 bg-card px-3 text-start text-[15px] text-card-foreground transition-colors hover:border-border hover:bg-accent/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border/70 bg-muted/50 text-[color-mix(in_srgb,var(--sidebar-icon-color)_70%,var(--card-foreground))] transition-colors group-hover:text-foreground [&_svg]:[stroke-width:1.75]">
              <Ellipsis className="size-4" />
            </span>
            <span className="min-w-0 flex-1 truncate">
              <T context="more side panel tools">More</T>
            </span>
            <ChevronDown
              className={cn(
                "size-4 text-muted-foreground transition-transform",
                moreOpen && "rotate-180",
              )}
            />
          </button>
          {moreOpen ? more.map(card) : null}
        </div>
      </div>
    </div>
  );
}

/** The tab bar's "+": opens the launcher as a tab. */
export function ScientNewTabButton(props: {
  readonly onClick: () => void;
  readonly keybindings: ResolvedKeybindingsConfig;
}) {
  const gt = useGT();
  const shortcut = shortcutLabelForCommand(props.keybindings, "rightPanel.new");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={gt`New tab`}
            className="shrink-0 self-center"
            size="icon-sm"
            variant="ghost-muted"
            onClick={props.onClick}
          />
        }
      >
        <Plus className="size-3.75" />
      </TooltipTrigger>
      <TooltipPopup>
        <T>New tab</T>
        {shortcut ? <Kbd className="ms-2">{shortcut}</Kbd> : null}
      </TooltipPopup>
    </Tooltip>
  );
}
