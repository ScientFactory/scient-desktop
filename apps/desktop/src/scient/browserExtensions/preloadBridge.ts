import type { DesktopBrowserExtensionsBridge } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import type { IpcRenderer } from "electron";

import {
  BROWSER_EXTENSIONS_CHANGED_CHANNEL,
  BROWSER_EXTENSIONS_CHANNEL,
} from "../../ipc/channels.ts";

export const makeBrowserExtensionsBridge = (
  ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
): DesktopBrowserExtensionsBridge => ({
  list: (input) => ipc.invoke(BROWSER_EXTENSIONS_CHANNEL, { action: "list", ...input }),
  set: (input) => ipc.invoke(BROWSER_EXTENSIONS_CHANNEL, { action: "set", ...input }),
  reloadPages: (input) => ipc.invoke(BROWSER_EXTENSIONS_CHANNEL, { action: "reload", ...input }),
  press: (input) => ipc.invoke(BROWSER_EXTENSIONS_CHANNEL, { action: "press", ...input }),
  onChange: (listener) => {
    const handler = () => listener();
    ipc.on(BROWSER_EXTENSIONS_CHANGED_CHANNEL, handler);
    return () => ipc.removeListener(BROWSER_EXTENSIONS_CHANGED_CHANNEL, handler);
  },
});
