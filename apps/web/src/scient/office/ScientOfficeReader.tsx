/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { T, useGT } from "gt-react";
import { ListChecks } from "lucide-react";

import { DropdownMenuItem, DropdownMenuSeparator } from "~/components/ui/menu";
import { OfficePages, type PageSize, type PaintPage } from "~/components/files/office/OfficePages";
import { attachShortcutHost } from "../keyboard/host";
import { labelKeys } from "../keyboard/keys";
import {
  commandKeys,
  getKeyboardPreferences,
  subscribeKeyboardPreferences,
} from "../keyboard/preferences";
import { normalizePdfZoom, applyPdfZoomStep, pinchPdfZoom } from "../pdf/pdfReaderModel";
import { ReferenceCheckDialog } from "../references/ReferenceCheckDialog";
import { DocumentReaderControls } from "../writing/DocumentReaderControls";
import { OfficeFindMarks } from "./OfficeFindMarks";
import { OfficeThumbnails } from "./OfficeThumbnails";
import {
  OfficeFileContext,
  OfficeQuoteActions,
  officeQuoteSource,
  takeOfficeReveal,
  useOfficeReveal,
} from "./officeQuote";
import {
  officeReaderPlace,
  officeReaderPlaceKey,
  rememberOfficeReaderPlace,
} from "./officeReaderPlace";
import type { OfficeFindHit } from "./wordFind";

import "../pdf/scientPdfReader.css";

/** What an Office engine gives the reader: its pages, and how to draw and search them. */
export interface OfficeReaderDocument {
  readonly kind: "document" | "presentation";
  readonly pages: readonly PageSize[];
  /** False while the engine is still laying out pages; unset, every page is known. */
  readonly complete?: boolean;
  readonly paint: PaintPage;
  /** Paints a small copy of a page, leaving the pages drawn around the reader's view in place. */
  readonly thumbnail: PaintPage;
  /** The pages that hold `query`, in reading order, with how many times each does. */
  readonly find: (query: string, signal: AbortSignal) => Promise<readonly OfficeFindHit[]>;
}

/** Shows a bitmap a worker painted, unless the paint was withdrawn meanwhile. */
export function showBitmap(canvas: HTMLCanvasElement, bitmap: ImageBitmap, signal: AbortSignal) {
  const context = canvas.getContext("bitmaprenderer");
  if (!context || signal.aborted) {
    bitmap.close();
    return;
  }
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  context.transferFromImageBitmap(bitmap);
}

type Found = {
  readonly query: string;
  readonly hits: readonly OfficeFindHit[];
  /** The active match, counted from 0 across the document. */
  readonly current: number;
};

/** Where match `current` is: its page and its place among that page's matches. */
function locate(hits: readonly OfficeFindHit[], current: number) {
  let left = current;
  for (const hit of hits) {
    if (left < hit.count) return { index: hit.index, nth: left };
    left -= hit.count;
  }
  return null;
}

/**
 * Word and PowerPoint pages with the PDF reader's controls: page number, zoom, a sidebar of pages
 * and find. The engine's own viewer (T3's) draws the pages; this adds what a reader moves with.
 */
