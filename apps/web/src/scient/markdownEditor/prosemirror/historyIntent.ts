import { PluginKey } from "prosemirror-state";

/**
 * How a rich transaction should enter an external document history. Absent means an ordinary
 * typing step; `addToHistory: false` still means no entry at all. Parser forwards it with the
 * source change; history maps typing → join nearby typing, command → its own entry, nested → one
 * entry per accepted field edit, `close` → close the group afterwards.
 */
export interface ScientMarkdownHistoryIntent {
  readonly group: "typing" | "command" | "nested";
  readonly close?: boolean;
}

export const scientMarkdownHistoryIntentKey = new PluginKey<ScientMarkdownHistoryIntent>(
  "scientMarkdownHistoryIntent",
);
