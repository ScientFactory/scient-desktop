// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Electron sessions and their extensions are plain promises.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { DesktopBrowserExtension } from "@t3tools/contracts/scient/desktopBrowserExtensions";
import type * as Electron from "electron";

import { previewTab, previewTabs } from "../multiWindow/previewTabs.ts";
import type { ChromeApi, ChromeApiHost } from "./chromeApi.ts";
import {
  deleteOtherVersions,
  deletePackage,
  installedPackages,
  installPackage,
  refreshPageScript,
  removeFolder,
  type InstalledPackage,
} from "./package.ts";
import { forgetRan } from "./ranVersions.ts";
import { RECOMMENDED_EXTENSIONS } from "./recommended.ts";
import { makeExtensionState, type ExtensionProfile, type ExtensionStatus } from "./state.ts";
import {
  compareVersions,
  isExtensionId,
  storePackage,
  storeVersions,
  type Download,
} from "./store.ts";

const settingsFolders = (session: Electron.Session, id: string) =>
  session.storagePath
    ? ["Local", "Sync"].map((kind) =>
        NodePath.join(session.storagePath!, `${kind} Extension Settings`, id),
      )
    : [];

/** How long a page may wait for its profile's extensions; past it, it opens without them. */
const PREPARE_MS = 1_500;

export interface BrowserExtensionsOptions extends ChromeApiHost {
  readonly download: Download;
  /** The browser's Chrome version, which the store answers for. */
  readonly chromeVersion: string;
  readonly recommended?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Lets the Chrome Web Store's page in this session add extensions to its profile. */
  readonly offerStore: (session: Electron.Session) => void;
  readonly makeApi: (session: Electron.Session, host: ChromeApiHost) => Promise<ChromeApi>;
}

interface Running {
  readonly profile: string;
  readonly api: Promise<ChromeApi>;
  readonly loaded: Set<string>;
  /** About to load: the copy chosen for it stays until it has, or has failed. */
  readonly starting: Set<string>;
  readonly failed: Set<string>;
  /**
   * Loaded at some point since the app started, so its storage may still be open; each with the
   * copy that ran last.
   */
  readonly opened: Map<string, InstalledPackage>;
}

const keyOf = ({ environmentId, profileId }: ExtensionProfile) =>
  JSON.stringify([environmentId, profileId]);

/**
 * Chrome extensions in Scient's browser: which profile has which, and their life in its sessions.
 * A profile has several sessions while a Clear can be undone; what it says holds for all of them.
 */
