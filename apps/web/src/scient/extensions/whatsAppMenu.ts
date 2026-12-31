import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { msg } from "gt-react";
import { create } from "zustand";

import type { MessageResolver } from "../../i18n/messages";
import { readWhatsAppTalkStatus } from "./whatsAppTalkState";

/** The thread whose "Connect to WhatsApp…" dialog is open. */
export const useWhatsAppConnectRequest = create<{ readonly threadRef: ScopedThreadRef | null }>(
  () => ({ threadRef: null }),
);

export type WhatsAppMenuId = "whatsapp-connect";

/** "Connect to WhatsApp…" for a thread, where Talk to Scient is on. */
export function whatsAppMenuItem(
  threadRef: ScopedThreadRef,
  resolve: MessageResolver,
): ContextMenuItem<WhatsAppMenuId> | null {
  return readWhatsAppTalkStatus(threadRef.environmentId)?.enabled
    ? {
        id: "whatsapp-connect",
        label: resolve(msg("Connect to WhatsApp…")),
        icon: "message-square",
      }
    : null;
}

export function handleWhatsAppMenuAction(
  action: string | null,
  threadRef: ScopedThreadRef,
): boolean {
  if (action !== "whatsapp-connect") return false;
  useWhatsAppConnectRequest.setState({ threadRef });
  return true;
}
