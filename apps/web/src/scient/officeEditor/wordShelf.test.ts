import type { WordKept } from "@scientfactory/scient-office/session";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { wordShelf } from "./wordShelf";

afterEach(() => void vi.unstubAllGlobals());

/** A browser with room for this many letters, and its locks. */
function browser(room: number) {
  const box = { room };
  const kept: Record<string, string> = {};
  const size = (more: Record<string, string>) =>
    Object.values({ ...kept, ...more }).join("").length;
  const methods = {
    getItem: (key: string) => kept[key] ?? null,
    removeItem: (key: string) => void delete kept[key],
    setItem: (key: string, value: string) => {
      if (size({ [key]: value }) > box.room) throw new DOMException("full", "QuotaExceededError");
      kept[key] = value;
    },
  };
  for (const [name, value] of Object.entries(methods))
    Object.defineProperty(kept, name, { value, enumerable: false });
  const held = new Set<string>();
  const request = async (...args: ReadonlyArray<unknown>) => {
    const [name, work] = [args[0] as string, args.at(-1) as (lock: object | null) => unknown];
    if (held.has(name)) return work(null);
    held.add(name);
    await work({});
    held.delete(name);
  };
  vi.stubGlobal("localStorage", kept);
  vi.stubGlobal("navigator", { locks: { request } });
  return { box, kept };
}
const draft = (text: string): WordKept => ({
  documentId: "d",
  left: { waiting: [], drafts: [{ edit: "1", paragraph: "p", text, at: 0 }] as never },
});

it("says when there was no room, and leaves what it had", () => {
  const { box, kept } = browser(1_000);
  const shelf = wordShelf("a.docx");
  expect(shelf.keep("one", draft("first"))).toBe(true);
  const before = { ...kept };
  box.room = 100;
  expect(shelf.keep("one", draft("first and more of it".repeat(10)))).toBe(false);
  expect({ ...kept }).toEqual(before);
  expect(shelf.keep("one", null)).toBe(true);
  expect({ ...kept }).toEqual({});
});

it("gives what a window left to one other window, until that lets go of it", async () => {
  browser(1_000);
  const shelf = wordShelf("a.docx");
  shelf.keep("one", draft("first"));
  const [found] = await shelf.left();
  expect([found?.window, found?.kept]).toEqual(["one", draft("first")]);
  expect(await shelf.left()).toEqual([]);
  found!.letGo();
  await Promise.resolve();
  await Promise.resolve();
  expect((await shelf.left()).map(({ window }) => window)).toEqual(["one"]);
});
