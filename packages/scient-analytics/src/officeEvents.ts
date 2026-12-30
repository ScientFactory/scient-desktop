/**
 * The closed names of the `office.*` events, shared by the editors that record them and the
 * contract that checks them. Anything else is sent as `other`. Nothing here may ever name a
 * document, a person or what a file says.
 */
export const OFFICE_APPS = ["word", "powerpoint", "excel"] as const;
export type OfficeApp = (typeof OFFICE_APPS)[number];

export const OFFICE_SURFACES = ["reader", "editor"] as const;
export type OfficeSurface = (typeof OFFICE_SURFACES)[number];

/** Whether Settings → Labs allows editing this file; `unavailable` where nothing could. */
export const OFFICE_SWITCHES = ["on", "off", "unavailable"] as const;
export type OfficeSwitch = (typeof OFFICE_SWITCHES)[number];

export const OFFICE_OPEN_OUTCOMES = ["ready", "failed", "left"] as const;
export const OFFICE_SWITCH_CHANGES = ["none", "on", "off"] as const;
export const OFFICE_ENDINGS = ["reader", "closed", "idle", "hidden", "quit"] as const;
export type OfficeEnding = (typeof OFFICE_ENDINGS)[number];

/** What a session can succeed or fail at. Opening comes before there is one. */
export const OFFICE_SESSION_STEPS = ["edit", "save", "draft", "merge", "copy", "draw"] as const;
export type OfficeSessionStep = (typeof OFFICE_SESSION_STEPS)[number];
export const OFFICE_STEPS = ["open", ...OFFICE_SESSION_STEPS] as const;
export type OfficeStep = (typeof OFFICE_STEPS)[number];
export const OFFICE_RESULTS = ["failed", "refused", "withheld"] as const;
export type OfficeResult = (typeof OFFICE_RESULTS)[number];
export const OFFICE_VIAS = ["toolbar", "menu", "keyboard", "page"] as const;
export type OfficeVia = (typeof OFFICE_VIAS)[number];
export const OFFICE_GIVE_UPS = ["reader", "other-program", "copy"] as const;
export type OfficeGiveUp = (typeof OFFICE_GIVE_UPS)[number];

/** Actions that change nothing in the document. */
const OFFICE_VIEW_ACTIONS = ["copy", "find", "save"] as const;
export const OFFICE_ACTIONS = [
  ...OFFICE_VIEW_ACTIONS,
  // Any of the three
  "type",
  "undo",
  "redo",
  "cut",
  "paste",
  "paste-plain",
  "drag",
  "replace",
  "replace-all",
  "bold",
  "italic",
  "underline",
  "strike",
  "script",
  "font",
  "font-size",
  "text-color",
  "highlight",
  "clear-format",
  "align",
  "text-direction",
  "link",
  "image-insert",
  "image-change",
  "shape",
  "text-box",
  "chart",
  "comment",
  "comment-reply",
  "comment-edit",
  "comment-resolve",
  "comment-delete",
  "row-insert",
  "row-delete",
  "column-insert",
  "column-delete",
  "cells-merge",
  "cells-split",
  "cell-style",
  // Word
  "style",
  "line-spacing",
  "indent",
  "paragraph",
  "list",
  "format-painter",
  "table-insert",
  "table-change",
  "table-delete",
  "tracked-accept",
  "tracked-reject",
  "tracked-decide-all",
  "note",
  "header-footer",
  "contents-table",
  "bookmark",
  "page-setup",
  "break",
  "field",
  "content-control",
  "equation",
  // PowerPoint
  "slide-add",
  "slide-duplicate",
  "slide-delete",
  "slide-move",
  "object-move",
  // Excel
  "formula",
  "fill",
  "clear",
  "cells-move",
  "choose-item",
  "column-as-text",
  "reading-choose",
  "resize",
  "number-format",
  "sort",
  "filter",
  "sheet-add",
  "sheet-delete",
  "sheet-rename",
  "other",
] as const;
export type OfficeAction = (typeof OFFICE_ACTIONS)[number];
const viewActions: ReadonlySet<string> = new Set(OFFICE_VIEW_ACTIONS);
/** Cut cells in Excel stay where they are until they are pasted. */
export const isOfficeEdit = (action: OfficeAction, app: OfficeApp) =>
  !viewActions.has(action) && !(app === "excel" && action === "cut");

/** Why something did not work, and whose failure that is (`failureOwner`). */
export const OFFICE_REASONS = {
  // The file
  protected: "input",
  unreadable: "input",
  "too-large": "input",
  // Getting it, and putting it back
  unavailable: "environment",
  disconnected: "environment",
  timeout: "scient",
  engine: "scient",
  changed: "environment",
  moved: "environment",
  "other-window": "environment",
  "read-only": "environment",
  "not-written": "environment",
  "check-failed": "scient",
  unconfirmed: "unknown",
  "needs-review": "unknown",
  "storage-full": "environment",
  "draft-unreadable": "scient",
  // An edit
  stale: "environment",
  waiting: "scient",
  "other-suggestion": "scient",
  "would-damage": "scient",
  locked: "input",
  unsupported: "scient",
  "not-found": "input",
  invalid: "input",
  "linked-objects": "scient",
  sections: "scient",
  "mixed-formatting": "scient",
  "fields-or-breaks": "scient",
  "last-slide": "input",
  "too-many": "input",
  "image-format": "input",
  "hidden-cells": "input",
  "array-formula": "scient",
  "data-rule": "input",
  "pivot-table": "scient",
  table: "scient",
  "conditional-format": "scient",
  chart: "scient",
  "merged-cells": "scient",
  "sheet-edge": "input",
  "copied-cells": "scient",
  formula: "input",
  other: "unknown",
} as const;
export type OfficeReason = keyof typeof OFFICE_REASONS;

/** What a file holds. Only whether it is there, never what it says or how much of it. */
export const OFFICE_CONTENTS = [
  "animations",
  "array-formulas",
  "charts",
  "citations",
  "comments",
  "conditional-formats",
  "content-controls",
  "data-connections",
  "data-rules",
  "defined-names",
  "diagrams",
  "embedded-files",
  "equations",
  "external-links",
  "fields",
  "groups",
  "headers-footers",
  "hidden-sheets",
  "images",
  "macros",
  "media",
  "merged-cells",
  "notes",
  "pivot-tables",
  "protected",
  "right-to-left",
  "sections",
  "tables",
  "tracked-changes",
] as const;
export type OfficeContent = (typeof OFFICE_CONTENTS)[number];
