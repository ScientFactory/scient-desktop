import { useLayoutEffect, useRef, useState } from "react";
import { type InkSearchState } from "@scientfactory/ink";
import { useStableCallback } from "~/hooks/useStableCallback";
import { applyPdfZoomStep } from "../../pdf/pdfReaderModel";
import { type ReaderSearch } from "../../writing/DocumentReaderControls";
import { type ScientFindBarController, type ScientFindBarState } from "../../writing/ScientFindBar";
import { useHostedReaderShortcuts } from "../../writing/readerBarHost";
import type { InkBinding } from "./useInkDocument";
import type { useInkPaper } from "./useInkPaper";
const EMPTY_SEARCH: InkSearchState = {
  query: "",
  caseSensitive: false,
  wholeWord: false,
  activeIndex: 0,
  total: 0,
};

export function useInkFind(
  binding: InkBinding,
  readOnly: boolean,
  zoom: number,
  changeZoom: ReturnType<typeof useInkPaper>["changeZoom"],
) {
  const [findOpen, setFindOpen] = useState(false);
  const [findFocusRequest, setFindFocusRequest] = useState(0);
  const [searchFocus, setSearchFocus] = useState(0);
  const [searchState, setSearchState] = useState<InkSearchState>(EMPTY_SEARCH);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirror Ink's live match count in the header and Find panel during editing and history navigation
  useLayoutEffect(() => {
    const view = binding.current;
    if (!view || !searchState.query) return;
    return view.subscribe(() => {
      const next = view.searchState();
      setSearchState((prev) =>
        prev.query === next.query &&
        prev.activeIndex === next.activeIndex &&
        prev.total === next.total &&
        prev.caseSensitive === next.caseSensitive &&
        prev.wholeWord === next.wholeWord
          ? prev
          : next,
      );
    });
  }, [binding, searchState.query]);
  const closeFind = useStableCallback(() => {
    setFindOpen(false);
    binding.current?.clearFind();
    setSearchState(EMPTY_SEARCH);
    binding.current?.focus({ preventScroll: true });
  });
  const showFind = useStableCallback(() => {
    setFindOpen(true);
    setFindFocusRequest((v) => v + 1);
  });
  const findController: ScientFindBarController = {
    view: { focus: () => binding.current?.focus({ preventScroll: true }) },
    configureFind: (input) => {
      const next = binding.current?.find(input.query, {
        caseSensitive: input.caseSensitive,
        wholeWord: input.wholeWord,
      });
      setSearchState(next ?? EMPTY_SEARCH);
    },
    navigateFind: (direction) => {
      const next = binding.current?.navigateFind(direction);
      if (next) setSearchState(next);
    },
    replaceFind: (replacement, all) => {
      if (readOnly) return false;
      const ok = binding.current?.replaceFind(replacement, all) ?? false;
      if (ok && binding.current) setSearchState(binding.current.searchState());
      return ok;
    },
    closeFind,
    setFindOpen: (open) => (open ? showFind() : closeFind()),
  };
  const findSnapshot: ScientFindBarState = {
    editable: !readOnly,
    findActiveIndex: searchState.activeIndex,
    findCaseSensitive: searchState.caseSensitive,
    findFocusRequest,
    findMatchCount: searchState.total,
    findOpen,
    findQuery: searchState.query,
    findWholeWord: searchState.wholeWord,
  };
  const headerSearch: ReaderSearch = {
    query: searchState.query,
    current: searchState.total > 0 ? searchState.activeIndex + 1 : 0,
    total: searchState.total,
    notFound: searchState.query !== "" && searchState.total === 0,
    focusRequest: searchFocus,
    onQuery: (query) =>
      findController.configureFind({
        query,
        caseSensitive: searchState.caseSensitive,
        wholeWord: searchState.wholeWord,
      }),
    onNavigate: (backwards) => findController.navigateFind(backwards ? -1 : 1),
    onClear: () =>
      findOpen
        ? closeFind()
        : findController.configureFind({ query: "", caseSensitive: false, wholeWord: false }),
    onLeave: () => binding.current?.focus({ preventScroll: true }),
  };

  const runReaderAction = useStableCallback((command: string) => {
    if (command === "pdf.find") setSearchFocus((request) => request + 1);
    else if (command === "pdf.zoomIn") applyPdfZoomStep(zoom, "in", changeZoom);
    else if (command === "pdf.zoomOut") applyPdfZoomStep(zoom, "out", changeZoom);
    else if (command === "pdf.actualSize") changeZoom(1);
    else return false;
    return true;
  });
  const readerAction = useRef(runReaderAction);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the reader action callback for the shortcut host to call
  useLayoutEffect(() => {
    readerAction.current = runReaderAction;
  });
  useHostedReaderShortcuts(readerAction);

  return {
    findOpen,
    closeFind,
    showFind,
    setSearchFocus,
    findController,
    findSnapshot,
    headerSearch,
    runReaderAction,
  };
}
