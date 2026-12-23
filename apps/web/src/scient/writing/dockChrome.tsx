import { useStableCallback } from "~/hooks/useStableCallback";
import { useEffectEvent } from "react";

import { T, useGT } from "gt-react";
import { ChevronDown, ChevronUp, Ellipsis } from "lucide-react";
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioItem,
  MenuCheckboxItem,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "~/components/ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { observeResize } from "~/lib/observeResize";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";

import type { ShortcutPresentation } from "../keyboard/presentation";
import "./dockChrome.css";
import { runMenuCommand } from "./menuCommand";

/**
 * Layout of a dock control. Hover, focus, pressed, and disabled visuals are
 * owned by the `.scient-markdown-command-button` stylesheet rules so every
 * button reads identically; only the explicit active state is added here.
 */
export function dockButtonClass(active?: boolean): string {
  return cn(
    "scient-markdown-command-button inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md transition-colors",
    active && "bg-accent text-accent-foreground",
  );
}

export function DockTooltipContent(props: {
  readonly label: string;
  readonly shortcut?: ShortcutPresentation | undefined;
}) {
  return (
    <span className="flex items-center gap-3 whitespace-nowrap">
      <span>{props.label}</span>
      {props.shortcut ? (
        <kbd
          aria-hidden="true"
          className="shrink-0 font-medium font-sans text-[11px] text-secondary-label tracking-widest"
          dir="ltr"
        >
          {props.shortcut.display}
        </kbd>
      ) : null}
    </span>
  );
}

/** An icon-only dock command button with a tooltip. */
export function DockButton(props: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly preserveIconWeight?: boolean | undefined;
  readonly shortcut?: ShortcutPresentation | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={dockButtonClass(props.active)}
            aria-label={props.label}
            aria-keyshortcuts={props.disabled ? undefined : props.shortcut?.ariaKeyShortcuts}
            {...(props.active === undefined ? {} : { "aria-pressed": props.active })}
            {...(props.preserveIconWeight ? { "data-preserve-icon-weight": "true" } : {})}
            disabled={props.disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.currentTarget.dispatchEvent(
                new CustomEvent("scient-writing-restore-selection", { bubbles: true }),
              );
              props.onClick();
            }}
          >
            {props.icon}
          </button>
        }
      />
      <TooltipPopup side="top">
        <DockTooltipContent label={props.label} shortcut={props.shortcut} />
      </TooltipPopup>
    </Tooltip>
  );
}

const DockCommandContext = createContext<((action: () => void) => void) | null>(null);

/** Notes a command that kept its menu open, with how to give the editor focus back on Escape. */
const DockKeptOpenContext = createContext<
  ((restoreFocus: (() => void) | undefined) => void) | null
>(null);

/** Options of an item whose menu stays open after a click (Formatting). */
type KeepOpenProps = {
  /** The menu stays open and the command runs at once; it must leave focus in the menu. */
  readonly keepOpen?: boolean | undefined;
  /** Called when Escape then closes the menu, for an editor that does not take focus back itself. */
  readonly restoreFocus?: (() => void) | undefined;
};

function useMenuClick(
  onClick: (() => void) | undefined,
  { keepOpen, restoreFocus }: KeepOpenProps,
) {
  const queue = useContext(DockCommandContext);
  const keptOpen = useContext(DockKeptOpenContext);
  return () => {
    if (!onClick) return;
    if (keepOpen) {
      keptOpen?.(restoreFocus);
      onClick();
    } else if (queue) queue(onClick);
    else onClick();
  };
}

// An editing command runs in the task that chose it, after its menu has closed,
// so the place it opens has focus before the next key arrives.
export function DockCommandItem({
  onClick,
  keepOpen = false,
  restoreFocus,
  ...props
}: Omit<ComponentProps<typeof MenuItem>, "onClick" | "closeOnClick"> &
  KeepOpenProps & {
    readonly onClick?: () => void;
  }) {
  const click = useMenuClick(onClick, { keepOpen, restoreFocus });
  return <MenuItem {...props} closeOnClick={!keepOpen} onClick={click} />;
}

export function DockCommandRadioItem({
  onClick,
  ...props
}: Omit<ComponentProps<typeof MenuRadioItem>, "onClick" | "closeOnClick"> & {
  readonly onClick: () => void;
}) {
  const click = useMenuClick(onClick, {});
  return <MenuRadioItem {...props} closeOnClick onClick={click} />;
}

