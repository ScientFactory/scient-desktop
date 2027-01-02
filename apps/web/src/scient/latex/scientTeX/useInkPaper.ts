import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { type InkPageMetrics } from "@scientfactory/ink";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { pdfFitWidthScale } from "../../pdf/pdfReaderModel";
import { latexPreambleEnd } from "../latexSourceSyntax";
import { observeLatexWidth } from "../observeLatexWidth";
import { useLatexPinchZoom } from "../useLatexPinchZoom";
import {
  CSS_PIXELS_PER_INCH,
  latexVisualFontMetrics,
  latexVisualLayoutProfile,
  TEX_POINTS_PER_INCH,
} from "../latexVisualLayout";
import { latexDocumentLanguage, latexLanguageFont } from "../latexLanguage";
import { latexDocumentColors } from "../latexColorBoxes";
import { latexDocumentLinkColors } from "../latexDocumentLinks";
import { latexDocumentHeadingStyles } from "../latexHeadingStyles";
import { latexFontEngine } from "../latexFontInfo";
import type { InkBinding } from "./useInkDocument";
import { readInkPosition, rememberInkPosition } from "./inkReadingPosition";
const PREAMBLE_CACHE_LIMIT = 16;

interface PreamblePresentation {
  readonly preamble: string;
  readonly layout: ReturnType<typeof latexVisualLayoutProfile>;
  readonly documentLanguage: ReturnType<typeof latexDocumentLanguage>;
  readonly documentLinks: ReturnType<typeof latexDocumentLinkColors>;
  readonly colors: ReturnType<typeof latexDocumentColors>;
  readonly fontEngine: ReturnType<typeof latexFontEngine>;
  readonly headingStyles: ReturnType<typeof latexDocumentHeadingStyles>;
}

const preamblePresentationCache = new Map<string, PreamblePresentation>();

function readPreamblePresentation(setupSource: string): PreamblePresentation {
  const preamble = setupSource.slice(0, latexPreambleEnd(setupSource));
  const cached = preamblePresentationCache.get(preamble);
  if (cached) {
    // Refresh recency for bounded LRU eviction.
    preamblePresentationCache.delete(preamble);
    preamblePresentationCache.set(preamble, cached);
    return cached;
  }
  const layout = latexVisualLayoutProfile(setupSource);
  const next: PreamblePresentation = {
    preamble,
    layout,
    documentLanguage: latexDocumentLanguage(setupSource),
    documentLinks: latexDocumentLinkColors(setupSource),
    colors: latexDocumentColors(setupSource),
    fontEngine: latexFontEngine(setupSource),
    headingStyles: latexDocumentHeadingStyles(layout.documentClass),
  };
  if (preamblePresentationCache.size >= PREAMBLE_CACHE_LIMIT) {
    const oldest = preamblePresentationCache.keys().next().value;
    if (oldest !== undefined) preamblePresentationCache.delete(oldest);
  }
  preamblePresentationCache.set(preamble, next);
  return next;
}

