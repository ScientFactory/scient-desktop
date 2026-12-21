import type { EditorView } from "prosemirror-view";

/**
 * A heavy presentation (a React root, a diagram, a typeset equation) that the editor builds only
 * near the visible part of the document. Its text and editing never depend on it: the node keeps
 * a light, accessible stand-in until `materialize` runs and after `release`.
 */
export interface LazyViewportTarget {
  /** Builds the presentation. Runs at most once until the next `release`. */
  materialize(): void;
  /** Drops the presentation again. Returns false to keep it (selected, focused, being edited). */
  release(): boolean;
}

interface Entry {
  readonly element: HTMLElement;
  readonly target: LazyViewportTarget;
  materialized: boolean;
  queued: boolean;
  /** Whether the last report put it inside the release margin (unknown counts as inside). */
  withinReach: boolean;
}

/**
 * Built this many visible heights ahead, so ordinary scrolling meets finished equations. In
 * pixels of the scroller's height: percentage margins would follow the observer's own rules for
 * each side, and a tall, narrow panel needs overscan by height.
 */
const MATERIALIZE_SCREENS = 1.5;
/** Released only well past it, so scrolling back and forth does not rebuild. */
const RELEASE_SCREENS = 5;
/** Per-frame time for building presentations; the rest waits for the next frame. */
const FRAME_BUDGET_MS = 6;
/**
 * A view that asks to be built at once (`eager`) is, while fewer than this many presentations
 * are built. A short document then behaves as it always did; a long one builds the rest as the
 * writer reaches it.
 */
const EAGER_LIMIT = 32;

export interface LazyViewportObserveOptions {
  /** Build during `observe` if the eager budget allows; otherwise wait for the viewport. */
  readonly eager?: boolean;
}

function scrollRootOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return node;
  }
  return null;
}

/**
 * One pair of observers per editor, shared by every heavy node view, so the number of observers,
 * listeners and React roots follows what is on screen rather than the document's length.
 */
export class LazyViewport {
  private readonly entries = new Map<Element, Entry>();
  private readonly queue: Entry[] = [];
  private near: IntersectionObserver | null = null;
  private far: IntersectionObserver | null = null;
  private frame: number | null = null;
  private built = 0;
  private active = true;
  private destroyed = false;

  constructor(private readonly root: HTMLElement) {}

  /** How many presentations are built now. */
  get materializedCount(): number {
    return this.built;
  }

  /**
   * Starts tracking `element`. Call it last in the node view's constructor: with `eager`, the
   * presentation may be built before `observe` returns.
   */
  observe(
    element: HTMLElement,
    target: LazyViewportTarget,
    options: LazyViewportObserveOptions = {},
  ): () => void {
    const entry: Entry = { element, target, materialized: false, queued: false, withinReach: true };
    this.entries.set(element, entry);
    this.ensureObservers();
    this.near?.observe(element);
    this.far?.observe(element);
    if (options.eager && this.built < EAGER_LIMIT) this.build(entry);
    return () => {
      if (this.entries.get(element) === entry) this.entries.delete(element);
      this.near?.unobserve(element);
      this.far?.unobserve(element);
      entry.queued = false;
      if (entry.materialized) {
        entry.materialized = false;
        this.built -= 1;
      }
    };
  }

  /** Builds `element`'s presentation now, for a node the writer is selecting or editing. */
  materializeNow(element: HTMLElement): void {
    const entry = this.entries.get(element);
    if (!entry || entry.materialized) return;
    this.build(entry);
  }

  /** Whether `element`'s presentation is built. */
  isMaterialized(element: HTMLElement): boolean {
    return this.entries.get(element)?.materialized ?? false;
  }

  /**
   * The writer stopped working with `element` (deselected, left its field). If it is already
   * beyond the release margin, no further report would come, so release it now.
   */
  unpinned(element: HTMLElement): void {
    if (!this.active) return;
    const entry = this.entries.get(element);
    if (!entry || !entry.materialized || entry.withinReach) return;
    this.tryRelease(entry);
  }

