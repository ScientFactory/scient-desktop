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

const whole = (text: string): Clip => ({ text, mark: `${text} whole` });
const clip = (text: string, coming = Promise.resolve(whole(text))) => ({
  text: "",
  mark: text,
  coming,
});

describe("cells on the clipboard", () => {
  it("carry their mark with nothing selected, and lose it when anything else is copied", async () => {
    using into = field();
    // A browser lets a page copy only on behalf of someone who just pressed something.
    await userEvent.keyboard("{Shift}");
    await copyCells(document, clip("1\t2"));
    expect(document.activeElement).toBe(into.made);
    expect(await paste(into.made)).toEqual({ text: "1\t2", mark: "1\t2 whole" });

    using other = field();
    other.made.value = "1\t2";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "1\t2", mark: "" });
  });

  it("are those copied last, also while they are still being read", async () => {
    using into = field();
    await userEvent.keyboard("{Shift}");
    await copyCells(document, clip("old"));
    const [first, last] = [Promise.withResolvers<Clip>(), Promise.withResolvers<Clip>()];
    const copying = [
      copyCells(document, clip("first", first.promise)),
      copyCells(document, clip("last", last.promise)),
    ];
    const meanwhile = await paste(into.made);
    expect(meanwhile?.mark).toBe("last");
    first.resolve(whole("first"));
    last.resolve(whole("last"));
    expect(await meanwhile?.coming).toEqual(whole("last"));
    await Promise.all(copying);
    expect(await paste(into.made)).toEqual(whole("last"));
  });

  it("give way to anything copied while they are still being read", async () => {
    using other = field();
    const slow = Promise.withResolvers<Clip>();
    await userEvent.keyboard("{Shift}");
    const copying = copyCells(document, clip("cells", slow.promise));
    other.made.value = "new";
    other.made.select();
    await userEvent.keyboard("{ControlOrMeta>}c{/ControlOrMeta}");
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
    slow.resolve(whole("cells"));
    await copying;
    expect(await paste(other.made)).toEqual({ text: "new", mark: "" });
  });
});
