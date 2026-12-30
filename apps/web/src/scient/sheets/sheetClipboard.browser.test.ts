import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { type Clip, copyCells, pasted } from "./sheetClipboard";

const field = () => {
  const made = document.createElement("textarea");
  document.body.append(made);
  made.focus();
  return { made, [Symbol.dispose]: () => made.remove() };
};
const paste = async (into: HTMLElement) => {
  const brought = new Promise<Clip | undefined>((resolve) =>
    into.addEventListener(
      "paste",
      ({ clipboardData }) => {
        if (clipboardData) resolve(pasted(clipboardData));
      },
      { once: true },
    ),
  );
  await userEvent.keyboard("{ControlOrMeta>}v{/ControlOrMeta}");
  return brought;
};

describe("cells on the clipboard", () => {
  it("carry their mark with nothing selected, and lose it when anything else is copied", async () => {
    using into = field();
    // A browser lets a page copy only on behalf of someone who just pressed something.
    await userEvent.keyboard("{Shift}");
    await copyCells(document, Promise.resolve({ text: "1\t2", mark: "mark" }));
    expect(document.activeElement).toBe(into.made);
    expect(await paste(into.made)).toEqual({ text: "1\t2", mark: "mark" });

    using other = field();
    other.made.value = "1\t2";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "1\t2", mark: "" });
  });

  it("are those copied last, also while they are still on their way", async () => {
    using into = field();
    await userEvent.keyboard("{Shift}");
    await copyCells(document, Promise.resolve({ text: "old", mark: "0" }));
    const slow = Promise.withResolvers<Clip>();
    const [first, last] = ["first", "last"].map((text) => ({ text, mark: text }));
    const copying = [
      copyCells(document, slow.promise),
      copyCells(document, Promise.resolve(last!)),
    ];
    const meanwhile = paste(into.made);
    await copying[1];
    slow.resolve(first!);
    await copying[0];
    expect(await meanwhile).toEqual(last);
    expect(await paste(into.made)).toEqual(last);

    const failed = copyCells(document, Promise.reject(new Error("stopped")));
    const nothing = pasted(new DataTransfer());
    await expect(failed).rejects.toThrow("stopped");
    expect(await nothing).toBeUndefined();
  });
});
