import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type { IpcRenderer } from "electron";

import {
  CLIENT_SETTINGS_CHANGED_CHANNEL,
  CONNECTION_CATALOG_CHANGED_CHANNEL,
  PREVIEW_SURFACE_CHANNEL,
  WINDOW_THREAD_CHANNEL,
  LOCATE_TAB_DROP_CHANNEL,
  OPEN_NEW_WINDOW_CHANNEL,
} from "../../ipc/channels.ts";

export function makeMultiWindowBridge(
  ipc: Pick<IpcRenderer, "invoke" | "on" | "removeListener">,
): Pick<
  DesktopBridge,
  | "onPreviewSurfacePress"
  | "previewSurface"
  | "setWindowThread"
  | "receivesPreviewReveal"
  | "locateTabDrop"
  | "additionalAppWindow"
  | "openNewWindow"
  | "onClientSettingsChanged"
  | "onConnectionCatalogChanged"
> {
  return {
    setWindowThread: (key) => ipc.invoke(WINDOW_THREAD_CHANNEL, { key }),
    receivesPreviewReveal: async (key, request) =>
      Boolean(await ipc.invoke(WINDOW_THREAD_CHANNEL, { key, request })),
    locateTabDrop: (point) => ipc.invoke(LOCATE_TAB_DROP_CHANNEL, point),
    onPreviewSurfacePress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, lease: unknown) => {
        if (typeof lease === "string") listener(lease);
      };
      ipc.on(PREVIEW_SURFACE_CHANNEL, handler);
      return () => ipc.removeListener(PREVIEW_SURFACE_CHANNEL, handler);
    },
    previewSurface: (request) => ipc.invoke(PREVIEW_SURFACE_CHANNEL, request),
    additionalAppWindow: process.argv.includes("--scient-additional-window"),
    openNewWindow: (route, options) =>
      ipc.invoke(OPEN_NEW_WINDOW_CHANNEL, {
        route,
        atCursor: options?.atCursor,
        ...(options?.dropPoint ? { dropPoint: options.dropPoint } : {}),
      }),
    onClientSettingsChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, settings: unknown) => {
        if (typeof settings !== "object" || settings === null) return;
        listener(settings as Parameters<typeof listener>[0]);
      };
      ipc.on(CLIENT_SETTINGS_CHANGED_CHANNEL, handler);
      return () => ipc.removeListener(CLIENT_SETTINGS_CHANGED_CHANNEL, handler);
    },
    onConnectionCatalogChanged: (listener) => {
      const handler = () => listener();
      ipc.on(CONNECTION_CATALOG_CHANGED_CHANNEL, handler);
      return () => ipc.removeListener(CONNECTION_CATALOG_CHANGED_CHANNEL, handler);
    },
  };
}