/** Formatting toggles defer execution until the whole menu releases focus, unless `keepOpen`. */
export function DockCommandCheckboxItem({
  onClick,
  keepOpen = false,
  restoreFocus,
  ...props
}: Omit<ComponentProps<typeof MenuCheckboxItem>, "onClick" | "closeOnClick" | "onCheckedChange"> &
  KeepOpenProps & {
    readonly onClick: () => void;
  }) {
  const click = useMenuClick(onClick, { keepOpen, restoreFocus });
  return (
    <MenuCheckboxItem variant="icon-slot" {...props} closeOnClick={!keepOpen} onClick={click} />
  );
}

/** Triggers of open menus outside the menu that `ownerId` names and its popups. */
function otherOpenMenus(ownerDocument: Document, ownerId: string): Element[] {
  return Array.from(
    ownerDocument.querySelectorAll('[aria-haspopup="menu"][aria-expanded="true"]'),
  ).filter(
    (trigger) =>
      trigger.id !== ownerId &&
      !trigger.closest(`[data-writing-menu-owner="${CSS.escape(ownerId)}"]`),
  );
}

/** A dock dropdown trigger with a tooltip and consistent popup framing. */
export function DockMenu(props: {
  readonly label: string;
  readonly commandScope?: string | undefined;
  readonly disabled?: boolean;
  readonly icon: ReactNode;
  readonly active?: boolean | undefined;
  readonly chevron?: boolean;
  readonly side?: "top" | "bottom";
  readonly align?: "start" | "end";
  readonly popupClassName?: string;
  readonly groupLabel?: string;
  readonly children: ReactNode;
}) {
  const ownerId = useId();
  const { document: ownerDocument } = useOwnerWindow();
  const [open, setOpen] = useState(false);
  const Chevron = (props.side === "top") !== open ? ChevronUp : ChevronDown;
  const closedByCommand = useRef(false);
  const closedByEscape = useRef(false);
  const openBeforeThisMenu = useRef<ReadonlySet<Element>>(new Set());
  const cancelled = useRef(false);
  const runCommand = useStableCallback((action: () => void) => {
    closedByCommand.current = true;
    runMenuCommand(ownerDocument.getElementById(ownerId), () => setOpen(false), action);
  });
  // After a command that kept the menu open, Escape gives the editor its focus back.
  const escapeFocus = useRef<(() => void) | null>(null);
  const focusOnEscape = useRef<(() => void) | null>(null);
  const noteKeptOpen = useStableCallback((restoreFocus: (() => void) | undefined) => {
    escapeFocus.current = restoreFocus ?? null;
  });
  return (
    <DockCommandContext value={runCommand}>
      <DockKeptOpenContext value={noteKeptOpen}>
        <Menu
          open={open}
          onOpenChangeComplete={(open) => {
            // Kept until the next opening: the popup reads finalFocus after this call.
            if (closedByEscape.current) return;
            if (!open && focusOnEscape.current) {
              cancelled.current = false;
              focusOnEscape.current();
              return;
            }
            if (open || !cancelled.current) return;
            cancelled.current = false;
            ownerDocument.getElementById(ownerId)?.dispatchEvent(
              new CustomEvent("scient-writing-restore-selection", {
                bubbles: true,
                detail: "focus",
              }),
            );
          }}
          onOpenChange={(open, details) => {
            if (open) escapeFocus.current = null;
            focusOnEscape.current =
              !open && details.reason === "escape-key" ? escapeFocus.current : null;
            if (open) {
              closedByCommand.current = false;
              openBeforeThisMenu.current = new Set(otherOpenMenus(ownerDocument, ownerId));
            } else if (details.reason === "item-press") closedByCommand.current = true;
            cancelled.current = !open && details.reason === "escape-key";
            closedByEscape.current =
              cancelled.current &&
              Boolean(
                ownerDocument.getElementById(ownerId)?.closest(".scient-latex-visual-workspace"),
              );
            setOpen(open);
            if (closedByEscape.current) {
              cancelled.current = false;
              if (focusOnEscape.current) focusOnEscape.current();
              else
                ownerDocument.getElementById(ownerId)?.dispatchEvent(
                  new CustomEvent("scient-writing-restore-selection", {
                    bubbles: true,
                    detail: "focus",
                  }),
                );
            }
          }}
        >
          <Tooltip>
            <TooltipTrigger
              id={ownerId}
              render={
                <MenuTrigger
                  id={ownerId}
                  disabled={props.disabled}
                  render={
                    <button
                      type="button"
                      className={dockButtonClass(props.active)}
                      aria-label={props.label}
                    >
                      {props.icon ?? props.label}
                      {(props.chevron ?? true) ? (
                        <Chevron className="size-3 shrink-0 opacity-60" />
                      ) : null}
                    </button>
                  }
                />
              }
            />
            <TooltipPopup side="top">{props.label}</TooltipPopup>
          </Tooltip>
          <MenuPopup
            side={props.side ?? "bottom"}
            align={props.align ?? "start"}
            className={cn("w-44", props.popupClassName)}
            data-keybinding-capture=""
            data-dock-command-scope={props.commandScope}
            data-writing-menu-owner={ownerId}
            // Commands own focus. LaTeX Escape has already restored the editing
            // surface in the key handler. A menu opened by the closing press keeps
            // focus (Base UI skips that check for a function, and taking focus back
            // closed it). Other dismissals use the trigger.
            finalFocus={() =>
              !closedByCommand.current &&
              !closedByEscape.current &&
              !focusOnEscape.current &&
              !otherOpenMenus(ownerDocument, ownerId).some(
                (trigger) => !openBeforeThisMenu.current.has(trigger),
              )
            }
          >
            {props.groupLabel ? (
              <MenuGroup>
                <MenuGroupLabel>{props.groupLabel}</MenuGroupLabel>
                {props.children}
              </MenuGroup>
            ) : (
              props.children
            )}
          </MenuPopup>
        </Menu>
      </DockKeptOpenContext>
    </DockCommandContext>
  );
}

