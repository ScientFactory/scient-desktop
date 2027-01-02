import type * as Electron from "electron";

import { accountsSessionIdentity } from "../accounts/sessionIdentity.ts";
import { previewTabs } from "../multiWindow/previewTabs.ts";
import { browserExtensions } from "./current.ts";
import { isExtensionId } from "./store.ts";
import { STORE_ORIGIN, storePageInfo } from "./storePage.ts";

/**
 * What the Chrome Web Store's page asks, from a tab: only its own top page, in a profile that
 * keeps its data. Pressing "Add to Chrome" there is the person's choice, as the menu's is.
 */
export async function answerStorePage(event: Electron.IpcMainInvokeEvent, raw: unknown) {
  const tab = previewTabs().find(({ guest }) => guest === event.sender);
  const frame = event.senderFrame;
  const identity = tab && accountsSessionIdentity(tab.guest.session);
  const extensions = browserExtensions();
  if (!tab || !frame || frame !== event.sender.mainFrame || frame.origin !== STORE_ORIGIN)
    return undefined;
  const { action, id, on, manifest } = (raw ?? {}) as Record<string, unknown>;
  if (!extensions || !identity?.persistent)
    return action === "status" ? "blocked_by_policy" : undefined;
  const { session } = tab.guest;
  const profile = { environmentId: identity.environmentId, profileId: identity.profileId };
  const added = await extensions.added(session, profile);
  if (action === "added") return added.map(storePageInfo);
  if (typeof id !== "string" || !isExtensionId(id)) return undefined;
  const has = added.find((each) => each.id === id);
  if (action === "status") {
    if (has) return has.on ? "enabled" : "disabled";
    const version =
      typeof manifest === "string" ? /"manifest_version"\s*:\s*(\d+)/.exec(manifest) : null;
    return version && version[1] !== "3" ? "deprecated_manifest_version" : "installable";
  }
  if (action === "add") {
    if (!(await extensions.set(session, profile, id, "on"))) return undefined;
    const now = (await extensions.added(session, profile)).find((each) => each.id === id);
    return now && storePageInfo(now);
  }
  if (action === "set")
    return await extensions.set(session, profile, id, on === true ? "on" : "off");
  if (action === "remove") return await extensions.set(session, profile, id, "absent");
  return undefined;
}