export function useInkPaper(setupSource: string, binding: InkBinding, draftKey: string) {
  const visualScroll = useRef<HTMLDivElement>(null);
  const zoomFrame = useRef<HTMLDivElement>(null);
  const paperStage = useRef<HTMLDivElement>(null);
  const measuredStage = useRef<{ element: HTMLElement; height: number } | null>(null);
  const [zoomMode, setZoomMode] = useState<"fit" | number>(
    () => readInkPosition(draftKey)?.mode ?? "fit",
  );
  const [fitZoom, setFitZoom] = useState(1);
  const { layout, documentLanguage, documentLinks, colors, fontEngine, headingStyles } =
    readPreamblePresentation(setupSource);
  const pageHeight = layout.paperHeightIn * CSS_PIXELS_PER_INCH;
  const paperWidth = layout.paperWidthIn * CSS_PIXELS_PER_INCH;
  const bodyPixels = (layout.fontSizePt * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH;
  // Fit the physical sheet, just as the PDF reader does. Reflowing margins
  // at a minimum font size changes line breaks, page height and the zoom label.
  const zoom = zoomMode === "fit" ? fitZoom : zoomMode;
  const texPixels = (points: number) => `${(points * CSS_PIXELS_PER_INCH) / TEX_POINTS_PER_INCH}px`;
  const paperColors = Object.fromEntries(
    Object.entries(colors).map(([name, value]) => [`--scient-color-${name}`, value]),
  );
  const justifyLatin =
    layout.microtype &&
    layout.textAlign === "justify" &&
    layout.fontFamily.startsWith('"Latin Modern Roman"');
  const paperStyle = {
    ...paperColors,
    "--scient-latex-link-color": documentLinks.link,
    "--scient-latex-citation-color": documentLinks.citation,
    "--scient-latex-url-color": documentLinks.url,
    "--scient-latex-link-frame": documentLinks.linkFrame,
    "--scient-latex-url-frame": documentLinks.urlFrame,
    "--scient-latex-citation-frame": documentLinks.citationFrame,
    "--scient-latex-link-frame-width": documentLinks.frameWidth,
    ...Object.fromEntries(
      Object.entries(latexVisualFontMetrics(layout.baseFontPt)).flatMap(
        ([name, [size, baseline]]) => [
          [`--scient-latex-size-${name}`, texPixels(size)],
          [`--scient-latex-baseline-${name}`, texPixels(baseline)],
        ],
      ),
    ),
    "--scient-latex-paper-width": `${paperWidth}px`,
    "--scient-latex-canvas-width": `${paperWidth}px`,
    "--scient-latex-paper-height": `${pageHeight}px`,
    "--scient-latex-text-height": `calc(${pageHeight}px - ${layout.marginTopIn + layout.marginBottomIn}in)`,
    "--scient-latex-margin-top": `${layout.marginTopIn}in`,
    "--scient-latex-margin-right": `${layout.marginRightIn}in`,
    "--scient-latex-margin-bottom": `${layout.marginBottomIn}in`,
    "--scient-latex-margin-left": `${layout.marginLeftIn}in`,
    "--scient-latex-font-size": texPixels(layout.fontSizePt),
    "--scient-latex-normal-ex": texPixels(layout.fontSizePt * 0.43056),
    "--scient-latex-font-family": layout.fontFamily,
    "--scient-latex-sans-font": layout.sansFontFamily,
    "--scient-latex-mono-font": layout.monoFontFamily,
    "--scient-latex-hebrew-font": latexLanguageFont(
      documentLanguage.hebrewFont,
      '"David", "Noto Serif Hebrew", serif',
    ),
    "--scient-latex-english-font": latexLanguageFont(
      documentLanguage.englishFont,
      '"KaTeX_Main", "Cambria", serif',
    ),
    "--scient-latex-text-direction": documentLanguage.directionKnown
      ? documentLanguage.direction
      : "ltr",
    "--scient-latex-paragraph-direction": documentLanguage.directionKnown
      ? documentLanguage.direction
      : "ltr",
    "--scient-latex-text-align": layout.textAlign,
    // Native justification expands spaces but cannot shrink them. Allow
    // part of the Latin Modern interword shrink and microtype expansion
    // range when deciding which words will fit on a justified line.
    "--ink-word-spacing": justifyLatin ? "-.06em" : undefined,
    "--ink-letter-spacing": justifyLatin ? "-.008em" : undefined,
    "--ink-script-size": layout.fontFamily.startsWith('"Latin Modern Roman"')
      ? (layout.baseFontPt === 10 ? 7 : 8) / layout.fontSizePt + "em"
      : undefined,
    "--scient-latex-par-gap": layout.paragraphGapEm + "em",
    "--ink-prose-padding": "0px",
    "--scient-latex-column-gap": texPixels(layout.columnGapPt),
    "--scient-latex-section-size": texPixels(layout.sectionSizePt),
    "--scient-latex-section-before": layout.sectionBefore || undefined,
    "--scient-latex-section-after": layout.sectionAfter || undefined,
    "--scient-latex-subsection-size": texPixels(layout.subsectionSizePt),
    "--scient-latex-subsubsection-size": texPixels(layout.subsubsectionSizePt),
    ...Object.fromEntries(
      Object.entries(layout.lists).flatMap(([kind, list]) =>
        [list, list.nested].flatMap((spacing, level) => {
          if (!spacing) return [];
          const key = "--scient-latex-" + kind + (level ? "-nested" : "");
          return [
            [key + "-topsep", spacing.topSepEm + "em"],
            [key + "-itemsep", spacing.itemSepEm + spacing.parsepEm + "em"],
            [key + "-parsep", spacing.parsepEm + "em"],
            [key + "-leftmargin", spacing.leftMarginEm + "em"],
          ];
        }),
      ),
    ),
    "--scient-latex-line-height": String(layout.lineHeight),
  } as CSSProperties;

  const pageMetrics: InkPageMetrics = {
    paperWidth,
    paperHeight: pageHeight,
    marginTop: layout.marginTopIn * CSS_PIXELS_PER_INCH,
    marginBottom: layout.marginBottomIn * CSS_PIXELS_PER_INCH,
    marginLeft: layout.marginLeftIn * CSS_PIXELS_PER_INCH,
    marginRight: layout.marginRightIn * CSS_PIXELS_PER_INCH,
    gap: 24,
    // Keep the same fractional point conversion as the paper CSS. Rounding
    // here changes wrapping across the whole line, especially in columns.
    fontSize: bodyPixels,
  };
  const pageMetricsKey = JSON.stringify(pageMetrics);
  const initialPageMetrics = useRef(pageMetrics);

  const measureFitZoom = useStableCallback(() => {
    const scroll = visualScroll.current;
    if (!scroll) return null;
    const scale = pdfFitWidthScale(scroll.clientWidth, paperWidth);
    if (scale === null || Math.round(scale * 100) <= 0) return null;
    return scale;
  });

  const fitting = zoomMode === "fit";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observe width only while it determines the page scale
  useLayoutEffect(() => {
    const scroll = visualScroll.current;
    if (!scroll || !fitting) return;
    const scale = pdfFitWidthScale(scroll.clientWidth, paperWidth);
    if (scale !== null && Math.round(scale * 100) > 0) setFitZoom(scale);
    return observeLatexWidth(scroll, (width) => {
      const next = pdfFitWidthScale(width, paperWidth);
      if (next !== null && Math.round(next * 100) > 0) setFitZoom(next);
    });
  }, [paperWidth, fitting]);

  const changeZoom = useLatexPinchZoom(visualScroll, zoom, setZoomMode, () => {});
  const fitWidth = () => {
    const scale = measureFitZoom() ?? fitZoom;
    changeZoom(scale, () => {
      setFitZoom(scale);
      setZoomMode("fit");
    });
  };

  const syncZoomFrame = useStableCallback((scale: number = zoom, knownHeight?: number) => {
    const frame = zoomFrame.current;
    const stage = paperStage.current;
    if (!frame || !stage) return;
    const height = knownHeight ?? stage.offsetHeight;
    measuredStage.current = { element: stage, height };
    const nextHeight = `${height * scale}px`;
    if (frame.style.height !== nextHeight) frame.style.height = nextHeight;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the zoom frame DOM height to the paper stage via a ResizeObserver until unmount
  useLayoutEffect(() => {
    const stage = paperStage.current;
    if (!stage) return;
    syncZoomFrame();
    return observeResize(stage, (entries) => {
      const entry = entries.find((value) => value.target === stage);
      if (!entry) return;
      const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      if (measuredStage.current?.element === stage && measuredStage.current.height === height)
        return;
      measuredStage.current = { element: stage, height };
      syncZoomFrame();
    });
  }, [syncZoomFrame]);

  const previousFit = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- preserve paper coordinates when fit width changes, including the first measured fit
  useLayoutEffect(() => {
    const scroll = visualScroll.current;
    const previous = previousFit.current;
    previousFit.current = fitting ? zoom : null;
    const top =
      scroll && fitting && previous !== null && previous !== zoom
        ? (scroll.scrollTop * zoom) / previous
        : null;
    syncZoomFrame(zoom);
    if (top !== null && scroll) scroll.scrollTop = top;
    binding.current?.syncLayout();
  }, [binding, fitting, syncZoomFrame, zoom]);

  const savePosition = useStableCallback((scroll: HTMLElement) => {
    rememberInkPosition(draftKey, scroll, zoom, zoomMode);
  });
  const restorePosition = useStableCallback(
    (scroll: HTMLElement, position: NonNullable<ReturnType<typeof readInkPosition>>) => {
      syncZoomFrame();
      scroll.scrollLeft = position.left * zoom;
      binding.current?.setScrollTop(position.top * zoom);
    },
  );
  const watchPosition = useStableCallback((scroll: HTMLElement) => {
    const position = readInkPosition(draftKey);
    // Background tabs can mount at zero size. Browsers clamp scrollTop to
    // zero there, which would overwrite the last position on the next save.
    let waiting = Boolean(position);
    let stop: (() => void) | undefined;
    const restore = () => {
      if (!waiting || !position || !scroll.clientHeight || !scroll.clientWidth) return;
      waiting = false;
      stop?.();
      restorePosition(scroll, position);
    };
    restore();
    if (waiting) stop = observeResize(scroll, restore);
    const save = () => {
      if (!waiting) savePosition(scroll);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") save();
    };
    scroll.addEventListener("scrollend", save);
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hide);
    return () => {
      stop?.();
      scroll.removeEventListener("scrollend", save);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hide);
      save();
      waiting = false;
    };
  });

  return {
    visualScroll,
    watchPosition,
    zoomFrame,
    paperStage,
    zoomMode,
    layout,
    documentLanguage,
    fontEngine,
    headingStyles,
    shownWidth: paperWidth,
    zoom,
    paperStyle,
    pageMetricsKey,
    initialPageMetrics,
    changeZoom,
    fitWidth,
    syncZoomFrame,
  };
}
