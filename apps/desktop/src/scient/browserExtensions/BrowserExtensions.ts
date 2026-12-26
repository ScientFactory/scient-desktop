// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron sessions and their extensions are plain promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { DesktopBrowserExtension } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import type * as Electron from "electron";

import { previewTab, previewTabs } from "../multiWindow/previewTabs.ts";
import { EXTENSION_CATALOG, type CatalogExtension } from "./catalog.ts";
import type { ChromeApi, ChromeApiHost } from "./chromeApi.ts";
import { deletePackage, installedPackage, installPackage, removeFolder } from "./package.ts";
import { makeExtensionState, type ExtensionProfile, type ExtensionStatus } from "./state.ts";

const settingsFolders = (session: Electron.Session, id: string) =>
  session.storagePath
    ? ["Local", "Sync"].map((kind) =>
        NodePath.join(session.storagePath!, `${kind} Extension Settings`, id),
      )
    : [];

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
  readonly profile: string;
  readonly api: Promise<ChromeApi>;
  readonly loaded: Set<string>;
  readonly failed: Set<string>;
  /** Loaded at some point since the app started, so its storage may still be open. */
  readonly opened: Set<string>;
}

const keyOf = ({ environmentId, profileId }: ExtensionProfile) =>
  JSON.stringify([environmentId, profileId]);

/**
 * Chrome extensions in Scient's browser: which profile has which, and their life in its sessions.
 * A profile has several sessions while a Clear can be undone; what it says holds for all of them.
 */
