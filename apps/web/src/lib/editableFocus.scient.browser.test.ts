import { describe, expect, it } from "vite-plus/test";

import { isEditableFocused } from "./editableFocus";

describe("isEditableFocused", () => {
  // regression: 14fe0158ed feat(web): find in diffs with Cmd+F (#14623)
  it("sees a text field focused inside an open shadow root", () => {
    // A key event from a shadow input is retargeted to its host, so the host is
    // what page-level shortcut handlers receive as the event target.
    const host = document.createElement("div");
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).append(input);
    document.body.append(host);
    using _host = { [Symbol.dispose]: () => host.remove() };

    expect(isEditableFocused(host)).toBe(false);
    input.focus();
    expect(isEditableFocused(host)).toBe(true);
    expect(isEditableFocused()).toBe(true);
  });
});
