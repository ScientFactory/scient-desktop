// oxlint-disable effecttsgo/global-timers -- A bounded wait inside the browser action that started a download.
import type { PreviewAutomationDownload } from "@t3tools/contracts";
import { hostPreviewMimeTypeFromExtension } from "@t3tools/shared/filePreview";

/** How long an action that may have started a download waits for it to begin. */
export const DOWNLOAD_START_WAIT_MS = 1_000;
/** How long an action waits for a started download to be saved before answering without the file. */
export const DOWNLOAD_SAVE_WAIT_MS = 10_000;
/** Kept off the end of an action's budget, so its answer still arrives in time. */
export const DOWNLOAD_ANSWER_MARGIN_MS = 1_000;
const STARTED_KEPT = 20;
const RESPONSE_TYPES_KEPT = 32;

export interface SavedDownload {
  readonly fileName: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly url: string;
}

/** What led to a download, which tells an action whether the file is its own. */
export interface DownloadOrigin {
  /** The main-frame navigation the download ended, or null for a file a link or script saved. */
  readonly navigation: number | null;
  /** When the person last used the tab before the download began. */
  readonly personAt: number;
}

/** The action waiting for a download: when it began, and the navigation the tab was on then. */
export interface DownloadAction {
  readonly since: number;
  readonly navigation: number;
}

interface StartedDownload extends DownloadOrigin {
  readonly at: number;
  readonly url: string;
  readonly fileName: string;
  readonly mimeType: string | undefined;
  outcome: SavedDownload | "failed" | undefined;
}

/**
 * Downloads one tab's actions start. An action that started one, by opening a URL or clicking a
 * link, waits for it here and answers with the saved file.
 */
export class ActionDownloads {
  private readonly started: Array<StartedDownload> = [];
  private readonly wakers = new Set<() => void>();
  /** Navigation responses' types by URL; a download a navigation became has its response's type. */
  private readonly responseTypes = new Map<string, string>();
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  noteNavigationResponse(url: string, contentType: string | undefined) {
    const type = contentType?.split(";", 1)[0]!.trim().toLowerCase();
    if (!type) return;
    this.responseTypes.delete(url);
    this.responseTypes.set(url, type);
    for (const oldest of this.responseTypes.keys()) {
      if (this.responseTypes.size <= RESPONSE_TYPES_KEPT) break;
      this.responseTypes.delete(oldest);
    }
  }

  /**
   * Records a download as it starts, by the URL to report and the one its response came from.
   * The file's type is its response's, else its extension's.
   */
  begin(
    { url, fileName }: { readonly url: string; readonly fileName: string },
    responseUrl: string,
    origin: DownloadOrigin,
  ) {
    const extension = /\.[a-z0-9-]+$/i.exec(fileName)?.[0];
    const download: StartedDownload = {
      ...origin,
      at: this.now(),
      url,
      fileName,
      mimeType:
        this.responseTypes.get(responseUrl) ??
        (extension === undefined ? undefined : hostPreviewMimeTypeFromExtension(extension)) ??
        undefined,
      outcome: undefined,
    };
    this.started.push(download);
    this.started.splice(0, this.started.length - STARTED_KEPT);
    this.wake();
    return {
      mimeType: download.mimeType,
      saved: (saved: SavedDownload) => {
        download.outcome = saved;
        this.wake();
      },
      failed: () => {
        download.outcome ??= "failed";
        this.wake();
      },
    };
  }

  /** Something an action may wait on changed, such as its navigation committing. */
  wake() {
    for (const wake of this.wakers) wake();
  }

  /**
   * The download the action started: begun after it with no use by the person between, and
   * from a navigation the action started if it ended one. Waits up to DOWNLOAD_START_WAIT_MS while
   * `mayStart` holds, then DOWNLOAD_SAVE_WAIT_MS for the file; never past `deadline`.
   * Nothing when several fit, as a page can save files of its own; preview_status lists them all.
   */
  async after(
    action: DownloadAction,
    deadline: number,
    mayStart: () => boolean,
  ): Promise<PreviewAutomationDownload | undefined> {
    const candidates = () =>
      this.started.filter(
        (download) =>
          download.at >= action.since &&
          download.personAt < action.since &&
          (download.navigation === null || download.navigation > action.navigation),
      );
    const startBy = Math.min(this.now() + DOWNLOAD_START_WAIT_MS, deadline);
    await this.until(() => candidates().length > 0 || !mayStart(), startBy);
    const [download] = candidates();
    if (download === undefined) return undefined;
    await this.until(
      () => download.outcome !== undefined,
      Math.min(download.at + DOWNLOAD_SAVE_WAIT_MS, deadline),
    );
    // A file no navigation ties to the action may be the page's own, with the action's to come.
    if (download.navigation === null)
      await this.until(() => candidates().length > 1 || !mayStart(), startBy);
    if (candidates().length > 1) return undefined;
    const { fileName, url, mimeType, outcome } = download;
    const type = mimeType === undefined ? {} : { mimeType };
    if (outcome === undefined)
      return {
        state: "downloading",
        fileName,
        url,
        ...type,
        note: "Still downloading. preview_status lists it under downloads once saved.",
      };
    if (outcome === "failed")
      return { state: "failed", fileName, url, note: "The download did not finish." };
    return {
      state: "saved",
      note: "Temporary file. Copy it to the workspace before closing this tab or restarting the server.",
      fileName: outcome.fileName,
      url: outcome.url,
      path: outcome.path,
      sizeBytes: outcome.sizeBytes,
      ...type,
    };
  }

  private until(ready: () => boolean, at: number) {
    if (ready() || this.now() >= at) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = () => {
      clearTimeout(timer);
      this.wakers.delete(check);
      resolve();
    };
    const check = () => {
      if (ready()) done();
    };
    const timer = setTimeout(done, at - this.now());
    this.wakers.add(check);
    return promise;
  }
}