/**
 * Icon + label row for `MenuCheckboxItem` content. The checkbox item lays its
 * children out on a two-column grid, so inline icon + text must be grouped
 * into one flex cell to sit on a single row.
 */
export function MenuRow(props: {
  readonly icon?: ReactNode;
  readonly label: string;
  readonly shortcut?: ShortcutPresentation | undefined;
}) {
  return (
    // The icon takes the same room as an icon placed directly in a menu item.
    <span className="flex w-full items-center gap-2 [&>svg]:-mx-0.5">
      {props.icon}
      {props.label}
      {props.shortcut ? (
        <MenuShortcut aria-hidden="true" dir="ltr">
          {props.shortcut.display}
        </MenuShortcut>
      ) : null}
    </span>
  );
}

/** Vertical separator between dock control groups; sized by the stylesheet. */
export function DockDivider() {
  return <span className="scient-markdown-command-divider shrink-0" />;
}

/**
 * Bias unmeasured widths low: visible groups get corrected after paint, but an overestimate can
 * hide a group permanently before it can be measured.
 */
export interface DockGroup {
  readonly id: string;
  readonly priority: number;
  readonly estimatedWidth: number;
  readonly pinned?: boolean | undefined;
  readonly bar: ReactNode;
  readonly alwaysInOverflow?: boolean;
  readonly overflowLabel?: string;
  readonly overflow?: ReactNode;
}

export interface DockGroupMeasurement {
  readonly id: string;
  readonly priority: number;
  readonly width: number;
  readonly pinned?: boolean | undefined;
}

/**
 * Pure overflow decision: hides the lowest-priority unpinned groups until
 * the remaining groups plus the reserved trailing cluster fit the available
 * width. Being a pure function of measured widths it cannot oscillate; the
 * same inputs always yield the same hidden set.
 */
export function collapseDockGroups(args: {
  readonly availableWidth: number;
  readonly reservedWidth: number;
  readonly groups: readonly DockGroupMeasurement[];
}): ReadonlySet<string> {
  const edgeSlack = 6;
  const collapsible = args.groups
    .filter((group) => group.pinned !== true)
    .sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1));
  let used = args.groups.reduce((total, group) => total + group.width, args.reservedWidth);
  const hidden = new Set<string>();
  for (const group of collapsible) {
    if (used <= args.availableWidth - edgeSlack) break;
    hidden.add(group.id);
    used -= group.width;
  }
  return hidden;
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((value) => b.has(value));
}

