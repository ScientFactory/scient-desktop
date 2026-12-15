import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";
import {
  readLocalStorageValue,
  writeLocalStorageValue,
  subscribeLocalStorageKey,
} from "../../hooks/useLocalStorage";
import { resolveStorage } from "../../lib/storage";

/** A secondary window never replaces the primary window's restart state. */
export function layoutStorage() {
  try {
    if (typeof window !== "undefined") {
      return resolveStorage(
        window.desktopBridge?.additionalAppWindow ? window.sessionStorage : window.localStorage,
      );
    }
  } catch {
    // An unavailable storage area leaves the window usable in memory.
  }
  return resolveStorage(undefined);
}

const cache = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

/** The last choice seeds a new window. Existing windows only follow their own controls. */
export function useWindowPreference<T, E>(
  key: string,
  initial: T,
  schema: Schema.Codec<T, E>,
): [T, (next: T | ((before: T) => T)) => void] {
  const desktop =
    typeof window !== "undefined" && window.desktopBridge?.additionalAppWindow !== undefined;
  const encode = Schema.encodeSync(Schema.fromJsonString(schema));
  const decode = Schema.decodeSync(Schema.fromJsonString(schema));
  const read = () => {
    const saved = desktop ? cache.get(key) : undefined;
    if (saved !== undefined) return saved;
    const value = encode(readLocalStorageValue(key, initial, schema));
    if (desktop) cache.set(key, value);
    return value;
  };
  const subscribe = (fn: () => void) => {
    if (!desktop) return subscribeLocalStorageKey(key, fn);
    const group = listeners.get(key) ?? new Set();
    listeners.set(key, group);
    group.add(fn);
    return () => {
      group.delete(fn);
      if (!group.size) listeners.delete(key);
    };
  };
  const value = useSyncExternalStore(subscribe, read, read);
  return [
    decode(value),
    (next) => {
      const resolved =
        typeof next === "function" ? (next as (before: T) => T)(decode(read())) : next;
      if (desktop) cache.set(key, encode(resolved));
      writeLocalStorageValue(key, resolved, initial, schema);
      if (desktop) listeners.get(key)?.forEach((fn) => fn());
    },
  ];
}
