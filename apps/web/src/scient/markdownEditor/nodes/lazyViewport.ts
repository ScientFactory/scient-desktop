import type { EditorView } from "prosemirror-view";

/**
 * A heavy presentation (a React root, a diagram, a typeset equation) that the editor builds only
 * near the visible part of the document. Its text and editing never depend on it: the node keeps
 * a light, accessible stand-in until `materialize` runs and after `release`.
 */
interface LazyViewportTarget {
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
  /** Built, and waiting in `releases` to be dropped (each costs a commit, so they are paced). */
  releasing: boolean;
  /** Whether the last report put it inside the build margin. Kept while dormant too. */
  near: boolean;
  /** Pixels from the visible area at the last report: the nearest are built first. */
  distance: number;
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
/** Per-frame time for calling `materialize` and `release`; the rest waits for the next frame. */
const FRAME_BUDGET_MS = 6;
/**
 * Most of a presentation's cost (React's commit, typesetting, layout) comes after `materialize`
 * returns, so the time above cannot see it. The number built per frame starts here and follows
 * the frame times that result: halved after a slow frame, grown after a quick one.
 */
const INITIAL_PER_FRAME = 4;
const MAX_PER_FRAME = 32;
/** A frame this long dropped at least one display frame at 60 Hz. */
const SLOW_FRAME_MS = 25;
const QUICK_FRAME_MS = 18;
/**
 * A view that asks to be built at once (`eager`) is, while fewer than this many presentations
 * are built. A short document then behaves as it always did; a long one builds the rest as the
 * writer reaches it.
 */
const EAGER_LIMIT = 32;

interface LazyViewportObserveOptions {
  /** Build during `observe` if the eager budget allows; otherwise wait for the viewport. */
  readonly eager?: boolean;
}

export function scrollRootOf(element: HTMLElement): HTMLElement | null {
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
  private readonly releases: Entry[] = [];
  private near: IntersectionObserver | null = null;
  private far: IntersectionObserver | null = null;
  private frame: number | null = null;
  private built = 0;
  private perFrame = INITIAL_PER_FRAME;
  /** When the last drain that built something ran, to time the frame it produced. */
  private lastDrain: number | null = null;
  private marginPx = 0;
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
    const entry: Entry = {
      element,
      target,
      materialized: false,
      queued: false,
      releasing: false,
      near: false,
      distance: 0,
      withinReach: true,
    };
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
      entry.releasing = false;
      if (entry.materialized) {
        entry.materialized = false;
        this.built -= 1;
      }
    };
  }

  /** Builds `element`'s presentation now, for a node the writer is selecting or editing. */
  materializeNow(element: HTMLElement): void {
    const entry = this.entries.get(element);
    if (!entry) return;
    entry.releasing = false;
    if (!entry.materialized) this.build(entry);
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
      // Nodes created while dormant (an outside edit caught up before showing) had their only
      // report then; an observer reports again only when that changes. Build the near ones now.
      // A built presentation is released only on a fresh report: observing again yields one.
      for (const entry of this.entries.values()) {
        if (entry.materialized) {
          this.far?.unobserve(entry.element);
          this.far?.observe(entry.element);
        } else if (entry.near) this.enqueue(entry);
      }
      this.sortQueue();
      this.schedule();
      return;
    }
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.lastDrain = null;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.near?.disconnect();
    this.far?.disconnect();
    this.entries.clear();
    this.queue.length = 0;
    this.releases.length = 0;
    this.built = 0;
  }

  private ensureObservers(): void {
    if (this.near || this.destroyed) return;
    // Margins only extend a scroll container's own box, so observe against the scroller.
    const root = this.root.isConnected ? scrollRootOf(this.root) : null;
    const height = Math.max(root?.clientHeight ?? 0, window.innerHeight, 400);
    const margin = (screens: number) => `${Math.round(height * screens)}px 0px`;
    this.marginPx = Math.round(height * MATERIALIZE_SCREENS);
    this.near = new IntersectionObserver(
      (records) => {
        // Every report is kept, but a dormant editor acts on none: one hidden by `display: none`
        // reports everything as out of view, which is not a scroll. `setActive(true)` catches up.
        for (const record of records) {
          const entry = this.entries.get(record.target);
          if (!entry) continue;
          entry.near = record.isIntersecting;
          entry.distance = this.distanceOf(record);
          if (!this.active) continue;
          if (record.isIntersecting) this.enqueue(entry);
          else entry.queued = false;
        }
        if (!this.active) return;
        this.sortQueue();
        this.schedule();
      },
      { root, rootMargin: margin(MATERIALIZE_SCREENS) },
    );
    this.far = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          const entry = this.entries.get(record.target);
          if (!entry) continue;
          entry.withinReach = record.isIntersecting;
          if (!this.active) continue;
          if (record.isIntersecting) {
            entry.releasing = false;
            continue;
          }
          // The build queue is `near`'s alone: this report can be older than its latest one.
          if (entry.materialized && !entry.releasing) {
            entry.releasing = true;
            this.releases.push(entry);
          }
        }
        this.schedule();
      },
      { root, rootMargin: margin(RELEASE_SCREENS) },
    );
  }

  /** How far the element was from the visible area (the build margin's box less the margin). */
  private distanceOf(record: IntersectionObserverEntry): number {
    const bounds = record.rootBounds;
    if (bounds === null) return 0;
    const rect = record.boundingClientRect;
    const top = bounds.top + this.marginPx;
    const bottom = bounds.bottom - this.marginPx;
    return Math.max(0, top - rect.bottom, rect.top - bottom);
  }

  private enqueue(entry: Entry): void {
    if (entry.materialized || entry.queued) return;
    entry.queued = true;
    this.queue.push(entry);
  }

  /** Nearest first, so what the writer sees is built before what is above or below it. */
  private sortQueue(): void {
    // Entries no longer queued (built, gone or out of reach) leave here rather than one by one.
    let kept = 0;
    for (const entry of this.queue) if (entry.queued) this.queue[kept++] = entry;
    this.queue.length = kept;
    this.queue.sort((left, right) => left.distance - right.distance);
  }

  private schedule(): void {
    const idle = this.queue.length === 0 && this.releases.length === 0;
    if (this.frame !== null || !this.active || this.destroyed || idle) {
      // A burst is over: the next one (a jump elsewhere) starts small again, as its content
      // may cost more.
      if (this.frame === null) {
        this.lastDrain = null;
        this.perFrame = INITIAL_PER_FRAME;
      }
      return;
    }
    this.frame = requestAnimationFrame((now) => {
      this.frame = null;
      this.drain(now);
    });
  }

  private drain(now: number): void {
    // The frame since the last drain carried that drain's whole cost, commit and layout too.
    if (this.lastDrain !== null) {
      const frame = now - this.lastDrain;
      if (frame > SLOW_FRAME_MS) this.perFrame = Math.max(1, this.perFrame >> 1);
      else if (frame < QUICK_FRAME_MS)
        this.perFrame = Math.min(MAX_PER_FRAME, this.perFrame + Math.max(1, this.perFrame >> 1));
    }
    const started = performance.now();
    let count = 0;
    let index = 0;
    while (index < this.queue.length && this.active && count < this.perFrame) {
      const entry = this.queue[index++]!;
      if (!entry.queued || entry.materialized || !this.entries.has(entry.element)) continue;
      this.build(entry);
      count += 1;
      if (performance.now() - started > FRAME_BUDGET_MS) break;
    }
    this.queue.splice(0, index);
    // Distant presentations go with what is left of this frame's count, building first, but at
    // least one a frame, so a long run of builds does not keep every passed presentation.
    index = 0;
    let released = 0;
    while (
      index < this.releases.length &&
      this.active &&
      (released === 0 || (count < this.perFrame && performance.now() - started <= FRAME_BUDGET_MS))
    ) {
      const entry = this.releases[index++]!;
      if (!entry.releasing || !entry.materialized || !this.entries.has(entry.element)) continue;
      entry.releasing = false;
      this.tryRelease(entry);
      count += 1;
      released += 1;
    }
    this.releases.splice(0, index);
    this.lastDrain = count > 0 ? now : null;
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