export function makeBrowserExtensions(options: BrowserExtensionsOptions) {
  const catalog = options.catalog ?? EXTENSION_CATALOG;
  const root = NodePath.join(options.stateDir, "browser-extensions");
  const state = makeExtensionState(options.stateDir);
  const running = new Map<Electron.Session, Running>();
  /** Packages already fetched again since the app started; a second damage is not a download's. */
  const repaired = new Set<string>();

  const turns = new Map<string, Promise<unknown>>();
  /** One at a time: a profile's changes, and the package folders every profile shares. */
  const inTurn = <A>(key: string, work: () => Promise<A>): Promise<A> => {
    const next = (turns.get(key) ?? Promise.resolve()).then(work);
    const done = next.catch(() => undefined);
    turns.set(key, done);
    void done.then(() => turns.get(key) === done && turns.delete(key));
    return next;
  };
  const inPackages = <A>(work: () => Promise<A>) => inTurn("packages", work);

  const isOn = (profile: ExtensionProfile, extension: CatalogExtension) =>
    !extension.withdrawn && state.status(profile, extension.id) === "on";

  const runtime = (session: Electron.Session, profile: ExtensionProfile) => {
    let current = running.get(session);
    if (!current) {
      const api = options.makeApi(session, options);
      // Each use sees the failure for itself; a page never does.
      api.catch(() => running.delete(session));
      current = {
        profile: keyOf(profile),
        api,
        loaded: new Set(),
        failed: new Set(),
        opened: new Set(),
      };
      running.set(session, current);
    }
    return current;
  };
  const sessionsOf = (profile: ExtensionProfile) =>
    [...running].filter(([, each]) => each.profile === keyOf(profile));

  /** Loads its package, fetching one that is missing, damaged, or newly pinned by an update. */
  const start = async (current: Running, extension: CatalogExtension) => {
    const { id } = extension;
    const api = await current.api;
    const fetched = () => installPackage(root, extension, options.download);
    const folder = await inPackages(
      async () => (await installedPackage(root, extension)) ?? (await fetched()),
    );
    current.opened.add(id);
    try {
      await api.load(id, folder);
    } catch (error) {
      const fresh = await inPackages(async () => {
        // Another profile may have repaired it meanwhile, or be running it.
        if (repaired.has(id)) return folder;
        if ([...running.values()].some(({ loaded }) => loaded.has(id))) throw error;
        const replaced = await fetched();
        repaired.add(id);
        return replaced;
      });
      await api.load(id, fresh);
    }
    current.loaded.add(id);
  };

  const stop = async (current: Running, id: string) => {
    if (current.loaded.delete(id)) (await current.api).unload(id);
    current.failed.delete(id);
  };

  /** Starts what the profile has on in this session, and stops what it doesn't in any of its. */
  const apply = async (session: Electron.Session, profile: ExtensionProfile, retry: boolean) => {
    for (const extension of catalog) {
      const { id, name } = extension;
      if (!isOn(profile, extension)) {
        for (const [, each] of sessionsOf(profile)) await stop(each, id);
        continue;
      }
      const current = runtime(session, profile);
      if (current.loaded.has(id) || (!retry && current.failed.has(id))) continue;
      try {
        await start(current, extension);
        current.failed.delete(id);
      } catch (error) {
        current.failed.add(id);
        options.warn(`${name} did not start`, error);
      }
    }
    options.onChange();
  };

  /**
   * Its own data goes with it. One that ran since the app started is asked to clear it, as its
   * storage may be open; for any other the files go, and nothing has to start.
   */
  const erase = async (session: Electron.Session, current: Running | undefined, id: string) => {
    if (current?.opened.has(id)) {
      const api = await current.api;
      try {
        const extension = catalog.find((entry) => entry.id === id);
        const folder = extension && (await inPackages(() => installedPackage(root, extension)));
        if (folder) await api.load(id, folder);
        if (folder || current.loaded.has(id)) await api.clearStorage(id);
      } catch (error) {
        options.warn("An extension's settings could not be cleared by itself", error);
      }
      api.unload(id);
      current.loaded.delete(id);
      current.failed.delete(id);
    }
    for (const folder of settingsFolders(session, id)) await removeFolder(folder);
    await session.clearStorageData({ origin: `chrome-extension://${id}` });
  };

  /**
   * What a removal could not delete goes before the extension starts again: Chromium may have
   * cleared part of it, and an extension on half a database never answers.
   */
  const finishRemoval = async (
    session: Electron.Session,
    current: Running | undefined,
    extension: CatalogExtension,
  ) => {
    const left = await Promise.all(
      settingsFolders(session, extension.id).map((folder) =>
        NodeFSP.access(folder).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (!left.includes(true)) return;
    // Only the extension itself can make Chromium give up a database it failed to clear.
    if (current?.opened.has(extension.id))
      await inPackages(
        async () =>
          (await installedPackage(root, extension)) ??
          (await installPackage(root, extension, options.download)),
      );
    await erase(session, current, extension.id);
  };

  /** A package no profile has any more. */
  const dropUnused = async () => {
    for (const extension of catalog)
      if (!state.used(extension.id))
        await inPackages(async () => {
          repaired.delete(extension.id);
          await deletePackage(root, extension);
        }).catch(() => undefined);
  };

  return {
    /** Before a page of the profile opens. Costs nothing for a profile with nothing on. */
    async prepare(session: Electron.Session, profile: ExtensionProfile): Promise<void> {
      const current = running.get(session);
      const settled = (extension: CatalogExtension) => {
        const { id } = extension;
        // One that failed is not tried for every page; choosing it again, or a restart, does.
        return isOn(profile, extension)
          ? current?.loaded.has(id) || current?.failed.has(id)
          : !current?.loaded.has(id);
      };
      if (catalog.every(settled)) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        inTurn(keyOf(profile), () => apply(session, profile, false)).catch(() => undefined),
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
      return await inTurn(keyOf(profile), async () => {
        const before = state.status(profile, id);
        const sessions = new Map<Electron.Session, Running | undefined>(sessionsOf(profile));
        if (!sessions.has(session)) sessions.set(session, undefined);
        if (before === "absent" && status === "on")
          try {
            for (const [each, current] of sessions) await finishRemoval(each, current, extension);
          } catch (error) {
            await dropUnused();
            throw error;
          }
        state.set(profile, id, status);
        if (status === "absent") {
          for (const [each, current] of sessions)
            await erase(each, current, id).catch((error: unknown) =>
              options.warn(`Some of ${extension.name}'s data stayed`, error),
            );
          await dropUnused();
          options.onChange();
          return true;
        }
        await apply(session, profile, true);
        if (status === "off" || running.get(session)?.loaded.has(id)) return true;
        // A start that failed doesn't stay on, unless it already was.
        if (before !== "on") {
          state.set(profile, id, before);
          await apply(session, profile, false);
        }
        return false;
      }).catch((error: unknown) => {
        options.warn(`${extension.name} did not change`, error);
        options.onChange();
        return false;
      });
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

    /**
     * The session's data is about to be erased whole, for good: nothing of an extension may be
     * running there. `removed` when the profile itself is gone, not only what a Clear left.
     */
    async release(session: Electron.Session, profile: ExtensionProfile, removed: boolean) {
      await inTurn(keyOf(profile), async () => {
        const current = running.get(session);
        for (const { id } of catalog) await erase(session, current, id);
        running.delete(session);
        (await current?.api)?.dispose();
        if (!removed) return;
        state.forget(profile);
        await dropUnused();
      }).catch((error: unknown) => options.warn("A profile's extensions did not stop", error));
    },
  };
}
export type BrowserExtensions = ReturnType<typeof makeBrowserExtensions>;
