import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { createContext, useId, useRef, useState, type RefObject } from "react";
import { composerFloatingLayerProps } from "../../components/chat/composerEventScope";

export interface ModelPickerOverlay {
  instanceId: ProviderInstanceId | null;
  pickerTriggerRef: RefObject<HTMLButtonElement | null>;
  setInstanceId: (instanceId: ProviderInstanceId | null) => void;
}

/**
 * The picker, and the composer's setup note, retain their setup owner while an owned,
 * portaled dialog has focus.
 */
export const ModelPickerOverlayContext = createContext<ModelPickerOverlay | null>(null);

/** Shared ownership for the regular model picker and the first-connection picker. */
export function useModelPickerOverlay(composerOwned: boolean) {
  const [instanceId, setInstanceId] = useState<ProviderInstanceId | null>(null);
  const instanceRef = useRef<ProviderInstanceId | null>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const setOverlayInstance = (next: ProviderInstanceId | null) => {
    instanceRef.current = next;
    setInstanceId(next);
  };
  const context = { instanceId, pickerTriggerRef, setInstanceId: setOverlayInstance };
  const scrollScope = { id, ...(composerOwned ? { portalProps: composerFloatingLayerProps } : {}) };
  return { context, instanceRef, pickerTriggerRef, scrollScope };
}