  /**
   * A dormant editor builds and releases nothing: hiding it must not tear down the equations it
   * shows when it comes back. Call before hiding it and after showing it again.
   */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      // Reports while hidden were ignored. Observing again yields one fresh report each, so a
      // presentation that is now far away is released; only built ones need it.
      for (const entry of this.entries.values()) {
        if (!entry.materialized || !this.far) continue;
        this.far.unobserve(entry.element);
        this.far.observe(entry.element);
      }
      this.schedule();
      return;
    }
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.near?.disconnect();
    this.far?.disconnect();
    this.entries.clear();
    this.queue.length = 0;
    this.built = 0;
  }

  private ensureObservers(): void {
    if (this.near || this.destroyed) return;
    // Margins only extend a scroll container's own box, so observe against the scroller.
    const root = this.root.isConnected ? scrollRootOf(this.root) : null;
    const height = Math.max(root?.clientHeight ?? 0, window.innerHeight, 400);
    const margin = (screens: number) => `${Math.round(height * screens)}px 0px`;
    this.near = new IntersectionObserver(
      (records) => {
        // A hidden (dormant) editor reports everything as out of view; that is not a scroll.
        if (!this.active) return;
        for (const record of records) {
          if (!record.isIntersecting) continue;
          const entry = this.entries.get(record.target);
          if (!entry || entry.materialized || entry.queued) continue;
          entry.queued = true;
          this.queue.push(entry);
        }
        this.schedule();
      },
      { root, rootMargin: margin(MATERIALIZE_SCREENS) },
    );
    this.far = new IntersectionObserver(
      (records) => {
        if (!this.active) return;
        for (const record of records) {
          const entry = this.entries.get(record.target);
          if (!entry) continue;
          entry.withinReach = record.isIntersecting;
          if (record.isIntersecting) continue;
          entry.queued = false;
          if (entry.materialized) this.tryRelease(entry);
        }
      },
      { root, rootMargin: margin(RELEASE_SCREENS) },
    );
  }

  private schedule(): void {
    if (this.frame !== null || !this.active || this.destroyed || this.queue.length === 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.drain();
    });
  }

  private drain(): void {
    const started = performance.now();
    while (this.queue.length > 0 && this.active) {
      const entry = this.queue.shift()!;
      if (!entry.queued || entry.materialized || !this.entries.has(entry.element)) continue;
      this.build(entry);
      if (performance.now() - started > FRAME_BUDGET_MS) break;
    }
    this.schedule();
  }

  private build(entry: Entry): void {
    entry.queued = false;
    entry.materialized = true;
    this.built += 1;
    entry.target.materialize();
  }

  private tryRelease(entry: Entry): void {
    if (!entry.target.release()) return;
    entry.materialized = false;
    this.built -= 1;
  }
}

const viewports = new WeakMap<EditorView, LazyViewport>();
/** Editors made dormant before their first heavy node view asked for a viewport. */
const dormant = new WeakSet<EditorView>();

/**
 * The editor's shared viewport, or null where there is nothing to observe (a detached test view,
 * a browser without IntersectionObserver); callers then build at once, as before.
 */
export function lazyViewportOf(view: EditorView): LazyViewport | null {
  const existing = viewports.get(view);
  if (existing) return existing;
  const root = (view as Partial<EditorView>).dom;
  if (!(root instanceof HTMLElement) || typeof IntersectionObserver === "undefined") return null;
  const viewport = new LazyViewport(root);
  if (dormant.has(view)) viewport.setActive(false);
  viewports.set(view, viewport);
  return viewport;
}

/** Marks the editor visible or dormant, including a viewport not created yet. */
export function setLazyViewportActive(view: EditorView, active: boolean): void {
  if (active) dormant.delete(view);
  else dormant.add(view);
  viewports.get(view)?.setActive(active);
}

/** Stops the editor's viewport; the controller calls it when the editor is destroyed. */
export function destroyLazyViewport(view: EditorView): void {
  viewports.get(view)?.destroy();
  viewports.delete(view);
  dormant.delete(view);
}

/** The editor's viewport if one was created, for activation and diagnostics. */
export function existingLazyViewport(view: EditorView): LazyViewport | null {
  return viewports.get(view) ?? null;
}
