import * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import {
  getLocalStorageItem,
  useLocalStorage,
  writeLocalStorageValue,
} from "../../hooks/useLocalStorage";

export const FORMATTING_ROW_VISIBLE_KEY = "scient:writing:formatting-row-visible";

// The choice for this session when storage refused it, so the toggle still works.
let unsavedChoice: boolean | null = null;
const unsavedChoiceListeners = new Set<() => void>();

function subscribeUnsavedChoice(listener: () => void) {
  unsavedChoiceListeners.add(listener);
  return () => unsavedChoiceListeners.delete(listener);
}

function getUnsavedChoice() {
  return unsavedChoice;
}

function storedChoice(): boolean | null {
  try {
    return getLocalStorageItem(FORMATTING_ROW_VISIBLE_KEY, Schema.Boolean);
  } catch {
    return null;
  }
}

/**
 * Whether the formatting row of the Markdown and LaTeX Visual editors is shown. One choice for
 * both editors and every document, kept across restarts; hidden until the user opens it.
 */
export function useFormattingRowVisible(): readonly [boolean, (visible: boolean) => void] {
  const [stored] = useLocalStorage(FORMATTING_ROW_VISIBLE_KEY, false, Schema.Boolean);
  const unsaved = useSyncExternalStore(subscribeUnsavedChoice, getUnsavedChoice, getUnsavedChoice);
  const setVisible = (visible: boolean) => {
    writeLocalStorageValue(FORMATTING_ROW_VISIBLE_KEY, visible, false, Schema.Boolean);
    const next = storedChoice() === visible ? null : visible;
    if (next === unsavedChoice) return;
    unsavedChoice = next;
    for (const listener of unsavedChoiceListeners) listener();
  };
  return [unsaved ?? stored, setVisible];
}
