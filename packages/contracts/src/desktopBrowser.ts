import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

const TabKey = {
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
};

export const DesktopBrowserEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("attached"), ...TabKey }),
  /** Its `<webview>` went away: closed, crashed, swapped, or devtools took the debugger. */
  Schema.Struct({ type: Schema.Literal("detached"), ...TabKey }),
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  /**
   * The tab's page failed to load. The desktop starts a tab's first load before
   * the server connects, so the server cannot always observe the failure itself.
   */
  Schema.Struct({
    type: Schema.Literal("loadFailed"),
    ...TabKey,
    url: Schema.String,
    code: Schema.Int,
    description: Schema.String,
  }),
  /** Its `<webview>` started or stopped being on screen in a desktop window. */
  Schema.Struct({ type: Schema.Literal("shown"), ...TabKey, shown: Schema.Boolean }),
  // SCIENT-FORK:START — Scient Browser: a page's pop-up window becomes a tab agents can drive.
  /** The tab's page opened a pop-up window, which waits for `adoptPopup` to name its tab. */
  Schema.Struct({
    type: Schema.Literal("popup"),
    ...TabKey,
    popupId: TrimmedNonEmptyString,
    url: Schema.String,
  }),
  // SCIENT-FORK:END
  /** The desktop app's own recorder, which can film a tab that is not on screen, started or stopped. */
  Schema.Struct({ type: Schema.Literal("recording"), ...TabKey, recording: Schema.Boolean }),
]);
export type DesktopBrowserEvent = typeof DesktopBrowserEvent.Type;

export const DesktopBrowserCommand = Schema.Union([
  Schema.Struct({ type: Schema.Literal("cdp"), ...TabKey, message: Schema.String }),
  Schema.Struct({ type: Schema.Literal("release"), ...TabKey }),
  Schema.Struct({
    type: Schema.Literal("pointer"),
    ...TabKey,
    phase: Schema.Literals(["move", "click"]),
    x: Schema.Finite,
    y: Schema.Finite,
  }),
  /** The size a streamed viewer asks for; the page takes it only while no desktop window shows it. */
  Schema.Struct({
    type: Schema.Literal("viewerSize"),
    ...TabKey,
    size: Schema.NullOr(Schema.Struct({ width: Schema.Int, height: Schema.Int })),
  }),
  /** Whether an agent turn runs on the thread, so the tabs it uses stay focused between steps. */
  Schema.Struct({
    type: Schema.Literal("turn"),
    threadId: TrimmedNonEmptyString,
    active: Schema.Boolean,
  }),
  // SCIENT-FORK:START — Scient Browser: a page's pop-up window becomes a tab agents can drive.
  Schema.Struct({ type: Schema.Literal("operation"), ...TabKey }),
  /** Attaches the pop-up `popupId` as this tab, which then reports `attached` like any other. */
  Schema.Struct({ type: Schema.Literal("adoptPopup"), ...TabKey, popupId: TrimmedNonEmptyString }),
  /** Closes the tab's own window. Only a pop-up has one; the panel closes its other tabs. */
  Schema.Struct({ type: Schema.Literal("close"), ...TabKey }),
  // SCIENT-FORK:END
]);
export type DesktopBrowserCommand = typeof DesktopBrowserCommand.Type;

// SCIENT-FORK:START — Scient Browser: the agent's input carries its action's deadline.
/**
 * A param the server adds to the agent's relayed `Input.*` commands: when, in epoch
 * milliseconds, the action that sent it gives up. The desktop removes it before Chromium sees
 * it, and never sends input it held for the person past it.
 */
export const DESKTOP_INPUT_DEADLINE_PARAM = "scientDeadline";
/**
 * A param the server adds to the agent's relayed page scripts while an action that can change
 * the page runs, so a download they start is the agent's. Reads never carry it. The desktop
 * removes it before Chromium sees it.
 */
export const DESKTOP_AGENT_ACTS_PARAM = "scientActs";
// SCIENT-FORK:END
