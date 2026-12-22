const priorities = new WeakMap<Element, number>();
const visibleCallbacks = new WeakMap<Element, () => void>();
let visibility: IntersectionObserver | undefined;
let priorityRevision = 0;
export const mathReadingPriorityRevision = () => priorityRevision;

/** One observer prioritizes the visible formulas without repeated layout reads. */
export function observeMathReadingPriority(element: Element, onVisible?: () => void) {
  if (onVisible) visibleCallbacks.set(element, onVisible);
  priorities.set(element, 1);
  priorityRevision++;
  if (typeof IntersectionObserver !== "undefined") {
    visibility ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const next = entry.isIntersecting ? 2 : 0;
          if (priorities.get(entry.target) !== next) {
            priorities.set(entry.target, next);
            priorityRevision++;
          }
          if (entry.isIntersecting) visibleCallbacks.get(entry.target)?.();
        }
      },
      { rootMargin: "300px" },
    );
    visibility.observe(element);
  }
  return () => {
    visibility?.unobserve(element);
    if (priorities.delete(element)) priorityRevision++;
    visibleCallbacks.delete(element);
  };
}

export const mathReadingPriority = (element: Element) => priorities.get(element) ?? 0;
