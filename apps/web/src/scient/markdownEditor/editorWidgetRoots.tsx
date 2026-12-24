// React content in the editor's DOM renders in the app's tree through one outlet per editor, so
// it reads the app's GT context and direction. A root per widget needs its own I18nProvider,
// whose outermost GT provider rewrites `<html lang dir>` on mount: a document-wide style pass
// per formula. Only the root web UI writes the document's language and direction.

import type { EditorView } from "prosemirror-view";
import {
  Suspense,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { I18nProvider } from "~/i18n/I18nProvider";

/** The part of `createRoot`'s root a node view uses. */
export interface EditorWidgetRoot {
  /** Like `Root.render`: shows `children` in the container, replacing what it showed. */
  render(children: ReactNode): void;
  /**
   * Like `Root.unmount`: removes the content and runs its cleanups synchronously, unless React
   * is rendering or committing at that moment, when they follow that work. The root is spent.
   */
  unmount(): void;
}

type Listener = () => void;

class Signal {
  private readonly listeners = new Set<Listener>();

  readonly subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  notify(): void {
    for (const listener of this.listeners) listener();
  }
}

interface SlotContent {
  readonly children: ReactNode;
  /** Changes with every render, so a failed widget tries again with new content. */
  readonly version: number;
}

let nextSlotKey = 0;

class WidgetSlot extends Signal {
  readonly key = String(nextSlotKey++);
  private content: SlotContent | null = null;

  /** `container` is the slot's own element: React alone changes its children. */
  constructor(readonly container: HTMLElement) {
    super();
  }

  readonly getContent = (): SlotContent | null => this.content;

  show(content: SlotContent | null): void {
    this.content = content;
    this.notify();
  }
}

const NO_SLOTS: ReadonlyArray<WidgetSlot> = [];

/** The widgets of one scope element. It lives as long as the element, across outlet remounts. */
class WidgetScope extends Signal {
  private readonly slots = new Set<WidgetSlot>();
  private snapshot: ReadonlyArray<WidgetSlot> = NO_SLOTS;
  private dirty = false;
  private notifying = false;
  owner: object | null = null;

  add(slot: WidgetSlot): void {
    this.slots.add(slot);
    this.changed();
  }

  delete(slot: WidgetSlot): void {
    if (this.slots.delete(slot)) this.changed();
  }

  /** The same array until the set changes. */
  readonly list = (): ReadonlyArray<WidgetSlot> => {
    if (this.dirty) {
      this.snapshot = [...this.slots];
      this.dirty = false;
    }
    return this.snapshot;
  };

  /** One notice per burst: an editor creates or destroys its node views in one go. */
  private changed(): void {
    this.dirty = true;
    if (this.notifying) return;
    this.notifying = true;
    queueMicrotask(() => {
      this.notifying = false;
      this.notify();
    });
  }
}

const scopes = new WeakMap<Element, WidgetScope>();

function scopeFor(from: Element): WidgetScope | undefined {
  for (let element: Element | null = from; element; element = element.parentElement) {
    const scope = scopes.get(element);
    if (scope) return scope;
  }
  return undefined;
}

/** How many widgets the outlet for `scope` renders: 0 once an editor's node views are destroyed. */
export function editorWidgetCount(scope: Element): number {
  return scopes.get(scope)?.list().length ?? 0;
}

/**
 * Creates the root a node view renders React content into, as `createRoot(container)` would.
 * `editor` is the node view's EditorView (or an element inside its scope): ProseMirror puts
 * `view.dom` in its place before it creates node views, so the outlet is found while the node
 * view's own DOM is still detached. Outside an outlet the widget gets a root of its own.
 */
export function createEditorWidgetRoot(
  editor: Pick<EditorView, "dom"> | Element,
  container: Element,
): EditorWidgetRoot {
  const scope = scopeFor(editor instanceof Element ? editor : editor.dom);
  return scope ? createPortalRoot(scope, container) : createStandaloneRoot(container);
}

function createStandaloneRoot(container: Element): EditorWidgetRoot {
  const root = createRoot(container);
  return {
    render: (children) => root.render(<I18nProvider>{children}</I18nProvider>),
    unmount: () => root.unmount(),
  };
}

function createPortalRoot(scope: WidgetScope, container: Element): EditorWidgetRoot {
  // React's own element in the container: the node view may replace the container's children at
  // any time without pulling DOM from under React, and `display: contents` keeps the layout.
  const root = document.createElement("span");
  root.style.display = "contents";
  root.dataset.scientMarkdownWidgetRoot = "";
  const slot = new WidgetSlot(root);
  let state: "new" | "shown" | "spent" = "new";
  let version = 0;
  return {
    render(children) {
      if (state === "spent") throw new Error("Cannot update an unmounted editor widget root.");
      slot.show({ children, version: ++version });
      if (state === "new") {
        state = "shown";
        // A new root takes over its container, as `createRoot` does on its first commit.
        container.replaceChildren(root);
        scope.add(slot);
      }
    },
    unmount() {
      if (state === "spent") return;
      const shown = state === "shown";
      state = "spent";
      // Callers read or replace the container right after unmount, as they did with a root, and
      // may rely on the widget's cleanups having run. A container out of the document (the editor
      // is being destroyed) needs neither, and is often reached from React's own commit.
      if (shown && root.isConnected) flushSync(() => slot.show(null));
      root.remove();
      scope.delete(slot);
    },
  };
}

function WidgetSlotView({ slot }: { readonly slot: WidgetSlot }) {
  const content = useSyncExternalStore(slot.subscribe, slot.getContent, slot.getContent);
  if (!content) return null;
  return createPortal(
    // A failing or suspending widget stays inside its node, as it did in its own root.
    <RenderErrorBoundary fallback={null} resetKeys={[content.version]}>
      <Suspense fallback={null}>{content.children}</Suspense>
    </RenderErrorBoundary>,
    slot.container,
  );
}

/** Which scope an outlet renders, once its element is known. */
class OutletBinding extends Signal {
  private scope: WidgetScope | undefined;
  private release: (() => void) | undefined;

  readonly list = (): ReadonlyArray<WidgetSlot> => this.scope?.list() ?? NO_SLOTS;

  attach(element: Element): () => void {
    let scope = scopes.get(element);
    if (!scope) {
      scope = new WidgetScope();
      scopes.set(element, scope);
    }
    if (scope.owner) {
      console.error("ScientMarkdownWidgetOutlet: another outlet already renders this scope.");
      return () => {};
    }
    const owner = {};
    const claimed = scope;
    claimed.owner = owner;
    this.scope = claimed;
    this.release = claimed.subscribe(() => this.notify());
    this.notify();
    return () => {
      this.release?.();
      this.release = undefined;
      this.scope = undefined;
      if (claimed.owner === owner) claimed.owner = null;
      this.notify();
    };
  }
}

/**
 * Renders the widgets of every editor whose DOM is inside `scopeRef`'s element, at this place in
 * the React tree. Mount it inside the app's `I18nProvider`, before the editor creates node views.
 * In `ScientMarkdownDocument`: after the host element the controller mounts into, so the host's
 * ref is attached when this registers.
 */
export function ScientMarkdownWidgetOutlet({
  scopeRef,
}: {
  readonly scopeRef: RefObject<Element | null>;
}) {
  const [binding] = useState(() => new OutletBinding());
  const slots = useSyncExternalStore(binding.subscribe, binding.list, binding.list);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the scope element, outside React, before the editor mounts into it
  useLayoutEffect(() => {
    const element = scopeRef.current;
    if (!element) {
      console.error("ScientMarkdownWidgetOutlet: its scope element is not attached yet.");
      return;
    }
    return binding.attach(element);
  }, [binding, scopeRef]);
  return slots.map((slot) => <WidgetSlotView key={slot.key} slot={slot} />);
}
