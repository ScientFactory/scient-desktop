/**
 * What browser code knows about a tab beyond the preview manager's events: a person taking over
 * an agent's tab, the Scient feature a tab was opened for, a page that stopped that feature, and
 * how a download ended. Writers hand a note over and go on; the browser analytics listens.
 *
 * @module BrowserTabNotes
 */
import * as Context from "effect/Context";

/** Scient features that open browser tabs for their own work. */
export type BrowserFeature = "papers";
/** What a page put in a feature's way, as the feature's own page check named it. */
export type BrowserBlock =
  | "sign_in"
  | "bot_check"
  | "paywall"
  | "terms"
  | "institution"
  | "refused";
export type BrowserDownloadOutcome = "saved" | "failed" | "too_large" | "discarded";

export type BrowserTabNote =
  | { readonly type: "taken-over"; readonly tabId: string }
  | { readonly type: "opened-for"; readonly tabId: string; readonly feature: BrowserFeature }
  | {
      readonly type: "blocked";
      readonly tabId: string;
      readonly url: string;
      readonly block: BrowserBlock;
      readonly feature: BrowserFeature;
    }
  | { readonly type: "download-started"; readonly tabId: string; readonly downloadRef: string }
  | {
      readonly type: "download";
      readonly downloadRef: string;
      readonly tabId: string;
      /** The file's address; a blob or data address falls back to the page's site. */
      readonly url: string;
      readonly pageUrl: string;
      readonly outcome: BrowserDownloadOutcome;
      readonly sizeBytes?: number;
    };

export class BrowserTabNoteBoard {
  private readonly listeners = new Set<(note: BrowserTabNote) => void>();

  note(note: BrowserTabNote): void {
    for (const listener of this.listeners) listener(note);
  }

  listen(listener: (note: BrowserTabNote) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export class BrowserTabNotes extends Context.Reference<BrowserTabNoteBoard>(
  "scient/telemetry/BrowserTabNotes",
  { defaultValue: () => new BrowserTabNoteBoard() },
) {}
