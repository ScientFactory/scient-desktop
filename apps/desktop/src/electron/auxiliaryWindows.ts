import type * as Electron from "electron";

// Native windows can be created outside ElectronWindow, including before a trial is requested.
export const auxiliaryWindows = new WeakSet<Electron.BrowserWindow>();
