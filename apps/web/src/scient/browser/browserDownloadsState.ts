import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BrowserDownload,
  BrowserDownloadsReply,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import * as Atom from "effect/reactivity/Atom";

import {
  profileGenerationAtom,
  syncProfileGenerations,
} from "~/scient/accounts/profileGenerations";

/** Null outside the desktop app and on one that predates the list. */
export const requestBrowserDownloads = (
  request: BrowserDownloadsRequest,
): Promise<BrowserDownloadsReply | null> =>
  window.desktopBridge?.browserDownloads?.request(request).catch(() => null) ??
  Promise.resolve(null);

export const isArriving = (download: BrowserDownload) => download.endedAt === null;

export const browserDownloadsKey = (environmentId: EnvironmentId, profileId: string) =>
  JSON.stringify([environmentId, profileId]);

/** This computer's downloads in one profile, read again whenever main says a list changed. */
export const browserDownloadsAtom = Atom.family((key: string) => {
  const [environmentId, profileId] = JSON.parse(key) as [EnvironmentId, string];
  return Atom.make((get): ReadonlyArray<BrowserDownload> => {
    // A cleared profile starts a new list, which main picks once it knows the generation.
    get(profileGenerationAtom(key));
    const synced = syncProfileGenerations(environmentId);
    let asked = 0;
    let shown = 0;
    let current = true;
    const load = async () => {
      const turn = ++asked;
      await synced;
      const reply = await requestBrowserDownloads({ environmentId, profileId, action: "list" });
      if (!reply || !current || turn < shown) return;
      shown = turn;
      get.setSelf(reply.downloads);
    };
    const stop = window.desktopBridge?.browserDownloads?.onChanged(() => void load());
    get.addFinalizer(() => {
      current = false;
      stop?.();
    });
    void load();
    return [];
  }).pipe(Atom.withLabel("browser-downloads"));
});
