import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import {
  Component,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from "react";

import { useReviewEditor } from "../../fileSurfaces/useReviewEditor";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import { useFinalUnmount } from "../useFinalUnmount";
import { MarkdownHiddenUploads, MarkdownViewSwitchNotice } from "./MarkdownViewSwitchNotice";
import {
  createMarkdownViewSwitch,
  type MarkdownViewKind,
  type MarkdownViewSwitch,
} from "./markdownViewSwitch";

/** An image a view is still adding to the document. */
export interface MarkdownViewPendingUpload {
  readonly id: string;
  readonly fileName: string;
  /** Uploaded; it goes in when its view is shown again. */
  readonly ready: boolean;
}

/** What one view of a paired document needs to know about the switch. */
export interface MarkdownViewBinding {
  readonly kind: MarkdownViewKind;
  readonly viewSwitch: MarkdownViewSwitch;
  /** The view's unfinished image uploads; shown above both views while this one is hidden. */
  readonly reportUploads: (
    uploads: ReadonlyArray<MarkdownViewPendingUpload>,
    cancel: (id: string) => void,
  ) => void;
}

/** Synchronous truth for event handlers: only the active view may originate edits. */
export function markdownViewIsActive(binding: MarkdownViewBinding | undefined): boolean {
  if (binding === undefined) return true;
  const state = binding.viewSwitch.getState();
  return state.active === binding.kind && state.catchingUp !== binding.kind;
}

/** The same truth for rendering; a view without a binding is always active. */
export function useMarkdownViewActive(binding: MarkdownViewBinding | undefined): boolean {
  return useSyncExternalStore(binding?.viewSwitch.subscribe ?? noSubscription, () =>
    markdownViewIsActive(binding),
  );
}

function noSubscription() {
  return () => undefined;
}

const PANE_ACTIVE = "data-markdown-pane-active";
const PANE_HIDING = "data-markdown-pane-hiding";

/**
 * Toggling inherited `visibility` or `inert` restyles the whole view, so Rendered is skipped
 * (`content-visibility: hidden`) where the engine can. Source is virtualized and small, and stops
 * drawing lines an IntersectionObserver reports out of view, so it stays hidden by `visibility`.
 */
function paneHiding(kind: MarkdownViewKind): "skip" | "hide" {
  return kind === "rendered" &&
    typeof CSS !== "undefined" &&
    CSS.supports("content-visibility", "hidden")
    ? "skip"
    : "hide";
}

/**
 * Input permission for one pane. A dormant pane takes no focus, even programmatic, no input and
 * no find, and is hidden from assistive technology; its layout and scroll position stay.
 */
function setPaneActive(pane: HTMLElement, active: boolean) {
  if (pane.getAttribute(PANE_ACTIVE) === String(active)) return;
  if (!active) blurWithin(pane);
  pane.setAttribute(PANE_ACTIVE, String(active));
  if (pane.getAttribute(PANE_HIDING) === "hide") pane.inert = !active;
  if (active) pane.removeAttribute("aria-hidden");
  else pane.setAttribute("aria-hidden", "true");
}

function blurWithin(pane: HTMLElement) {
  const focused = pane.ownerDocument.activeElement;
  if (focused instanceof HTMLElement && pane.contains(focused)) focused.blur();
}

interface PaneBoundaryProps {
  readonly onFailure: (error: unknown) => boolean;
  readonly children: ReactNode;
}

/**
 * One view that cannot be built for the document's text (a parser failure on text that is valid
 * to type) leaves the other view in charge instead of taking the panel down. The switch unmounts
 * the pane, so asking for the view again builds it anew.
 */
class PaneBoundary extends Component<
  PaneBoundaryProps,
  { readonly failure: { readonly error: unknown; readonly fatal: boolean } | null }
> {
  override state = { failure: null as { readonly error: unknown; readonly fatal: boolean } | null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: { error, fatal: false } };
  }

  override componentDidCatch(error: unknown) {
    // Nothing else can show the document: the panel's own error handling takes it.
    if (!this.props.onFailure(error)) this.setState({ failure: { error, fatal: true } });
  }

  override render() {
    const { failure } = this.state;
    if (failure?.fatal) throw failure.error;
    return failure === null ? this.props.children : null;
  }
}

