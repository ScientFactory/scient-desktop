import { useRouter, useRouterState } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from "react";

// Only UI state for recent history entries in this window. The normal queries
// remain the source of the rows, including after a removal or account change.
interface Visit {
  readonly fields: Map<string, unknown>;
  mountKey?: string;
  position?: { top: number; href: string; neighbor?: string | undefined };
  parent?: { label: string; index: number };
}
const visits = new Map<string, Visit>();
const VisitKey = createContext("");
function visit(key: string): Visit {
  const saved = visits.get(key);
  if (saved) visits.delete(key);
  const entry = saved ?? { fields: new Map<string, unknown>() };
  visits.set(key, entry);
  if (visits.size > 32) visits.delete(visits.keys().next().value!);
  return entry;
}

// During a pending navigation the old list is still mounted. Keep its effects
// on its own entry so they cannot overwrite the incoming item's parent.
function useVisitLocation() {
  return useRouterState({
    select: (state) =>
      state.isLoading && state.resolvedLocation ? state.resolvedLocation : state.location,
  });
}

export function ExtensionVisit({
  environmentId,
  children,
}: {
  environmentId: string;
  children: ReactNode;
}) {
  const router = useRouter();
  // The list can already be interactive while onBeforeLoad's fromLocation
  // still points to the item. Capture the visit that owns the mounted UI.
  const fromLocation = useVisitLocation();
  const key = JSON.stringify([environmentId, fromLocation.state.__TSR_key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- capture the outgoing settings scroller before the router swaps pages
  useLayoutEffect(
    () =>
      router.subscribe("onBeforeLoad", ({ toLocation }) => {
        if (!visits.has(key)) return;
        const current = visit(key);
        // A visit to an unrelated page must not replay an earlier item return.
        delete current.position;
        const nextKey = JSON.stringify([environmentId, toLocation.state.__TSR_key]);
        // Changing the kind filter should not remount a focused toggle or clear a search.
        if (
          fromLocation.pathname === toLocation.pathname &&
          fromLocation.searchStr !== toLocation.searchStr &&
          !fromLocation.pathname.startsWith("/settings/extensions/item/")
        ) {
          if (!visits.has(nextKey)) {
            const next = visit(nextKey);
            next.mountKey = current.mountKey ?? key;
            for (const [field, value] of current.fields) next.fields.set(field, value);
          }
          return;
        }
        if (
          !toLocation.pathname.startsWith("/settings/extensions/item/") ||
          toLocation.state.__TSR_index !== fromLocation.state.__TSR_index + 1
        )
          return;
        const parent = current.parent;
        if (!parent) return;
        // Carry the list through a service → plugin drill-down as well.
        visit(nextKey).parent = parent;
        if (parent.index !== fromLocation.state.__TSR_index) return;
        const scroller = document.querySelector("[data-settings-page-scroll]");
        if (!scroller) return;
        const links = rowLinks(scroller);
        // Match Link in both desktop hash history and web history.
        const href = router.history.createHref(toLocation.publicHref);
        const index = links.findIndex((link) => link.getAttribute("href") === href);
        current.position = {
          top: scroller.scrollTop,
          href,
          neighbor:
            index < 0
              ? undefined
              : ((links[index + 1] ?? links[index - 1])?.getAttribute("href") ?? undefined),
        };
      }),
    [environmentId, fromLocation, key, router],
  );
  return (
    <VisitKey key={visits.get(key)?.mountKey ?? key} value={key}>
      {children}
    </VisitKey>
  );
}

export function useListState<T>(field: string, initial: T, scope = "") {
  const key = useContext(VisitKey);
  const [value, setValue] = useState<T>(() => {
    const saved = visits.get(key)?.fields.get(field) as { scope: string; value: T } | undefined;
    return saved?.scope === scope ? saved.value : initial;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep this window's history entry in sync with the committed list controls
  useLayoutEffect(() => {
    if (key) visit(key).fields.set(field, { scope, value });
  }, [field, key, scope, value]);
  return [value, setValue] as const;
}

function rowLinks(scroller: Element) {
  return Array.from(scroller.querySelectorAll<HTMLAnchorElement>("[data-extension-row] a[href]"));
}

export function useRememberListPage(label: string) {
  const key = useContext(VisitKey);
  const index = useVisitLocation().state.__TSR_index;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep the router's return label current when a store name arrives
  useLayoutEffect(() => {
    if (key) visit(key).parent = { label, index };
  }, [key, label, index]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore DOM scroll and focus as provider rows arrive
  useLayoutEffect(() => {
    const position = visits.get(key)?.position;
    const scroller = document.querySelector("[data-settings-page-scroll]");
    if (!position || !scroller) return;
    // Rows may arrive in several batches. Never take focus back after the
    // user has already started navigating the restored page.
    const controller = new AbortController();
    const observer = new MutationObserver(restore);
    function stop() {
      observer.disconnect();
      controller.abort();
      window.clearTimeout(neighborTimer);
      window.clearTimeout(timer);
    }
    function restore() {
      if (!scroller || !position) return;
      const links = rowLinks(scroller);
      const match = links.find((link) => link.getAttribute("href") === position.href);
      const row =
        match ??
        (allowNeighbor
          ? links.find((link) => link.getAttribute("href") === position.neighbor)
          : undefined);
      if (row) {
        scroller.scrollTop = position.top;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ block: "nearest" });
      }
      if (match) stop();
    }
    let allowNeighbor = false;
    const neighborTimer = window.setTimeout(() => {
      allowNeighbor = true;
      restore();
    }, 1000);
    const timer = window.setTimeout(stop, 10000);
    for (const event of ["pointerdown", "keydown", "wheel"])
      document.addEventListener(event, stop, { signal: controller.signal });
    observer.observe(scroller, { childList: true, subtree: true });
    restore();
    return stop;
  }, [key]);
}

export function useListParent() {
  const key = useContext(VisitKey);
  const router = useRouter();
  const parent = visits.get(key)?.parent;
  const index = useVisitLocation().state.__TSR_index;
  const steps = parent ? index - parent.index : 0;
  return parent && steps > 0
    ? { label: parent.label, back: () => router.history.go(-steps) }
    : null;
}
