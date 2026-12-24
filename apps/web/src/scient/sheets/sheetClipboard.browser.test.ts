import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { copiedMark, copyCells } from "./sheetClipboard";

const field = () => {
  const made = document.createElement("textarea");
  document.body.append(made);
  made.focus();
  return { made, [Symbol.dispose]: () => made.remove() };
};
const paste = async (into: HTMLElement) => {
  const pasted = new Promise<{ text: string; mark: string }>((resolve) =>
    into.addEventListener(
      "paste",
      ({ clipboardData }) => {
        if (clipboardData)
          resolve({ text: clipboardData.getData("text/plain"), mark: copiedMark(clipboardData) });
      },
      { once: true },
    ),
  );
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  return pasted;
};

describe("cells on the clipboard", () => {
  it("carry their mark with nothing selected, and lose it when anything else is copied", async () => {
    using into = field();
    // A browser lets a page copy only on behalf of someone who just pressed something.
    await userEvent.keyboard("{Shift}");
    await copyCells(document, "1\t2", "mark");
    expect(document.activeElement).toBe(into.made);
    expect(await paste(into.made)).toEqual({ text: "1\t2", mark: "mark" });

    using other = field();
    other.made.value = "1\t2";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "1\t2", mark: "" });
  });
});
