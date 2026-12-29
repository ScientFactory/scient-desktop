import { expect, it, vi } from "vite-plus/test";

import { runXml } from "../testPeers.ts";
import { desk, inFile, withPage } from "./testPage.ts";
import { elements, pair, REVISION, valueOf } from "./testRoom.ts";

const withDeletion = (text: string) =>
  `<w:p>${runXml("a")}<w:del w:id="1" w:author="Cy" w:date="${REVISION.date}"><w:r><w:delText>${text}</w:delText></w:r></w:del>${runXml("z")}</w:p>`;

it.each([
  ["gone", 0, "Xa[gone]z"],
  ["gone", 1, "aX[gone]z"],
  ["gone", 5, "a[gone]Xz"],
  ["gone", 6, "a[gone]zX"],
  ["10", 1, "aX[10]z"],
  [".", 2, "a[.]Xz"],
] as const)("keeps the deletion of %s open when typing at %i", (text, offset, expected) => {
  const { a, b, server, go, apart } = pair([withDeletion(text), "End"]);
  a.type(0, "X", offset);
  go();
  expect(inFile(server)).toEqual([expected, "End"]);
  expect(elements(server.pkg, "del").map((node) => valueOf(node, "author"))).toEqual(["Cy"]);
  expect([a.why, b.why, apart()]).toEqual([[], [], []]);
  expect(a.step("undo")).toBe(true);
  go();
  expect(inFile(server)).toEqual([`a[${text}]z`, "End"]);
  expect(apart()).toEqual([]);
});

it("takes the deletion in the same step when typing inside the struck text", () => {
  vi.useFakeTimers();
  try {
    withPage();
    const { ben, server } = desk([withDeletion("gone")]);
    ben.take();
    ben.click(0, 3);
    ben.press("X");
    ben.go();
    expect(inFile(server)).toEqual(["aXz"]);
    expect(ben.session.undo()).toBe(true);
    ben.go();
    expect(inFile(server)).toEqual(["a[gone]z"]);
    ben.click(0, 5);
    ben.press("Y");
    ben.go();
    expect(inFile(server)).toEqual(["a[gone]Yz"]);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["insertHardBreak", "insertTab"] as const)(
  "%s accepts a deletion only if the cursor was inside it",
  (op) => {
    for (const offset of [1, 3, 5]) {
      const { a, server, go, apart } = pair([withDeletion("gone"), "End"]);
      expect(a.op({ op, paragraphId: a.place(0), offset })).toBe(true);
      go();
      expect(elements(server.pkg, op === "insertTab" ? "tab" : "br")).toHaveLength(1);
      expect(elements(server.pkg, "del")).toHaveLength(offset === 3 ? 0 : 1);
      expect(apart()).toEqual([]);
      expect(a.step("undo")).toBe(true);
      go();
      expect(inFile(server)).toEqual(["a[gone]z", "End"]);
      expect(apart()).toEqual([]);
    }
  },
);
