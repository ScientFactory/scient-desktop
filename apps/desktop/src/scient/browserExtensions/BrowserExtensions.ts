// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron sessions and their extensions are plain promises.
import * as NodePath from "node:path";
import type { DesktopBrowserExtension } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import type * as Electron from "electron";

import { previewTab, previewTabs } from "../multiWindow/previewTabs.ts";
import { EXTENSION_CATALOG, type CatalogExtension } from "./catalog.ts";
import type { ChromeApi, ChromeApiHost } from "./chromeApi.ts";
import { deletePackage, installedPackage, installPackage } from "./package.ts";
import { makeExtensionState, type ExtensionProfile, type ExtensionStatus } from "./state.ts";

/** How long a page may wait for its profile's extensions; past it, it opens without them. */
const PREPARE_MS = 1_500;

export interface BrowserExtensionsOptions extends ChromeApiHost {
  readonly stateDir: string;
  readonly download: (url: string) => Promise<Response>;
  readonly warn: (message: string, cause: unknown) => void;
  readonly catalog?: ReadonlyArray<CatalogExtension>;
  readonly makeApi: (session: Electron.Session, host: ChromeApiHost) => Promise<ChromeApi>;
}

interface Running {
  readonly profile: ExtensionProfile;
  readonly api: Promise<ChromeApi>;
  readonly loaded: Set<string>;
  readonly failed: Set<string>;
  /** Changes to one session run one at a time. */
  queue: Promise<unknown>;
}

