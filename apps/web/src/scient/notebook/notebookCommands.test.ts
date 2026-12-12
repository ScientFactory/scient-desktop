import { describe, expect, it } from "vite-plus/test";

import { notebookCommand } from "./notebookCommands";

const press = (key: string, modifiers = {}) => ({
  key,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...modifiers,
});

describe("notebookCommand", () => {
  it("needs a quick second press to delete or interrupt", () => {
    expect(notebookCommand(press("d"), null, 1000)).toBeNull();
    expect(notebookCommand(press("d"), { key: "d", at: 900 }, 1000)).toBe("delete");
    expect(notebookCommand(press("d"), { key: "d", at: 100 }, 1000)).toBeNull();
    expect(notebookCommand(press("i"), { key: "i", at: 900 }, 1000)).toBe("interrupt");
  });
});
