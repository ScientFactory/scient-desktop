import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { T, useGT, Var, plural, part } from "gt-react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  ListTree,
  Maximize2,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/menu";
import { findBarStepFromKey } from "~/keybindings";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { Spinner } from "~/components/ui/spinner";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { PanelTabNewWindowItem } from "../multiWindow/PanelTabNewWindowItem";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { formatPdfZoom, parsePdfPageInput, applyPdfZoomStep } from "../pdf/pdfReaderModel";
import { ReaderBarHostContext } from "./readerBarHost";
import "./documentReaderControls.css";

export function ReaderButton(
  props: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string },
) {
  const { label, className, children, title: _title, ...buttonProps } = props;
  return (
    <ScientTooltip content={label}>
      <button
        {...buttonProps}
        type="button"
        className={cn("scient-pdf-toolbar-button", className)}
        aria-label={label}
      >
        {children}
      </button>
    </ScientTooltip>
  );
}

/**
 * The widest reader without a sidebar, in pixels: the `max-width` of the container queries that
 * hide it in scientPdfReader.css and scient-latex.css.
 */
const SIDEBAR_HIDDEN_READER_WIDTH = 359;

/** Whether the reader is wide enough to show its sidebar, and so to offer it. */
function useSidebarFits(pane: RefObject<HTMLElement | null>): boolean {
  const [fits, setFits] = useState(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the reader's rendered width, which CSS alone decides
  useEffect(() => {
    const element = pane.current;
    if (!element) return;
    return observeResize(element, (entries) => {
      const entry = entries.at(-1);
      if (entry) setFits(entry.contentRect.width > SIDEBAR_HIDDEN_READER_WIDTH);
    });
  }, [pane]);
  return fits;
}

/** The row a More menu belongs to, so it can leave out what the row shows. */
export const ReaderRowContext = createContext<HTMLElement | null>(null);

/**
 * A More menu item that stands in for a control in the row: it appears only
 * while that control is hidden, for example in a narrow pane.
 */
export function IfRowHidden(props: { readonly selector: string; readonly children: ReactNode }) {
  const row = useContext(ReaderRowContext);
  if (!row) return props.children;
  const shown = [...row.querySelectorAll<HTMLElement>(props.selector)].some(
    (element) => element.getClientRects().length > 0,
  );
  return shown ? null : props.children;
}

/** What the search field in the reader controls shows and does. */
export interface ReaderSearch {
  readonly query: string;
  /** The active result, counted from 1; 0 when there is none. */
  readonly current: number;
  readonly total: number;
  readonly pending?: boolean;
  readonly notFound: boolean;
  /** Why nothing can be found, shown in a small card when Enter finds nothing. */
  readonly notFoundNote?: string | undefined;
  /** Work the results still wait for, such as pages being read, shown beside the count. */
  readonly status?: { readonly label: string; readonly description: string } | undefined;
  /** Raised to move focus into the field, for example by Cmd+F. */
  readonly focusRequest: number;
  readonly onQuery: (query: string) => void;
  readonly onNavigate: (backwards: boolean) => void;
  /** Escape: forget the search. */
  readonly onClear: () => void;
  /** Escape: give focus back to the document; without it the field only lets go of focus. */
  readonly onLeave?: (() => void) | undefined;
  readonly onFocus?: (() => void) | undefined;
}

/**
 * A search field that rests as quietly as the sidebar's: an icon and "Search",
 * no frame. Click and type. Once there is a query, the count and two small
 * arrows appear at its end.
 */
function ReaderSearchField(props: ReaderSearch & { readonly label: string }) {
  const gt = useGT();
  const input = useRef<HTMLInputElement>(null);
  const { focusRequest } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses and selects the input DOM node when a focus request arrives
  useEffect(() => {
    if (!focusRequest) return;
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  const searchLabel = gt`Search ${{ document: props.label }}`;
  const searching = props.query !== "";
  // The note shows from an Enter that found nothing until the query changes or focus leaves.
  const [explained, setExplained] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={field}
      role="search"
      aria-label={searchLabel}
      className="scient-reader-search"
      data-searching={searching ? "" : undefined}
      onKeyDown={(event) => {
        const step = findBarStepFromKey(event.nativeEvent, input.current);
        if (step === null) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Enter" && props.notFound && props.notFoundNote) setExplained(true);
        props.onNavigate(step === -1);
      }}
      onMouseDown={(event) => {
        // The whole field takes the click, not only the text.
        if (isElementOfAnyWindow(event.target) && event.target.closest("input, button")) return;
        event.preventDefault();
        input.current?.focus();
      }}
    >
      <div className="scient-reader-search-box">
        <Search className="scient-reader-search-icon" aria-hidden="true" />
        <input
          ref={input}
          value={props.query}
          placeholder={gt({ context: "search field placeholder" })`Search`}
          aria-label={searchLabel}
          spellCheck={false}
          onFocus={props.onFocus}
          onBlur={() => setExplained(false)}
          onChange={(event) => {
            setExplained(false);
            props.onQuery(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              props.onNavigate(event.key === "ArrowUp");
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setExplained(false);
              if (searching) props.onClear();
              if (props.onLeave) props.onLeave();
              else if (!searching) input.current?.blur();
            }
          }}
        />
        {searching ? (
          <>
            <span className="scient-reader-search-navigation">
              <span className="scient-reader-search-count" aria-live="polite">
                {props.pending ? (
                  <>
                    <Spinner size="xs" aria-hidden="true" />
                    <span className="sr-only">{gt`Searching…`}</span>
                  </>
                ) : props.total > 0 ? (
                  `${props.current}/${props.total}`
                ) : props.notFound ? (
                  "0/0"
                ) : null}
              </span>
              <button
                type="button"
                aria-label={gt`Previous result`}
                disabled={props.total === 0}
                onClick={() => props.onNavigate(true)}
              >
                <ChevronDown className="rotate-180" />
              </button>
              <button
                type="button"
                aria-label={gt`Next result`}
                disabled={props.total === 0}
                onClick={() => props.onNavigate(false)}
              >
                <ChevronDown />
              </button>
            </span>
            {props.status ? (
              <ScientTooltip content={props.status.description}>
                <span className="scient-reader-search-status" aria-label={props.status.description}>
                  {props.status.label}
                </span>
              </ScientTooltip>
            ) : null}
          </>
        ) : null}
      </div>
      <Popover
        open={explained && searching}
        onOpenChange={(open) => {
          if (!open) setExplained(false);
        }}
        modal={false}
      >
        <PopoverPopup
          anchor={field}
          align="start"
          tooltipStyle
          padding="tight"
          initialFocus={false}
          finalFocus={false}
        >
          <p role="status" className="max-w-60">
            {props.notFoundNote}
          </p>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

/** PDF and Visual supply navigation adapters; all control interactions live here. */
export function DocumentReaderControls(props: {
  label: string;
  ready: boolean;
  page: number;
  pageCount: number;
  /** False when the document has no known pages (Visual before a PDF build). */
  pages?: boolean;
  /** What the sidebar holds, for the overflow menu. */
  sidebarContents?: "outline" | "pages" | "slides";
  scale: number;
  sidebarOpen: boolean;
  /** The element whose width decides whether the sidebar shows; this bar can sit outside it. */
  sidebarPane: RefObject<HTMLElement | null>;
  searchOpen: boolean;
  onPage: (page: number) => void;
  /** Moves focus into the document before a step disables its page button. */
  focusDocument: () => void;
  onZoom: (scale: number) => void;
  onActualSize: () => void;
  onFitWidth: () => void;
  onToggleSidebar: () => void;
  onToggleSearch: () => void;
  onShowSearch: () => void;
  shortcutLabel: (command: string) => string;
  moreActions?: ReactNode;
  contextControls?: ReactNode;
  sourceAction?: ReactNode;
  /** When given, search is a field in the row instead of a button. */
  search?: ReaderSearch | undefined;
}) {
  const gt = useGT();
  const stepPage = (page: number) => {
    // A step that disables its button at the first or last page would otherwise drop focus to the body.
    if (page <= 1 || page >= props.pageCount) props.focusDocument();
    props.onPage(page);
  };
  const [pageInput, setPageInput] = useState(String(props.page));
  const [pageInputEdited, setPageInputEdited] = useState(false);
  const pendingSearch = useRef<(() => void) | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [menuRow, setMenuRow] = useState<HTMLElement | null>(null);
  const sidebarFits = useSidebarFits(props.sidebarPane);
  const searchOwnsFocus = useRef(false);
  const [previousPage, setPreviousPage] = useState(props.page);
  if (previousPage !== props.page) {
    setPreviousPage(props.page);
    setPageInput(String(props.page));
    setPageInputEdited(false);
  }
  const host = useContext(ReaderBarHostContext);
  const hostSlot = host?.slot ?? null;
  const onHosted = host?.onHosted;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports this controls bar as hosted to the reader bar host until unmount
  useLayoutEffect(() => {
    if (!onHosted || hostSlot === null) return;
    onHosted(true);
    return () => onHosted(false);
  }, [onHosted, hostSlot]);
  const commitPage = () => {
    setPageInputEdited(false);
    const page = parsePdfPageInput(pageInput, props.pageCount);
    if (page === null) setPageInput(String(props.page));
    else props.onPage(page);
  };
  const searchField = props.search ? (
    <ReaderSearchField label={props.label} {...props.search} />
  ) : null;
  const pageControls = (
    <>
      {sidebarFits ? (
        <ReaderButton
          className="scient-pdf-action-sidebar"
          label={
            props.sidebarOpen
              ? gt`Hide ${{ document: props.label }} sidebar`
              : gt`Show ${{ document: props.label }} sidebar`
          }
          onClick={props.onToggleSidebar}
        >
          {props.sidebarOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
        </ReaderButton>
      ) : null}
      {props.pages === false ? null : (
        <>
          {sidebarFits ? <div className="scient-pdf-toolbar-separator" /> : null}
          <ReaderButton
            className="scient-pdf-action-page-step"
            label={gt`Previous page`}
            disabled={!props.ready || props.page <= 1}
            onClick={() => stepPage(props.page - 1)}
          >
            <ChevronLeft />
          </ReaderButton>
          <div className="scient-pdf-page-control">
            <input
              value={pageInput}
              inputMode="numeric"
              aria-label={gt`Page number`}
              // As wide as the longest page number, with two digits as the minimum.
              style={{ width: `calc(${Math.max(2, String(props.pageCount).length)}ch + 12px)` }}
              disabled={!props.ready}
              onChange={(event) => {
                setPageInput(event.target.value);
                setPageInputEdited(true);
              }}
              onBlur={() => {
                if (pageInputEdited) commitPage();
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitPage();
              }}
            />
            <span
              aria-label={gt`${plural({ count: props.pageCount }, { other: part`${{ count: props.pageCount }} pages` })}`}
            >
              / {props.pageCount || "–"}
            </span>
          </div>
          <ReaderButton
            className="scient-pdf-action-page-step"
            label={gt`Next page`}
            disabled={!props.ready || props.page >= props.pageCount}
            onClick={() => stepPage(props.page + 1)}
          >
            <ChevronRight />
          </ReaderButton>
        </>
      )}
    </>
  );
  const zoomControls = (
    <>
      <ReaderButton
        className="scient-pdf-action-zoom-step"
        label={
          props.shortcutLabel("pdf.zoomOut")
            ? gt`Zoom out (${{ shortcut: props.shortcutLabel("pdf.zoomOut") }})`
            : gt`Zoom out`
        }
        disabled={!props.ready}
        onClick={() => applyPdfZoomStep(props.scale, "out", props.onZoom)}
      >
        <Minus />
      </ReaderButton>
      <ScientTooltip content={gt`Fit width`}>
        <button
          type="button"
          className="scient-pdf-zoom-label"
          aria-label={gt`Fit width, zoom ${{ zoom: formatPdfZoom(props.scale) }}`}
          disabled={!props.ready}
          onClick={() => props.onFitWidth()}
        >
          {formatPdfZoom(props.scale)}
        </button>
      </ScientTooltip>
      <ReaderButton
        className="scient-pdf-action-zoom-step"
        label={
          props.shortcutLabel("pdf.zoomIn")
            ? gt`Zoom in (${{ shortcut: props.shortcutLabel("pdf.zoomIn") }})`
            : gt`Zoom in`
        }
        disabled={!props.ready}
        onClick={() => applyPdfZoomStep(props.scale, "in", props.onZoom)}
      >
        <Plus />
      </ReaderButton>
    </>
  );
  const moreMenu = (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) return;
        searchOwnsFocus.current = false;
        const toolbarElement = toolbarRef.current;
        setMenuRow(toolbarElement?.closest<HTMLElement>(".scient-latex-toolbar") ?? toolbarElement);
      }}
      onOpenChangeComplete={(open) => {
        if (open) return;
        const action = pendingSearch.current;
        pendingSearch.current = null;
        action?.();
      }}
    >
      <DropdownMenuTrigger
        render={
          <ReaderButton
            className="scient-pdf-action-more"
            label={gt`More ${{ document: props.label }} actions`}
          />
        }
      >
        <Ellipsis />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" finalFocus={() => !searchOwnsFocus.current}>
        {/* Only what the row does not show right now, and what has no button. */}
        <ReaderRowContext value={menuRow}>
          {/* First, so no separator leads the menu when the row shows every other item. A
              surface that hosts the bar lists this in its own menus. */}
          {host ? null : <PanelTabNewWindowItem />}
          <IfRowHidden selector=".scient-pdf-action-zoom-step">
            <DropdownMenuItem
              disabled={!props.ready}
              onClick={() => applyPdfZoomStep(props.scale, "out", props.onZoom)}
            >
              <ZoomOut /> <T>Zoom out</T>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!props.ready}
              onClick={() => applyPdfZoomStep(props.scale, "in", props.onZoom)}
            >
              <ZoomIn /> <T>Zoom in</T>
            </DropdownMenuItem>
          </IfRowHidden>
          <IfRowHidden selector=".scient-pdf-zoom-label">
            <DropdownMenuItem disabled={!props.ready} onClick={() => props.onFitWidth()}>
              <Maximize2 /> <T>Fit width</T>
            </DropdownMenuItem>
          </IfRowHidden>
          {sidebarFits ? (
            <IfRowHidden selector=".scient-pdf-action-sidebar">
              <DropdownMenuItem onClick={props.onToggleSidebar}>
                <ListTree />{" "}
                {props.sidebarOpen
                  ? gt`Hide sidebar`
                  : props.sidebarContents === "outline"
                    ? gt`Show outline`
                    : props.sidebarContents === "pages"
                      ? gt`Show pages`
                      : props.sidebarContents === "slides"
                        ? gt`Show slides`
                        : gt`Show pages and outline`}
              </DropdownMenuItem>
            </IfRowHidden>
          ) : null}
          <IfRowHidden selector=".scient-reader-search, .scient-pdf-action-search">
            <DropdownMenuItem
              onClick={() => {
                searchOwnsFocus.current = true;
                pendingSearch.current = props.onShowSearch;
              }}
            >
              <Search />{" "}
              <T>
                Search <Var>{props.label}</Var>
              </T>
            </DropdownMenuItem>
          </IfRowHidden>
          {props.contextControls || host ? (
            <IfRowHidden selector=".scient-pdf-action-page-step">
              <DropdownMenuItem
                disabled={!props.ready || props.page <= 1}
                onClick={() => props.onPage(props.page - 1)}
              >
                <ChevronLeft /> <T>Previous page</T>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={!props.ready || props.page >= props.pageCount}
                onClick={() => props.onPage(props.page + 1)}
              >
                <ChevronRight /> <T>Next page</T>
              </DropdownMenuItem>
            </IfRowHidden>
          ) : null}
          {props.moreActions}
          {host?.moreActions ? (
            <>
              <DropdownMenuSeparator />
              {host.moreActions}
            </>
          ) : null}
        </ReaderRowContext>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const toolbar = (
    <div
      ref={toolbarRef}
      className={cn("scient-pdf-toolbar", host ? "scient-pdf-toolbar-hosted" : null)}
      role="toolbar"
      aria-label={gt`${{ document: props.label }} controls`}
    >
      {host ? (
        // In a surface's header: the surface's leading controls, then search,
        // sidebar, page and zoom; after the free space, its trailing controls.
        <>
          {host.leading}
          {searchField}
          {pageControls}
          <div className="scient-pdf-toolbar-separator" />
          {zoomControls}
          {props.sourceAction}
          <div className="scient-pdf-toolbar-space" />
        </>
      ) : (
        <>
          {pageControls}
          <div className="scient-pdf-toolbar-separator" />
          {zoomControls}
          {props.sourceAction}
          {searchField}
          {props.contextControls ?? <div className="min-w-1 flex-1" />}
        </>
      )}
      {props.search ? null : (
        <ReaderButton
          className="scient-pdf-action-search"
          label={
            props.shortcutLabel("pdf.find")
              ? gt`Search ${{ document: props.label }} (${{ shortcut: props.shortcutLabel("pdf.find") }})`
              : gt`Search ${{ document: props.label }}`
          }
          aria-pressed={props.searchOpen}
          onClick={props.onToggleSearch}
        >
          <Search />
        </ReaderButton>
      )}
      {host ? (
        // The host's trailing controls and More end the row together, also when it wraps.
        <div className="scient-pdf-toolbar-end">
          {host.trailing}
          {moreMenu}
        </div>
      ) : (
        moreMenu
      )}
    </div>
  );
  // Hosted: the controls join the surface's own header row.
  if (host) return hostSlot ? createPortal(toolbar, hostSlot) : null;
  return <div className="scient-document-controls">{toolbar}</div>;
}
