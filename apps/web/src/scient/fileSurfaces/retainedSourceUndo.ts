import { createContext } from "react";

/**
 * Whether a source editor leaves its undo history to the next editor of the same file. Only one
 * mounted editor can own that history, so a second view of an open file keeps its own instead.
 */
export const RetainedSourceUndoContext = createContext(true);
