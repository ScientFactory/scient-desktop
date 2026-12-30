import { flushSync } from "react-dom";

type ResizeCallback = (entries: readonly ResizeObserverEntry[]) => void;

interface Subscription {
  readonly callback: ResizeCallback;
  active: boolean;
}

interface Target {
  readonly observer: ResizeObserver;
  readonly subscriptions: Set<Subscription>;
  waiting: Set<Subscription> | null;
  last: ResizeObserverEntry | null;
}

// An observer reports when the window that made it draws. A pop-out resizes while the main window
// is idle, so each window gets its own.
// SCIENT-FORK: each box needs independent observers and target lifetimes.
const observers = new WeakMap<Window, Map<ResizeObserverBoxOptions, ResizeObserver>>();
const targetsByBox = new Map<ResizeObserverBoxOptions, WeakMap<Element, Target>>();

function sameObservedSize(
  previous: ResizeObserverEntry,
  next: ResizeObserverEntry,
  box: ResizeObserverBoxOptions,
) {
  if (box === "content-box") {
    return (
      previous.contentRect.width === next.contentRect.width &&
      previous.contentRect.height === next.contentRect.height
    );
  }
  const previousSizes =
    box === "border-box" ? previous.borderBoxSize : previous.devicePixelContentBoxSize;
  const nextSizes = box === "border-box" ? next.borderBoxSize : next.devicePixelContentBoxSize;
  return (
    previousSizes.length === nextSizes.length &&
    previousSizes.every(
      (size, index) =>
        size.inlineSize === nextSizes[index]?.inlineSize &&
        size.blockSize === nextSizes[index]?.blockSize,
    )
  );
}

function deliver(
  entries: readonly ResizeObserverEntry[],
  targets: WeakMap<Element, Target>,
  box: ResizeObserverBoxOptions,
) {
  const batches = new Map<Subscription, ResizeObserverEntry[]>();
  for (const entry of entries) {
    const target = targets.get(entry.target);
    if (!target) continue;
    let recipients = target.subscriptions;
    if (target.waiting) {
      // Re-observing for a new subscriber redelivers an unchanged size to everyone else too.
      if (target.last && sameObservedSize(target.last, entry, box)) {
        recipients = target.waiting;
      }
      target.waiting = null;
    }
    target.last = entry;
    for (const subscription of recipients) {
      const batch = batches.get(subscription);
      if (batch) batch.push(entry);
      else batches.set(subscription, [entry]);
    }
  }
  if (batches.size === 0) return;
  flushSync(() => {
    for (const [subscription, batch] of batches) {
      if (!subscription.active) continue;
      try {
        subscription.callback(batch);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  });
}

function observerFor(
  element: Element,
  box: ResizeObserverBoxOptions,
  targets: WeakMap<Element, Target>,
): ResizeObserver {
  const view = element.ownerDocument.defaultView ?? window;
  let byBox = observers.get(view);
  if (!byBox) {
    byBox = new Map();
    observers.set(view, byBox);
  }
  let observer = byBox.get(box);
  if (!observer) {
    observer = new view.ResizeObserver((entries) => deliver(entries, targets, box));
    byBox.set(box, observer);
  }
  return observer;
}

/** Flushes callbacks together before paint; ordinary React updates would leave a stale frame. */
export function observeResize(
  elements: Element | readonly Element[],
  callback: ResizeCallback,
  options?: ResizeObserverOptions,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const box = options?.box ?? "content-box";
  let targets = targetsByBox.get(box);
  if (!targets) {
    targets = new WeakMap();
    targetsByBox.set(box, targets);
  }
  const subscription: Subscription = { callback, active: true };
  const observed: readonly Element[] = Array.isArray(elements) ? elements : [elements as Element];
  for (const element of observed) {
    const target = targets.get(element);
    if (!target) {
      const observer = observerFor(element, box, targets);
      targets.set(element, {
        observer,
        subscriptions: new Set([subscription]),
        waiting: null,
        last: null,
      });
      observer.observe(element, { box });
      continue;
    }
    target.subscriptions.add(subscription);
    if (!target.last) continue;
    (target.waiting ??= new Set()).add(subscription);
    target.observer.unobserve(element);
    target.observer.observe(element, { box });
  }
  return () => {
    if (!subscription.active) return;
    subscription.active = false;
    for (const element of observed) {
      const target = targets.get(element);
      if (!target?.subscriptions.delete(subscription)) continue;
      target.waiting?.delete(subscription);
      if (target.subscriptions.size > 0) continue;
      targets.delete(element);
      target.observer.unobserve(element);
    }
  };
}
