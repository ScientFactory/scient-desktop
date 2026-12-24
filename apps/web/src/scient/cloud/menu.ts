import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { openShareLinkDialog } from "./shareDialogState";
import { hasCloudAccount } from "./useCloudAccount";

export type ShareLinkMenuId = "share" | "share-link";

/**
 * One Share item in the thread menu: a submenu when both a lasting link and a live guest are
 * possible, otherwise whichever one is.
 */
export function shareMenuItems(
  canShareWithGuest: boolean,
  resolve: MessageResolver,
): ReadonlyArray<ContextMenuItem<ShareLinkMenuId | "share-guest">> {
  const canShareLink = hasCloudAccount();
  if (canShareLink && canShareWithGuest) {
    return [
      {
        id: "share",
        label: resolve(msg({ context: "verb, share the thread" })`Share`),
        icon: "user-plus",
        children: [
          { id: "share-link", label: resolve(msg({ context: "share by link" })`Link…`) },
          { id: "share-guest", label: resolve(msg("Invite people…")) },
        ],
      },
    ];
  }
  if (canShareLink) return [{ id: "share-link", label: resolve(msg("Share link…")), icon: "link" }];
  if (canShareWithGuest)
    return [{ id: "share-guest", label: resolve(msg("Invite people…")), icon: "user-plus" }];
  return [];
}

export function handleShareLinkMenuAction(
  action: string | null,
  threadRef: ScopedThreadRef,
): boolean {
  if (action !== "share-link") return false;
  openShareLinkDialog(threadRef);
  return true;
}
