import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { ownClipboard } from "../../../test/ownClipboard";
import { type Clip, copyCells, pasted } from "./sheetClipboard";

const field = () => {
  const made = document.createElement("textarea");
  document.body.append(made);
  made.focus();
  return { made, [Symbol.dispose]: () => made.remove() };
};
const paste = async (into: HTMLElement) => {
  const brought = new Promise<Clip>((resolve) =>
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

const whole = (text: string): Clip => ({ text, mark: `${text} whole` });

describe("cells on the clipboard", () => {
  it("carry their mark with nothing selected, and lose it when anything else is copied", async () => {
    using _ = ownClipboard();
    using into = field();
    await copyCells(document, "", Promise.resolve(whole("1\t2")));
    expect(document.activeElement).toBe(into.made);
    expect(await paste(into.made)).toEqual(whole("1\t2"));

    using other = field();
    other.made.value = "1\t2";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "1\t2", mark: "" });
  });

  it("are those copied last, also while they are still being read", async () => {
    using _ = ownClipboard();
    using into = field();
    await copyCells(document, "", Promise.resolve(whole("old")));
    const [first, last] = [Promise.withResolvers<Clip>(), Promise.withResolvers<Clip>()];
    const copying = [
      copyCells(document, "first", first.promise),
      copyCells(document, "last", last.promise),
    ];
    expect(await paste(into.made)).toEqual({ text: "", mark: "last", coming: true });
    // Something may have been copied in the window that was gone to.
    window.dispatchEvent(new Event("blur"));
    expect(await paste(into.made)).toEqual({ text: "", mark: "", coming: true });
    first.resolve(whole("first"));
    await copying[0];
    expect(await paste(into.made)).toMatchObject({ coming: true });
    last.resolve(whole("last"));
    await copying[1];
    expect(await paste(into.made)).toEqual(whole("last"));
  });

  it("give way to anything copied while they are still being read", async () => {
    using _ = ownClipboard();
    using other = field();
    const slow = Promise.withResolvers<Clip>();
    const copying = copyCells(document, "cells", slow.promise);
    other.made.value = "new";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
    slow.resolve(whole("cells"));
    await copying;
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
  });

  it("give way also while only their text can be written, and say so when not even that can", async () => {
    using _ = ownClipboard();
    using other = field();
    const { promise: held, reject: fail } = Promise.withResolvers<void>();
    using write = vi.spyOn(navigator.clipboard, "writeText").mockReturnValue(held);
    const works = document.execCommand;
    document.execCommand = () => false;
    const copying = copyCells(document, "cells", Promise.resolve(whole("cells")));
    await expect.poll(() => write.mock.calls).toEqual([["cells"]]);
    expect(await paste(other.made)).toEqual({ text: "", mark: "cells", coming: true });
    document.execCommand = works;
    other.made.value = "new";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
    fail(new Error("not allowed"));
    await copying;
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
    document.execCommand = () => false;
    await expect(copyCells(document, "", Promise.resolve(whole("")))).rejects.toThrow();
  });
});
