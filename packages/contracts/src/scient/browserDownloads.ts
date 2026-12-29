import * as Schema from "effect/Schema";

import { WorkspaceOpenWithApps, WorkspaceOpenWithInput } from "./workspaceEntryChanges.ts";
import { BrowserProfileId } from "../browserProfile.ts";

/**
 * `interrupted` can still continue, `failed` cannot. `unsaved` arrived but could not be put in the
 * Downloads folder. `stopped` ended without the person cancelling it, such as when Scient quit.
 */
export const BrowserDownloadState = Schema.Literals([
  "downloading",
  "paused",
  "interrupted",
  "saving",
  "saved",
  "cancelled",
  "failed",
  "unsaved",
  "stopped",
]);
export type BrowserDownloadState = typeof BrowserDownloadState.Type;

/** A file a person downloaded in one browser profile on this computer. */
export const BrowserDownload = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  state: BrowserDownloadState,
  receivedBytes: Schema.Finite,
  /** Live speed from Chromium. Zero when paused, finished or still measuring. */
  bytesPerSecond: Schema.Finite,
  /** Null while the site has not said. */
  totalBytes: Schema.NullOr(Schema.Finite),
  startedAt: Schema.Finite,
  endedAt: Schema.NullOr(Schema.Finite),
  canResume: Schema.Boolean,
  /** False for programs and unknown types, which Scient only shows in their folder. */
  canOpen: Schema.Boolean,
  canPreview: Schema.Boolean,
  /** What is at a saved file's place now. */
  file: Schema.NullOr(Schema.Literals(["present", "changed", "missing"])),
  /** Why an `unsaved` file could not be saved, when Scient can tell. */
  problem: Schema.NullOr(Schema.Literals(["space", "access"])),
  /** Whether the person has looked at the list since this ended. */
  seen: Schema.Boolean,
});
export type BrowserDownload = typeof BrowserDownload.Type;

export const BrowserDownloadsRequest = Schema.Struct({
  environmentId: Schema.String,
  profileId: BrowserProfileId,
  /**
   * `view` is `list` for a person looking at it: results become seen and saved files are checked.
   * `clear` drops finished rows, and `forget` everything a removed profile had.
   */
  action: Schema.Literals([
    "list",
    "view",
    "open",
    "preview",
    "apps",
    "openWith",
    "copyPath",
    "reveal",
    "pause",
    "resume",
    "cancel",
    "remove",
    "clear",
    "openFolder",
    "forget",
  ]),
  /** The row an action is for. */
  id: Schema.optional(Schema.String),
  app: Schema.optional(WorkspaceOpenWithInput.fields.app),
});
export type BrowserDownloadsRequest = typeof BrowserDownloadsRequest.Type;

export const BrowserDownloadsReply = Schema.Struct({
  /** False when the action could not be done, such as opening a file that is gone. */
  done: Schema.Boolean,
  /** Only a deliberate preview of a verified file returns a local path. */
  previewPath: Schema.optional(Schema.String),
  offered: Schema.optional(WorkspaceOpenWithApps),
  /** Files still arriving first, then the rest, newest first. */
  downloads: Schema.Array(BrowserDownload),
});
export type BrowserDownloadsReply = typeof BrowserDownloadsReply.Type;

export interface DesktopBrowserDownloadsBridge {
  readonly request: (request: BrowserDownloadsRequest) => Promise<BrowserDownloadsReply>;
  /** Some profile's list changed; ask again for the one shown. */
  readonly onChanged: (listener: () => void) => () => void;
}
