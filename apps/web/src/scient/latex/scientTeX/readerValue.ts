// A scroll can advance the page counter many times during one draft edit.
// Only reader controls subscribe. The scroll owner still validates the current
// plan and resolves a requested page against the current editor.
export function readerValue<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(next: T) {
      if (value === next) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}