/** Chrome extensions in Scient's browser: which profile has which, and their life in a session. */
export function makeBrowserExtensions(options: BrowserExtensionsOptions) {
  const catalog = options.catalog ?? EXTENSION_CATALOG;
  const root = NodePath.join(options.stateDir, "browser-extensions");
  const state = makeExtensionState(options.stateDir);
  const running = new Map<Electron.Session, Running>();
  let packages: Promise<unknown> = Promise.resolve();

  const isOn = (profile: ExtensionProfile, extension: CatalogExtension) =>
    !extension.withdrawn && state.status(profile, extension.id) === "on";

  const runtime = (session: Electron.Session, profile: ExtensionProfile) => {
    let current = running.get(session);
    if (!current) {
      const api = options.makeApi(session, options);
      // Each use sees the failure for itself; a page never does.
      api.catch(() => running.delete(session));
      current = { profile, api, loaded: new Set(), failed: new Set(), queue: Promise.resolve() };
      running.set(session, current);
    }
    return current;
  };
  const inTurn = <A>(current: Running, work: (api: ChromeApi) => Promise<A>) => {
    const next = current.queue.then(async () => work(await current.api));
    current.queue = next.catch(() => undefined);
    return next;
  };
  /** Package folders are shared by every profile, so they change one at a time too. */
  const inPackages = <A>(work: () => Promise<A>) => {
    const next = packages.then(work);
    packages = next.catch(() => undefined);
    return next;
  };

  /** Loads its package, fetching one that is missing, damaged, or newly pinned by an update. */
  const start = async (api: ChromeApi, extension: CatalogExtension) => {
    const folder = await inPackages(() => installedPackage(root, extension));
    try {
      if (folder) return await api.load(extension.id, folder);
    } catch {
      // Replaced below.
    }
    const fresh = await inPackages(() => installPackage(root, extension, options.download));
    await api.load(extension.id, fresh);
  };

  /** Brings a session to what its profile says now, whatever was asked for before. */
  const apply = (session: Electron.Session, profile: ExtensionProfile) => {
    const current = runtime(session, profile);
    return inTurn(current, async (api) => {
      for (const extension of catalog) {
        const { id } = extension;
        if (!isOn(profile, extension)) {
          api.unload(id);
          current.loaded.delete(id);
          current.failed.delete(id);
          continue;
        }
        if (current.loaded.has(id)) continue;
        try {
          await start(api, extension);
          // It may have been turned off while it loaded.
          if (!isOn(profile, extension)) {
            api.unload(id);
            continue;
          }
          current.loaded.add(id);
          current.failed.delete(id);
        } catch (error) {
          current.failed.add(id);
          options.warn(`${extension.name} did not start`, error);
        }
      }
    }).finally(options.onChange);
  };

  /** The extension's own data goes with it, from a session where it is loaded for that moment. */
  const erase = (
    session: Electron.Session,
    profile: ExtensionProfile,
    extension: CatalogExtension,
  ) => {
    const { id } = extension;
    const current = runtime(session, profile);
    return inTurn(current, async (api) => {
      try {
        await start(api, extension);
        await api.clearStorage(id);
      } finally {
        api.unload(id);
        current.loaded.delete(id);
        current.failed.delete(id);
      }
      await session.clearStorageData({ origin: `chrome-extension://${id}` });
    });
  };

  return {
    /** Before a page of the profile opens. Costs nothing for a profile with nothing on. */
    async prepare(session: Electron.Session, profile: ExtensionProfile): Promise<void> {
      const current = running.get(session);
      // One that failed is not tried for every page; choosing it again, or a restart, does.
      const waiting = ({ id }: CatalogExtension) =>
        !current?.loaded.has(id) && !current?.failed.has(id);
      if (!catalog.some((extension) => isOn(profile, extension) && waiting(extension))) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        apply(session, profile).catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, PREPARE_MS);
        }),
      ]);
      clearTimeout(timer);
    },

    async list(
      session: Electron.Session,
      profile: ExtensionProfile,
      tabId: string | undefined,
    ): Promise<ReadonlyArray<DesktopBrowserExtension>> {
      const current = running.get(session);
      const guest = tabId === undefined ? undefined : previewTab(tabId)?.guest;
      const api = current && (await current.api.catch(() => undefined));
      const listed: DesktopBrowserExtension[] = [];
      for (const extension of catalog) {
        const { id, name } = extension;
        const status = state.status(profile, id);
        if (extension.withdrawn && status === "absent") continue;
        const action =
          status === "on" && current?.loaded.has(id)
            ? await api?.action(id, guest?.session === session ? guest : undefined)
            : undefined;
        listed.push({
          id,
          name,
          status: extension.withdrawn ? "off" : status,
          ...(status === "on" && current?.failed.has(id) ? { failed: true } : {}),
          ...(action ? { action } : {}),
        });
      }
      return listed;
    },

    /** Resolves whether the change took; one that didn't leaves the profile as it was. */
    async set(
      session: Electron.Session,
      profile: ExtensionProfile,
      id: string,
      status: ExtensionStatus,
    ): Promise<boolean> {
      const extension = catalog.find((entry) => entry.id === id);
      if (!extension || (status === "on" && extension.withdrawn)) return false;
      const before = state.status(profile, id);
      try {
        if (status === "absent") {
          await erase(session, profile, extension);
          state.set(profile, id, "absent");
          // Another profile may still run it, and Windows keeps a loaded folder's files.
          if (!state.used(id))
            await inPackages(() => deletePackage(root, extension)).catch(() => undefined);
          options.onChange();
          return true;
        }
        state.set(profile, id, status);
        await apply(session, profile);
        if (status === "off" || running.get(session)?.loaded.has(id)) return true;
        // A start that failed doesn't stay on, unless it already was.
        if (before !== "on") {
          state.set(profile, id, before);
          await apply(session, profile);
        }
        return false;
      } catch (error) {
        options.warn(`${extension.name} did not change`, error);
        options.onChange();
        return false;
      }
    },

    reloadPages(session: Electron.Session) {
      for (const { guest } of previewTabs()) if (guest.session === session) guest.reload();
    },

    async press(tabId: string, id: string, anchor: Electron.Rectangle) {
      const tab = previewTab(tabId);
      const current = tab && running.get(tab.guest.session);
      if (!tab || !current?.loaded.has(id)) return;
      (await current.api).activate(id, tab, anchor);
    },

    /** Its data is about to be erased whole: nothing of an extension may be running there. */
    async release(session: Electron.Session) {
      const current = running.get(session);
      if (!current) return;
      await inTurn(current, async (api) => {
        for (const id of current.loaded) api.unload(id);
        current.loaded.clear();
      }).catch(() => undefined);
    },
  };
}
export type BrowserExtensions = ReturnType<typeof makeBrowserExtensions>;
