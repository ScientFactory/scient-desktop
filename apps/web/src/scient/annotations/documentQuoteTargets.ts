import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { getMessages, msg } from "gt-react";
import { useEffect, useRef } from "react";

import { toastManager } from "~/components/ui/toast";

import { markdownQuote, type DocumentQuote } from "./quoteFormat";

/** An open Markdown or LaTeX editor that can take a quote at its cursor. */
export interface DocumentQuoteTarget {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  /** The document's name, for the confirmation. */
  readonly label: string;
  readonly element: () => HTMLElement | null;
  /** False when the editor cannot take it now, such as while read-only. */
  readonly insert: (quote: DocumentQuote) => boolean;
}

interface Registered {
  readonly target: { readonly current: DocumentQuoteTarget | null };
  focusedAt: number;
}

const registered = new Set<Registered>();
let focusOrder = 0;

// Outside the hook: the React Compiler skips a hook that updates a module variable.
function nextFocusOrder(): number {
  focusOrder += 1;
  return focusOrder;
}

function noteFocus(event: FocusEvent): void {
  const node = event.target instanceof Node ? event.target : null;
  for (const entry of registered) {
    if (node && entry.target.current?.element()?.contains(node)) entry.focusedAt = nextFocusOrder();
  }
}

/** Offers this editor to "Quote in my document" while it is mounted; the last one focused wins. */
export function useDocumentQuoteTarget(target: DocumentQuoteTarget | null): void {
  const latest = useRef(target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the registered target current for a quote inserted later
  useEffect(() => {
    latest.current = target;
  });
  const enabled = target !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this editor with the window's quote targets, which track focus across editors
  useEffect(() => {
    if (!enabled) return;
    const entry: Registered = { target: latest, focusedAt: nextFocusOrder() };
    if (registered.size === 0) window.addEventListener("focusin", noteFocus, true);
    registered.add(entry);
    return () => {
      registered.delete(entry);
      if (registered.size === 0) window.removeEventListener("focusin", noteFocus, true);
    };
  }, [enabled]);
}

function latestTarget(environmentId: EnvironmentId, root: string): DocumentQuoteTarget | null {
  const project = normalizeProjectPathForComparison(root);
  let best: Registered | null = null;
  for (const entry of registered) {
    const candidate = entry.target.current;
    if (
      !candidate ||
      candidate.environmentId !== environmentId ||
      normalizeProjectPathForComparison(candidate.root) !== project
    ) {
      continue;
    }
    if (!best || entry.focusedAt > best.focusedAt) best = entry;
  }
  return best?.target.current ?? null;
}

/**
 * Puts a highlighted passage, with its citation, into the document the writer
 * used last in this environment's project. Without an open document, it is copied instead.
 */
export async function quoteInDocument(
  environmentId: EnvironmentId,
  root: string,
  quote: DocumentQuote,
): Promise<void> {
  const target = latestTarget(environmentId, root);
  if (target?.insert(quote)) {
    const m = await getMessages();
    toastManager.add({
      type: "success",
      title: m(msg`Quoted in ${{ document: target.label }}`),
    });
    return;
  }
  // Copy within the click's task; the catalog loads only for the toast.
  const copied = await copyText(markdownQuote(quote).markdown);
  const m = await getMessages();
  if (copied) {
    toastManager.add({
      type: "info",
      title: m(msg("Quote copied")),
      description: m(msg("Open a Markdown or LaTeX document to insert quotes there.")),
    });
  } else {
    toastManager.add({ type: "error", title: m(msg("Couldn't copy the quote")) });
  }
}

/** Starts the copy synchronously; false when it fails, or without a clipboard (insecure context). */
function copyText(text: string): Promise<boolean> {
  try {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}
