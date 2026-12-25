import {
  makeBrowserExtensions,
  type BrowserExtensions,
  type BrowserExtensionsOptions,
} from "./BrowserExtensions.ts";

let current: BrowserExtensions | undefined;

/** The app's one set of browser extensions; none before the app has installed its IPC. */
export const browserExtensions = () => current;
export const startBrowserExtensions = (options: BrowserExtensionsOptions) => {
  current = makeBrowserExtensions(options);
};