export function ScientOfficeReader(props: {
  readonly document: OfficeReaderDocument;
  readonly actions?: ReactNode;
  readonly scrollRef: RefObject<((index: number, y?: number) => void) | null>;
  readonly overlay?: ((index: number) => ReactNode) | undefined;
  readonly footer?: ((index: number) => ReactNode) | undefined;
  readonly onError: (error: unknown) => void;
}) {
  const { document: office, scrollRef } = props;
  const { find: findIn } = office;
  const gt = useGT();
  const presentation = office.kind === "presentation";
  const pageLabel = presentation ? gt`Slide` : gt({ context: "a page of a document" })`Page`;
  // The file's kind inside the reader's sentences: "Search presentation".
  const label = presentation
    ? gt({ context: "kind of file, inside a sentence" })`presentation`
    : gt({ context: "kind of file, inside a sentence" })`document`;
  const rootRef = useRef<HTMLDivElement>(null);
  const file = use(OfficeFileContext);
  // A quote opened from the chat: its page, and its text marked there until the reader is used.
  const pending = useOfficeReveal(file);
  const reveal = pending && "page" in pending ? pending : null;
  // Where the reader was when this file was last open, unless a quote asks for its own page.
  const placeKey = file ? officeReaderPlaceKey(file) : null;
  const [saved] = useState(() => (placeKey ? officeReaderPlace(placeKey) : undefined));
  const restoring = useRef(reveal ? null : (saved ?? null));
  const place = useRef({ page: saved?.page ?? 0, y: saved?.y ?? 0 });
  const [page, setPage] = useState(saved?.page ?? 0);
  const [width, setWidth] = useState(0);
  // "fit" follows the view's width, as the PDF reader's fit width does; unset, a page shows at
  // its own size unless that is wider than the view.
  const [zoom, setZoom] = useState<number | "fit" | undefined>(saved?.zoom);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const [content, setContent] = useState<HTMLDivElement | null>(null);
  const [checkingReferences, setCheckingReferences] = useState(false);
  // The reference check reads a workspace file; an attachment is not one.
  const checkable =
    file !== null && "path" in file && file.path.toLowerCase().endsWith(".docx") ? file : null;
  const quoted = reveal && reveal.page <= office.pages.length ? reveal : null;
  const revealed = useRef<typeof reveal>(null);
  const current = office.pages[Math.min(page, office.pages.length - 1)];
  const fit = current && width > 48 ? (width - 48) / current.width : 1;
  const chosen = zoom === "fit" ? normalizePdfZoom(fit) : zoom;
  const scale = chosen ?? Math.min(1, fit);
  const hits = found?.query === query && query.trim() ? found.hits : null;
  const total = hits?.reduce((sum, hit) => sum + hit.count, 0) ?? 0;
  const active = hits && found ? locate(hits, found.current) : null;
  useSyncExternalStore(
    subscribeKeyboardPreferences,
    getKeyboardPreferences,
    getKeyboardPreferences,
  );
  const shortcutLabel = (command: string) =>
    commandKeys(command)
      .map((keys) => labelKeys(keys))
      .join(" / ");

  const stopRestoring = () => {
    restoring.current = null;
  };
  const placeChanged = (index: number, y: number) => {
    if (restoring.current) return;
    place.current = { page: index, y };
    if (placeKey) rememberOfficeReaderPlace(placeKey, { ...place.current, zoom });
  };
  const goTo = (index: number) => {
    stopRestoring();
    const target = Math.max(0, Math.min(office.pages.length - 1, index));
    setPage(target);
    placeChanged(target, 0);
    scrollRef.current?.(target);
  };
  const zoomTo = (next: number) => setZoom(normalizePdfZoom(next));
  const fitWidth = () => setZoom("fit");
  const show = (next: Found) => {
    setFound(next);
    const match = locate(next.hits, next.current);
    if (match && match.index !== page) goTo(match.index);
  };
  const step = (backwards: boolean) => {
    if (!found || !hits || total === 0) return;
    show({ ...found, current: (found.current + (backwards ? total - 1 : 1)) % total });
  };
  // A new query starts at the first match on or after the page being read, as the PDF reader does;
  // the same query found again, after Word lays out more pages, keeps its place.
  const showFound = useEffectEvent((searched: string, result: readonly OfficeFindHit[]) => {
    const count = result.reduce((sum, hit) => sum + hit.count, 0);
    if (found?.query === searched) {
      setFound({
        ...found,
        hits: result,
        current: Math.min(found.current, Math.max(0, count - 1)),
      });
      return;
    }
    let first = 0;
    for (const hit of result) {
      if (hit.index >= page) break;
      first += hit.count;
    }
    show({ query: searched, hits: result, current: first < count ? first : 0 });
  });
  const fail = useEffectEvent((error: unknown) => props.onError(error));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the query in the engine's worker, again when its pages change, and cancels the run it replaces
  useEffect(() => {
    if (!query.trim()) return;
    const run = new AbortController();
    void findIn(query, run.signal).then(
      (result) => {
        if (!run.signal.aborted) showFound(query, result);
      },
      (error: unknown) => {
        if (!run.signal.aborted) fail(error);
      },
    );
    return () => run.abort();
  }, [findIn, query]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the pages' DOM node to a quote the chat asked this file's reader to show, once its page is laid out
  useEffect(() => {
    if (!quoted || revealed.current === quoted) return;
    revealed.current = quoted;
    restoring.current = null;
    // A jump's own scroll does not move the page number; the reader names the page it chose.
    setPage(quoted.page - 1);
    scrollRef.current?.(quoted.page - 1);
  }, [quoted, scrollRef]);

  // Until the reader moves, the remembered place holds: each new width (the panel settling, a
  // sidebar opening) and each page Word lays out rescales the pages, so it is scrolled to again.
  // A document shorter than when it was left opens at its last page.
  const complete = office.complete !== false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the pages' DOM node back to where the reader was once that page is laid out, and moves the page number to the last page of a document that has fewer pages now
  useEffect(() => {
    let target = restoring.current;
    if (!target || width === 0 || office.pages.length === 0) return;
    if (office.pages.length <= target.page) {
      if (!complete) return;
      target = { ...target, page: office.pages.length - 1, y: 0 };
      restoring.current = target;
      setPage(target.page);
    }
    scrollRef.current?.(target.page, target.y);
  }, [office.pages.length, complete, width, scrollRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the zoom in the place this file opens at next time
  useEffect(() => {
    if (placeKey && !restoring.current)
      rememberOfficeReaderPlace(placeKey, { ...place.current, zoom });
  }, [placeKey, zoom]);

  const keyboardAction = useRef<(command: string, factor?: number) => boolean>(() => false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps keyboardAction holding the latest shortcut handler
  useLayoutEffect(() => {
    keyboardAction.current = (command, factor = 1) => {
      if (command === "pinch") {
        const next = pinchPdfZoom(scale, factor);
        if (next !== scale) zoomTo(next);
      } else if (command === "pdf.find") setFocusRequest((request) => request + 1);
      else if (command === "pdf.zoomIn") applyPdfZoomStep(scale, "in", zoomTo);
      else if (command === "pdf.zoomOut") applyPdfZoomStep(scale, "out", zoomTo);
      else if (command === "pdf.actualSize") zoomTo(1);
      else return false;
      return true;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the reader's root as a shortcut host and its pinch-zoom wheel listener until unmount
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const detach = attachShortcutHost(root, "pdf", {
      execute: (command) => keyboardAction.current(command),
      accepts: (event, command) =>
        command === "pdf.find" ||
        !(event.target instanceof Element && event.target.closest("input,textarea")),
    });
    // A pinch on a trackpad arrives as a wheel with Control held.
    const pinch = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      keyboardAction.current(
        "pinch",
        Math.exp(Math.min(0.5, Math.max(-0.5, -event.deltaY * 0.01))),
      );
    };
    root.addEventListener("wheel", pinch, { passive: false });
    return () => {
      detach();
      root.removeEventListener("wheel", pinch);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className="scient-pdf-reader"
      aria-label={presentation ? gt`Slides` : gt`Pages`}
      // Reading on before the remembered place is reached keeps where the reader went.
      onPointerDownCapture={stopRestoring}
      onWheelCapture={stopRestoring}
      onKeyDownCapture={stopRestoring}
    >
      <DocumentReaderControls
        label={label}
        ready={office.pages.length > 0}
        page={page + 1}
        pageCount={office.pages.length}
        sidebarContents={presentation ? "slides" : "pages"}
        scale={scale}
        sidebarOpen={sidebarOpen}
        sidebarPane={rootRef}
        searchOpen={query !== ""}
        onPage={(next) => goTo(next - 1)}
        focusDocument={() =>
          content?.querySelector<HTMLElement>("[data-office-pages]")?.focus({ preventScroll: true })
        }
        onZoom={zoomTo}
        onActualSize={() => zoomTo(1)}
        onFitWidth={fitWidth}
        onToggleSidebar={() => setSidebarOpen((open) => !open)}
        onToggleSearch={() => setFocusRequest((request) => request + 1)}
        onShowSearch={() => setFocusRequest((request) => request + 1)}
        shortcutLabel={shortcutLabel}
        contextControls={props.actions}
        moreActions={
          checkable ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setCheckingReferences(true)}>
                <ListChecks /> <T>Check references</T>
              </DropdownMenuItem>
            </>
          ) : undefined
        }
        search={{
          query,
          current: total > 0 && found ? found.current + 1 : 0,
          total,
          notFound: hits !== null && total === 0,
          focusRequest,
          onQuery: setQuery,
          onNavigate: step,
          onClear: () => setQuery(""),
        }}
      />
      <div className="scient-pdf-body">
        {sidebarOpen ? (
          <OfficeThumbnails
            label={pageLabel}
            pages={office.pages}
            paint={office.thumbnail}
            active={page}
            onSelect={goTo}
            onError={props.onError}
          />
        ) : null}
        <div
          ref={setContent}
          className="scient-pdf-content"
          onPointerDown={() => {
            if (quoted) takeOfficeReveal(quoted);
          }}
        >
          <OfficePages
            pages={office.pages}
            paint={office.paint}
            kind={office.kind === "presentation" ? "slide" : "page"}
            scrollRef={scrollRef}
            zoom={chosen}
            onWidth={setWidth}
            onPageChange={setPage}
            onPlace={placeChanged}
            onError={props.onError}
            overlay={(index) => (
              <div className="absolute inset-0" {...officeQuoteSource(index)}>
                {props.overlay?.(index)}
                {hits?.some((hit) => hit.index === index) ? (
                  <OfficeFindMarks
                    query={query}
                    active={active?.index === index ? active.nth : null}
                  />
                ) : null}
                {quoted?.page === index + 1 ? (
                  <OfficeFindMarks query={quoted.text} active={0} everywhere />
                ) : null}
              </div>
            )}
            {...(props.footer ? { footer: props.footer } : {})}
          />
          <OfficeQuoteActions
            viewport={content}
            unit={office.kind === "presentation" ? "slide" : "page"}
          />
        </div>
      </div>
      {checkingReferences && checkable ? (
        <ReferenceCheckDialog
          environmentId={checkable.citeThread.environmentId}
          root={checkable.cwd}
          initialTarget={{ kind: "file", path: checkable.path }}
          onClose={() => setCheckingReferences(false)}
        />
      ) : null}
    </div>
  );
}