interface MarkdownPairedViewsProps {
  readonly persistence: MarkdownPersistenceLease;
  /** The view the panel asks for: the stored preference, or Source for a line reveal. */
  readonly requested: MarkdownViewKind;
  /** Changes with each new line reveal, so a repeated reveal of the same line is shown again. */
  readonly revealRequestId: number;
  readonly revealLine: number | null;
  /** The view that has input once a switch completes, or once a request is given up. */
  readonly onActivated: (kind: MarkdownViewKind) => void;
  /** The panel's handle for its view toggle; null once this document's views unmount. */
  readonly onSwitch: (viewSwitch: MarkdownViewSwitch | null) => void;
  /** Resume a deliberate Rendered caret when keeping a restored draft. */
  readonly focusReviewCaret?: Ref<() => boolean>;
  readonly rendered: (binding: MarkdownViewBinding) => ReactNode;
  readonly source: (binding: MarkdownViewBinding) => ReactNode;
}

/**
 * Both views of one open Markdown document. Each mounts when first asked for and then stays,
 * laid out and with its own scroll position, selection and undo. The dormant one keeps its layout
 * and styles (no `display: none`; see `paneHiding`), so showing it again repaints instead of
 * rebuilding.
 */
export function MarkdownPairedViews(props: MarkdownPairedViewsProps) {
  const onActivated = useStableCallback((kind: MarkdownViewKind) => props.onActivated(kind));
  // The lease as rendered now: a new one under the same switch is the one read from then on.
  const readTarget = useStableCallback(() => {
    const snapshot = props.persistence.getSnapshot();
    return { source: snapshot.draftSource, editVersion: snapshot.editVersion };
  });
  // A switch ends the current typing group; it never adds an undo step of its own.
  const closeHistoryGroup = useStableCallback(() => props.persistence.closeHistoryGroup());
  const [viewSwitch] = useState(() =>
    createMarkdownViewSwitch({
      initial: props.requested,
      readTarget,
      closeHistoryGroup,
      onActivated,
    }),
  );
  const [uploads, setUploads] = useState<{
    readonly kind: MarkdownViewKind;
    readonly list: ReadonlyArray<MarkdownViewPendingUpload>;
    readonly cancel: (id: string) => void;
  } | null>(null);
  const [bindings] = useState(() => {
    const binding = (kind: MarkdownViewKind): MarkdownViewBinding => ({
      kind,
      viewSwitch,
      reportUploads: (list, cancel) =>
        setUploads((current) =>
          list.length > 0 ? { kind, list, cancel } : current?.kind === kind ? null : current,
        ),
    });
    return { rendered: binding("rendered"), source: binding("source") };
  });
  const state = useSyncExternalStore(viewSwitch.subscribe, viewSwitch.getState);
  const panes = useRef(new Map<MarkdownViewKind, HTMLDivElement>());

  const root = useRef<HTMLDivElement>(null);
  const lastEditor = useReviewEditor(root, state.active === "rendered");
  useImperativeHandle(
    props.focusReviewCaret,
    () => () => {
      const editor = lastEditor.current?.deref();
      if (
        !markdownViewIsActive(bindings.rendered) ||
        !editor?.matches('.ProseMirror[contenteditable="true"]') ||
        !panes.current.get("rendered")?.contains(editor)
      )
        return false;
      viewSwitch.focusActive();
      return editor.ownerDocument.activeElement === editor;
    },
    [bindings, lastEditor, viewSwitch],
  );

  // Input permission follows the switch in the same turn it changes, before React renders.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the switch's active view onto the pane DOM synchronously
  useLayoutEffect(() => {
    const apply = () => {
      const active = viewSwitch.getState().active;
      for (const [kind, pane] of panes.current) setPaneActive(pane, kind === active);
    };
    apply();
    return viewSwitch.subscribe(apply);
  }, [viewSwitch]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the switch about accepted source changes so a held or retried request can continue
  useEffect(
    () => props.persistence.subscribe(() => viewSwitch.sourceChanged()),
    [props.persistence, viewSwitch],
  );

  const { onSwitch, requested, revealLine, revealRequestId } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the panel its view toggle handle until unmount
  useLayoutEffect(() => {
    onSwitch(viewSwitch);
    return () => onSwitch(null);
  }, [onSwitch, viewSwitch]);

  // A request given up (cancelled, or its hold cleared) leaves input where it was; the panel
  // settles on that view, so a refused line reveal is not asked for again.
  const requestedNow = useStableCallback(() => props.requested);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the panel which view kept input when a request ends without a switch
  useEffect(
    () =>
      viewSwitch.subscribe(() => {
        const { status, active } = viewSwitch.getState();
        if (status.kind === "idle" && active !== requestedNow()) onActivated(active);
      }),
    [viewSwitch, requestedNow, onActivated],
  );

  // Strict Mode replays effects on the same instance; only a final unmount disposes.
  useFinalUnmount(() => viewSwitch.dispose());

  // A view the panel asks for by other means than the toggle (a line reveal, a citation).
  // Each reveal is shown once, also a repeated reveal of the same line (a new request id).
  const shownRevealRef = useRef<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards the panel's requested view and line reveal into the switch
  useLayoutEffect(() => {
    const reveal = revealLine !== null && shownRevealRef.current !== revealRequestId;
    if (viewSwitch.getState().active === requested && !reveal) return;
    if (reveal) shownRevealRef.current = revealRequestId;
    viewSwitch.request(requested, reveal ? { revealLine } : {});
  }, [viewSwitch, requested, revealLine, revealRequestId]);

  // Source is cheap to keep ready (it is virtualized); prepare it while the reader is idle.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the dormant source view once the browser is idle
  useEffect(() => {
    if (state.mounted.has("source")) return;
    const idle = window.requestIdleCallback?.(() => viewSwitch.prewarm("source"), {
      timeout: 2_000,
    });
    if (idle !== undefined) return () => window.cancelIdleCallback(idle);
    const timer = setTimeout(() => viewSwitch.prewarm("source"), 500);
    return () => clearTimeout(timer);
  }, [state.mounted, viewSwitch]);

  const pane = (kind: MarkdownViewKind, content: ReactNode) => (
    <div
      // A view built anew from the document (it could not catch up) is a new pane.
      key={`${kind}:${state.generation[kind]}`}
      ref={(element) => {
        if (element === null) {
          panes.current.delete(kind);
          return;
        }
        panes.current.set(kind, element);
        setPaneActive(element, viewSwitch.getState().active === kind);
      }}
      data-markdown-view={kind}
      data-markdown-pane-hiding={paneHiding(kind)}
      // A focus that still reaches a dormant pane (an engine that lets skipped content take it)
      // is dropped, so keys never go to the hidden view.
      onFocus={(event) => {
        if (event.currentTarget.getAttribute(PANE_ACTIVE) === "false")
          blurWithin(event.currentTarget);
      }}
      // The dormant view sits below the active one, whatever their order, so the active one takes
      // every pointer over the area.
      // Hidden, `clip-path` also covers descendants that force themselves visible.
      className={cn(
        "absolute inset-0 flex min-h-0 min-w-0 flex-col data-[markdown-pane-active=false]:-z-1",
        "data-[markdown-pane-hiding=skip]:data-[markdown-pane-active=false]:[content-visibility:hidden]",
        "data-[markdown-pane-hiding=hide]:data-[markdown-pane-active=false]:invisible data-[markdown-pane-hiding=hide]:data-[markdown-pane-active=false]:[clip-path:inset(50%)]",
      )}
    >
      <PaneBoundary onFailure={(error) => viewSwitch.mountFailed(kind, error)}>
        {content}
      </PaneBoundary>
    </div>
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      ref={root}
      data-markdown-paired-views=""
      data-active-view={state.active}
    >
      <MarkdownViewSwitchNotice viewSwitch={viewSwitch} status={state.status} />
      {uploads !== null && uploads.kind !== state.active ? (
        <MarkdownHiddenUploads uploads={uploads.list} onCancel={uploads.cancel} />
      ) : null}
      {/* The views share one area below any switch status; only the active one shows. */}
      <div
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        aria-busy={state.status.kind === "preparing" ? true : undefined}
      >
        {state.mounted.has("rendered") ? pane("rendered", props.rendered(bindings.rendered)) : null}
        {state.mounted.has("source") ? pane("source", props.source(bindings.source)) : null}
      </div>
    </div>
  );
}