const EMPTY_GROUP_SET: ReadonlySet<string> = new Set();

/**
 * Pinned controls never collapse; scroll horizontally if they alone exceed the width. Keep bar
 * height fixed so toggling overflow never shifts the document.
 */
export function DockOverflowRow(props: {
  readonly label: string;
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  /** Writing surfaces can move every group, pinned ones included, into overflow. */
  readonly fixed?: boolean;
  /** Hide marked button labels before moving groups into More. */
  readonly compactLabels?: boolean;
  readonly commandScope?: string | undefined;
  readonly groups: readonly DockGroup[];
  /** Items that live in the overflow menu even when nothing is hidden. */
  readonly overflowItems?: ReactNode;
  readonly overflowButtonLabel?: string;
  readonly overflowButtonIcon?: ReactNode;
  readonly overflowPosition?: "end" | "after-groups";
  /**
   * Where popups the keyboard opens from the row are anchored. They stay mounted while the row
   * is hidden or a group is in More, so such a popup never shows or holds the row open.
   */
  readonly anchors?: ReactNode;
}) {
  const gt = useGT();
  const dockRef = useRef<HTMLDivElement>(null);
  const widthsRef = useRef(new Map<string, number>());
  const compactWidthsRef = useRef(new Map<string, number>());
  const fixedRef = useRef(props.fixed);
  const groupsRef = useRef(props.groups);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps fixed and groups refs holding the latest props
  useLayoutEffect(() => {
    fixedRef.current = props.fixed;
    groupsRef.current = props.groups;
  });
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(EMPTY_GROUP_SET);
  const layoutKey = props.groups
    .map(
      (group) =>
        `${group.id}:${group.priority}:${group.pinned === true ? "pinned" : "flow"}:${group.estimatedWidth}`,
    )
    .join("|");
  const visible = props.groups.filter((group) => !hiddenIds.has(group.id));
  const overflowGroups = props.groups.filter(
    (group) =>
      group.overflow !== undefined && (group.alwaysInOverflow === true || hiddenIds.has(group.id)),
  );
  const visibleLayoutKey = visible.map((group) => group.id).join("|");
  const showOverflowMenu = props.overflowItems !== undefined || overflowGroups.length > 0;

  const recompute = useStableCallback(() => {
    const dock = dockRef.current;
    // clientWidth is 0 without a layout engine (tests, hidden panes): show all.
    if (!dock || dock.clientWidth === 0) return;
    // Measure the full labels first, including widths cached for hidden groups.
    dock.removeAttribute("data-dock-compact-labels");
    for (const element of dock.querySelectorAll("[data-dock-group]")) {
      const id = element.getAttribute("data-dock-group");
      if (id !== null && element instanceof HTMLElement) {
        widthsRef.current.set(id, element.offsetWidth);
      }
    }
    const reservedWidth = Array.from(
      dock.querySelectorAll<HTMLElement>("[data-dock-reserved]"),
    ).reduce((total, element) => total + element.offsetWidth, 0);
    const style = getComputedStyle(dock);
    const available =
      dock.clientWidth -
      (parseFloat(style.paddingLeft) || 0) -
      (parseFloat(style.paddingRight) || 0);
    const fullWidth = groupsRef.current.reduce(
      (total, group) =>
        total +
        (widthsRef.current.get(group.id) ?? group.estimatedWidth) +
        (fixedRef.current ? 2 : 0),
      reservedWidth,
    );
    const compact = props.compactLabels && fullWidth > available - 6;
    if (compact) {
      dock.setAttribute("data-dock-compact-labels", "");
      for (const element of dock.querySelectorAll<HTMLElement>("[data-dock-group]")) {
        const id = element.getAttribute("data-dock-group");
        if (id !== null) compactWidthsRef.current.set(id, element.offsetWidth);
      }
    }
    const widths = compact ? compactWidthsRef.current : widthsRef.current;
    const next = collapseDockGroups({
      availableWidth: available,
      reservedWidth,
      groups: groupsRef.current.map((group) => ({
        id: group.id,
        priority: group.priority,
        pinned: fixedRef.current ? false : group.pinned,
        width: (widths.get(group.id) ?? group.estimatedWidth) + (fixedRef.current ? 2 : 0),
      })),
    });
    setHiddenIds((previous) => (sameStringSet(previous, next) ? previous : next));
  });

  const measureDockLayout = useEffectEvent((..._changes: readonly unknown[]) => {
    recompute();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the dock DOM layout before paint and recomputes overflow
  useLayoutEffect(
    () =>
      measureDockLayout(
        layoutKey,
        props.expanded,
        props.compactLabels,
        recompute,
        showOverflowMenu,
        visibleLayoutKey,
      ),
    [layoutKey, props.expanded, props.compactLabels, recompute, showOverflowMenu, visibleLayoutKey],
  );

  const observeDockLayout = useEffectEvent((..._changes: readonly unknown[]) => {
    const dock = dockRef.current;
    if (!dock) return;
    return observeResize(
      [dock, ...dock.querySelectorAll<HTMLElement>("[data-dock-group], [data-dock-reserved]")],
      recompute,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the dock DOM layout and recomputes overflow when it changes
  useEffect(
    () =>
      observeDockLayout(
        layoutKey,
        props.expanded,
        props.compactLabels,
        recompute,
        showOverflowMenu,
        visibleLayoutKey,
      ),
    [layoutKey, props.expanded, props.compactLabels, recompute, showOverflowMenu, visibleLayoutKey],
  );

  return (
    <div
      ref={dockRef}
      role="toolbar"
      aria-label={props.label}
      data-fixed={props.fixed || undefined}
      className="scient-markdown-editor-dock flex items-center gap-0.5 border-b border-border/80 bg-background/95 px-2 py-1 backdrop-blur-xs"
    >
      <div
        className="relative flex shrink-0 items-center gap-0.5"
        data-dock-reserved
        data-dock-toggle-cluster
      >
        <DockCollapseHandle
          expanded={props.expanded}
          onToggle={() => props.onExpandedChange(!props.expanded)}
        />
        {props.expanded ? <DockDivider /> : null}
        {props.anchors === undefined ? null : (
          <span className="pointer-events-none absolute inset-y-0 start-0 flex" data-dock-anchors>
            {props.anchors}
          </span>
        )}
      </div>
      {props.expanded ? (
        <>
          {visible.map((group) => (
            <span
              key={group.id}
              data-dock-group={group.id}
              className="flex shrink-0 items-center gap-0.5"
            >
              {group.bar}
            </span>
          ))}
          <div
            className={cn(
              "flex items-center gap-0.5",
              props.overflowPosition !== "after-groups" && "ms-auto",
            )}
            data-dock-reserved
          >
            {showOverflowMenu ? (
              <DockMenu
                label={props.overflowButtonLabel ?? gt`More actions`}
                commandScope={props.commandScope}
                icon={props.overflowButtonIcon ?? <Ellipsis className="size-4" />}
                chevron={false}
                align="end"
                popupClassName="w-56"
              >
                {overflowGroups.map((group, index) => (
                  <Fragment key={group.id}>
                    {index > 0 ? <MenuSeparator /> : null}
                    {group.overflowLabel ? (
                      <MenuGroup>
                        <MenuGroupLabel>{group.overflowLabel}</MenuGroupLabel>
                        {group.overflow}
                      </MenuGroup>
                    ) : (
                      group.overflow
                    )}
                  </Fragment>
                ))}
                {overflowGroups.length > 0 && props.overflowItems !== undefined ? (
                  <MenuSeparator />
                ) : null}
                {props.overflowItems}
              </DockMenu>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Expands or collapses the dock's formatting controls. The collapsed handle
 * carries a label so the bar never reads as empty chrome.
 */
function DockCollapseHandle(props: { readonly expanded: boolean; readonly onToggle: () => void }) {
  const gt = useGT();
  const label = props.expanded ? gt`Hide formatting tools` : gt`Show formatting tools`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className={dockButtonClass()}
            aria-expanded={props.expanded}
            aria-label={label}
            onClick={props.onToggle}
          >
            {props.expanded ? (
              <ChevronUp className="size-4" />
            ) : (
              <>
                <ChevronDown className="size-4" />
                <span className="pe-1 text-xs text-muted-foreground">
                  <T context="text formatting commands">Formatting</T>
                </span>
              </>
            )}
          </button>
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}
