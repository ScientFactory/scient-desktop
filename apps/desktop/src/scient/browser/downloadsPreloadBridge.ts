import type { DesktopBrowserDownloadsBridge } from "@t3tools/contracts/scient/browserDownloads";
import type { IpcRenderer } from "electron";

import {
  BROWSER_DOWNLOADS_CHANGED_CHANNEL,
  BROWSER_DOWNLOADS_CHANNEL,
} from "../../ipc/channels.ts";

export const makeBrowserDownloadsBridge = (
  ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
): DesktopBrowserDownloadsBridge => ({
  request: (request) => ipc.invoke(BROWSER_DOWNLOADS_CHANNEL, request),
  onChanged: (listener) => {
    const handler = () => listener();
    ipc.on(BROWSER_DOWNLOADS_CHANGED_CHANNEL, handler);
    return () => ipc.removeListener(BROWSER_DOWNLOADS_CHANGED_CHANNEL, handler);
  },
});