export function makeBrowserExtensions(options: BrowserExtensionsOptions) {
  const recommended = options.recommended ?? RECOMMENDED_EXTENSIONS;
  const root = NodePath.join(options.stateDir, "browser-extensions");
  const state = makeExtensionState(options.stateDir);
  const running = new Map<Electron.Session, Running>();
  const offered = new WeakSet<Electron.Session>();
  /** Packages already fetched again since the app started; a second damage is not a download's. */
  const repaired = new Set<string>();
  /** Versions Electron would not load, as `id@version`: not fetched again while the app runs. */
  const refused = new Set<string>();
  /** Names read from packages so far. */
  const names = new Map<string, string>();
  const nameOf = (id: string) =>
    names.get(id) ?? recommended.find((each) => each.id === id)?.name ?? id;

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

  const isOn = (profile: ExtensionProfile, id: string) => state.status(profile, id) === "on";
  /** Whether another session runs it or is about to: the copies on disk are then not this one's to delete. */
  const isHeld = (id: string, by: Running | undefined) =>
    [...running.values()].some(
      (each) => each !== by && (each.loaded.has(id) || each.starting.has(id)),
    );

  /** Its unpacked copies, newest first. */
  const copies = async (id: string) => {
    const found = await installedPackages(root, id);
    if (found[0]) names.set(id, found[0].name);
    return found;
  };
  const unpacked = async (id: string) => (await copies(id))[0];
  /** The store's current package, unpacked beside any copy already here. */
  const fetched = async (id: string): Promise<InstalledPackage> => {
    const offer = (await storeVersions([id], options.chromeVersion, options.download)).get(id);
    if (!offer) throw new Error("The Chrome Web Store doesn't offer it to this browser");
    const installed = await installPackage(
      root,
      id,
      offer.version,
      await storePackage(id, offer, options.download),
    );
    names.set(id, installed.name);
    return installed;
  };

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
        starting: new Set(),
        failed: new Set(),
        opened: new Map(),
      };
      running.set(session, current);
    }
    return current;
  };
  const sessionsOf = (profile: ExtensionProfile) =>
    [...running].filter(([, each]) => each.profile === keyOf(profile));

  /**
   * Loads its newest copy that Electron takes, fetching one when none is here or none loads. The
   * other copies go only once one runs: a newer one that doesn't load leaves the older to run.
   */
  const start = async (current: Running, id: string) => {
    const api = await current.api;
    const tryEach = async (found: ReadonlyArray<InstalledPackage>) => {
      let failure: unknown = new Error("No copy of it is here");
      for (const each of found)
        try {
          await refreshPageScript(each.folder);
          await api.load(id, each.folder);
          return each;
        } catch (error) {
          failure = error;
          refused.add(`${id}@${each.version}`);
        }
      throw failure;
    };
    /** The copies this start chose from: one that arrives meanwhile is not its to delete. */
    const seen = new Set<string>();
    const chosen = (found: ReadonlyArray<InstalledPackage>) => {
      for (const { version } of found) seen.add(version);
      return found;
    };
    try {
      // Marked before the packages' turn ends: no other start may delete what this one loads.
      const found = await inPackages(async () => {
        const here = await copies(id);
        current.starting.add(id);
        return chosen(here.length > 0 ? here : [await fetched(id)]);
      });
      const ran = await tryEach(found).catch(async (error: unknown) => {
        const fresh = await inPackages(async () => {
          // Another profile may have repaired it meanwhile, or be running it.
          if (repaired.has(id)) return chosen(await copies(id));
          if (isHeld(id, current)) throw error;
          const again = await fetched(id);
          repaired.add(id);
          return chosen([again]);
        });
        return await tryEach(fresh);
      });
      current.opened.set(id, ran);
      current.loaded.add(id);
      await inPackages(async () => {
        if (isHeld(id, current)) return;
        const arrived = (await copies(id)).map((each) => each.version);
        const kept = [ran.version, ...arrived.filter((version) => !seen.has(version))];
        await deleteOtherVersions(root, id, kept);
      }).catch(() => undefined);
    } finally {
      current.starting.delete(id);
    }
  };

  const stop = async (current: Running, id: string) => {
    if (current.loaded.delete(id)) (await current.api).unload(id);
    current.failed.delete(id);
  };

  /** The profile's extensions, and any still running in a session of its. */
  const idsOf = (profile: ExtensionProfile) =>
    new Set([
      ...state.ids(profile),
      ...sessionsOf(profile).flatMap(([, each]) => [...each.loaded]),
    ]);

  /** Starts what the profile has on in this session, and stops what it doesn't in any of its. */
  const apply = async (session: Electron.Session, profile: ExtensionProfile, retry: boolean) => {
    for (const id of idsOf(profile)) {
      if (!isOn(profile, id)) {
        for (const [, each] of sessionsOf(profile)) await stop(each, id);
        continue;
      }
      const current = runtime(session, profile);
      if (current.loaded.has(id) || (!retry && current.failed.has(id))) continue;
      try {
        await start(current, id);
        current.failed.delete(id);
      } catch (error) {
        current.failed.add(id);
        options.warn(`${nameOf(id)} did not start`, error);
      }
    }
    options.onChange();
  };

  /**
   * Its own data goes with it. One that ran since the app started is asked to clear it, as its
   * storage may be open: in the copy that ran, never a newer one that has not run yet. For any
   * other the files go, and nothing has to start.
   */
  const erase = async (
    session: Electron.Session,
    current: Running | undefined,
    id: string,
    copy = current?.opened.get(id),
  ) => {
    if (current && copy) {
      const api = await current.api;
      try {
        // Held while it loads, from the packages' turn on: a start that is deleting the other
        // copies has finished by then, and none begins while this one is held.
        const here = await inPackages(() => {
          current.starting.add(id);
          return NodeFSP.access(NodePath.join(copy.folder, "manifest.json")).then(
            () => true,
            () => false,
          );
        });
        if (here) await api.load(id, copy.folder);
        if (here || current.loaded.has(id)) await api.clearStorage(id);
      } catch (error) {
        options.warn("An extension's settings could not be cleared by itself", error);
      }
      try {
        api.unload(id);
      } finally {
        current.starting.delete(id);
      }
      current.loaded.delete(id);
      current.failed.delete(id);
    }
    for (const folder of settingsFolders(session, id)) await removeFolder(folder);
    await session.clearStorageData({ origin: `chrome-extension://${id}` });
    forgetRan(session, id);
  };

  /**
   * What a removal could not delete goes before the extension starts again: Chromium may have
   * cleared part of it, and an extension on half a database never answers.
   */
  const finishRemoval = async (
    session: Electron.Session,
    current: Running | undefined,
    id: string,
  ) => {
    const left = await Promise.all(
      settingsFolders(session, id).map((folder) =>
        NodeFSP.access(folder).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (!left.includes(true)) return;
    // Only the extension itself can make Chromium give up a database it failed to clear. The person
    // is adding it again, so its newest copy is the one to run.
    const copy = current?.opened.has(id)
      ? await inPackages(async () => (await unpacked(id)) ?? (await fetched(id)))
      : undefined;
    await erase(session, current, id, copy);
  };

  /** Packages no profile has any more. */
  const dropUnused = async () => {
    const folders = await NodeFSP.readdir(root).catch(() => [] as string[]);
    for (const id of folders)
      await inPackages(async () => {
        // Asked in the packages' turn: a profile may have added it while this one waited.
        if (state.used(id) || isHeld(id, undefined)) return;
        repaired.delete(id);
        await deletePackage(root, id);
      }).catch(() => undefined);
  };

  return {
    /** Before a page of the profile opens. Costs nothing for a profile with nothing on. */
    async prepare(session: Electron.Session, profile: ExtensionProfile): Promise<void> {
      if (!offered.has(session)) {
        offered.add(session);
        options.offerStore(session);
      }
      const current = running.get(session);
      // One that failed is not tried for every page; choosing it again, or a restart, does.
      const settled = (id: string) =>
        isOn(profile, id)
          ? current?.loaded.has(id) || current?.failed.has(id)
          : !current?.loaded.has(id);
      if ([...idsOf(profile)].every(settled)) return;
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
      const added = state.ids(profile);
      for (const id of added) if (!names.has(id)) await unpacked(id).catch(() => undefined);
      const offered = recommended.map((each) => each.id).filter((id) => !added.includes(id));
      for (const id of [...added.sort((a, b) => nameOf(a).localeCompare(nameOf(b))), ...offered]) {
        const status = state.status(profile, id);
        const action =
          status === "on" && current?.loaded.has(id)
            ? await api?.action(id, guest?.session === session ? guest : undefined)
            : undefined;
        listed.push({
          id,
          name: nameOf(id),
          status,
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
      if (!isExtensionId(id)) return false;
      return await inTurn(keyOf(profile), async () => {
        const before = state.status(profile, id);
        const sessions = new Map<Electron.Session, Running | undefined>(sessionsOf(profile));
        if (!sessions.has(session)) sessions.set(session, undefined);
        if (before === "absent" && status === "on")
          try {
            for (const [each, current] of sessions) await finishRemoval(each, current, id);
          } catch (error) {
            await dropUnused();
            throw error;
          }
        state.set(profile, id, status);
        if (status === "absent") {
          for (const [each, current] of sessions)
            await erase(each, current, id).catch((error: unknown) =>
              options.warn(`Some of ${nameOf(id)}'s data stayed`, error),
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
          if (before === "absent") await dropUnused();
        }
        return false;
      }).catch((error: unknown) => {
        options.warn(`${nameOf(id)} did not change`, error);
        options.onChange();
        return false;
      });
    },

    /** What the profile has, on or off, as the Chrome Web Store's own page asks. */
    async added(session: Electron.Session, profile: ExtensionProfile) {
      const found: Array<{ id: string; name: string; version: string; on: boolean }> = [];
      // In the session that asks first: one kept for an Undo may run an older copy.
      const sessions = [running.get(session), ...sessionsOf(profile).map(([, each]) => each)];
      const ran = (id: string) =>
        sessions.map((each) => each?.loaded.has(id) && each.opened.get(id)).find(Boolean);
      for (const id of state.ids(profile)) {
        // The copy that runs, not a newer one waiting for the next start.
        const copy = ran(id) || (await unpacked(id).catch(() => undefined));
        const version = copy ? copy.version : "";
        found.push({ id, name: nameOf(id), version, on: isOn(profile, id) });
      }
      return found;
    },

    /**
     * Fetches newer versions of what people have. One that is running keeps its copy; the new one
     * is used from the next time it starts.
     */
    async update() {
      const offers = await storeVersions(
        state.everyId(),
        options.chromeVersion,
        options.download,
      ).catch((error: unknown) => {
        options.warn("The Chrome Web Store did not say what is new", error);
        return new Map<string, never>();
      });
      for (const [id, offer] of offers)
        await inPackages(async () => {
          const have = await unpacked(id);
          if (!have || !state.used(id) || compareVersions(offer.version, have.version) <= 0) return;
          if (refused.has(`${id}@${offer.version}`)) return;
          await installPackage(
            root,
            id,
            offer.version,
            await storePackage(id, offer, options.download),
          );
        }).catch((error: unknown) => options.warn(`${nameOf(id)} did not update`, error));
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
        for (const id of idsOf(profile)) await erase(session, current, id);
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
