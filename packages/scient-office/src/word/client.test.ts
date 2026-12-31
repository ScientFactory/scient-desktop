import * as NodeUtil from "node:util";

import { describe, expect, it } from "vite-plus/test";

import { TestClient, TestShelf } from "../testClient.ts";
import { smallFile } from "../testPeers.ts";
import type { WordKept } from "./client.ts";

/** What was begun without a timer is over. */
const settled = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const DOSE = ["Dose 100 mg", "End"];
const OUTSIDE = ["Outside", "End"];

/** A window that has the turn, on a server that never answers. */
async function open(
  shelf: TestShelf,
  window: string,
  documentId = "old",
  lines: ReadonlyArray<string> = DOSE,
  isSlow = false,
) {
  const page = new TestClient({ send: async () => true, again: () => {} }, shelf, isSlow);
  const become = async (id: string, body: ReadonlyArray<string>) => {
    const file = base64(smallFile(body));
    const more = { author: "Ada", window: `${window}-${id}`, entries: [], seq: 0 };
    page.client.hear({ _tag: "opened", documentId: id, file, ...more });
    await settled();
    page.client.hear({ _tag: "turn", word: JSON.stringify({ turn: 1 }) });
    await settled();
  };
  await become(documentId, lines);
  return Object.assign(page, { become });
}
const edits = {
  deleteDigit: (page: TestClient) => page.erase(0, 7, 8),
  retype: (page: TestClient) => {
    page.erase(0, 5, 8);
    page.type(0, "10", 5);
  },
};

/** Both the live session and the shelf hand edits to the same draft comparison. */
async function replaced(
  how: "closed" | "open",
  edit: (page: TestClient) => void,
  lines: ReadonlyArray<string>,
) {
  const shelf = new TestShelf();
  const first = await open(shelf, "one");
  edit(first);
  if (how === "closed") first.close();
  else await first.become("new", lines);
  const page = how === "closed" ? await open(shelf, "two", "new", lines) : first;
  expect(page.texts).toEqual(lines);
  return [page.drafts, page.view.refused];
}

describe("a file replaced while edits were pending", () => {
  it.each([
    ["closed", "deleteDigit", OUTSIDE, ["Dose 10 mg"]],
    ["open", "retype", OUTSIDE, ["Dose 10 mg"]],
    ["closed", "retype", ["Dose 10 mg", "End"], []],
    ["open", "deleteDigit", ["Dose 10 mg daily", "End"], []],
  ] as const)("keeps only a missing dose correction (%s, %s)", async (how, edit, lines, drafts) => {
    expect(await replaced(how, edits[edit], lines)).toEqual([drafts, null]);
  });
  it("reports a failed erasure unless the paragraph is empty or gone", async () => {
    const empty = (page: TestClient) => page.erase(1, 0, 3);
    expect(await replaced("closed", empty, DOSE)).toEqual([[], "stale"]);
    for (const lines of [["Dose 100 mg", ""], ["Dose 100 mg"]])
      expect(await replaced("closed", empty, lines)).toEqual([[], null]);
  });
  it("reports formatting that could not be carried over", async () => {
    expect(await replaced("open", (page) => page.bold(0), OUTSIDE)).toEqual([[], "stale"]);
  });
  it("leaves what they changed back, if someone changed that place", async () => {
    const edit = (page: TestClient) => {
      page.type(0, "5", 5);
      page.erase(0, 5, 6);
    };
    // Whether the first of these got there nobody knows.
    for (const [line, drafts] of [
      ["Dose 100 mg", []],
      ["Dose 100 mg daily", []],
      ["Dose 5100 mg", ["Dose 100 mg"]],
      ["Dose 250 mg", ["Dose 100 mg"]],
    ] as const) {
      expect(await replaced("closed", edit, [line, "End"])).toEqual([drafts, null]);
    }
  });
});

/** What Scient kept of an edit before it kept the paragraphs with it. */
async function older(draft?: string) {
  const shelf = new TestShelf();
  const page = await open(shelf, "one");
  page.type(0, "5", 5);
  page.close();
  const [[window, { documentId, left }]] = [...shelf.kept] as [[string, WordKept]];
  const drafts = (left.last ?? []).map((each) => ({ ...each, text: draft ?? "", at: 0 }));
  const { waiting } = left;
  shelf.kept.set(window, {
    documentId,
    left: { waiting, drafts: draft === undefined ? [] : drafts },
  });
  const isThere = () => {
    const kept = shelf.kept.get(window);
    return (
      kept?.documentId === documentId && NodeUtil.isDeepStrictEqual(kept.left.waiting, waiting)
    );
  };
  return { shelf, window, isThere };
}

it.each(["old", "new"])(
  "says once that a new look was not done before the last window closed: %s",
  async (id) => {
    const shelf = new TestShelf();
    const left = { waiting: [], drafts: [], last: [], isLost: true as const };
    shelf.kept.set("before", { documentId: "old", left });
    const page = await open(shelf, "one", id);
    expect([page.drafts, page.view.refused]).toEqual([[], "other"]);
    expect(shelf.kept.has("before")).toBe(false);
    page.close();
    expect((await open(shelf, "two", id)).view.refused).toBeNull();
  },
);

describe("an edit that an older Scient kept", () => {
  it("goes in where it was made, and nothing is said", async () => {
    const { shelf, window } = await older();
    const page = await open(shelf, "two");
    expect(page.texts).toEqual(["Dose 5100 mg", "End"]);
    expect([page.drafts, page.view.refused, page.view.hasUnread]).toEqual([[], null, false]);
    expect([...shelf.kept.keys()]).toEqual(["two-old"]);
    expect(shelf.kept.has(window)).toBe(false);
  });
  it("stays when the file was replaced, however often that is opened", async () => {
    const { shelf, isThere } = await older();
    for (const window of ["two", "three"]) {
      const page = await open(shelf, window, "new", OUTSIDE);
      expect([page.texts, page.drafts]).toEqual([OUTSIDE, []]);
      expect([page.view.hasUnread, page.view.refused, isThere()]).toEqual([true, null, true]);
      page.client.dismissUnread();
      expect(page.view.hasUnread).toBe(false);
      page.close();
      expect([isThere(), shelf.kept.size]).toEqual([true, 1]);
    }
  });
  it("stays beside what is written after it", async () => {
    const { shelf, isThere } = await older("a draft");
    const second = await open(shelf, "two", "new", OUTSIDE);
    expect(second.drafts).toEqual(["a draft"]);
    second.type(1, "less", 3);
    second.close();
    expect([isThere(), shelf.kept.size]).toEqual([true, 2]);
    const third = await open(shelf, "three", "new", OUTSIDE);
    expect([third.texts, third.drafts]).toEqual([["Outside", "Endless"], ["a draft"]]);
    expect([third.view.hasUnread, isThere(), shelf.kept.size]).toEqual([true, true, 2]);
  });
  it("stays as it was while there is no room", async () => {
    const { shelf, window, isThere } = await older("a draft");
    const before = structuredClone(shelf.kept.get(window));
    shelf.isFull = true;
    const page = await open(shelf, "two", "new", OUTSIDE);
    page.type(1, "less", 3);
    expect([page.texts, page.view.hasUnread]).toEqual([["Outside", "Endless"], true]);
    page.close();
    expect([...shelf.kept]).toEqual([[window, before]]);
    shelf.isFull = false;
    const next = await open(shelf, "three", "new", OUTSIDE);
    expect([next.drafts, next.view.hasUnread, isThere()]).toEqual([["a draft"], true, true]);
  });
  it("stays when the window closes before its editor is there", async () => {
    const { shelf, isThere } = await older("a draft");
    (await open(shelf, "two", "old", DOSE, true)).close();
    expect(isThere()).toBe(true);
    const page = await open(shelf, "three");
    expect([page.texts, page.drafts]).toEqual([["Dose 5100 mg", "End"], ["a draft"]]);
    expect([page.view.hasUnread, shelf.kept.size]).toEqual([false, 1]);
  });
  it("stays when the file is replaced before the editor is there", async () => {
    const { shelf, isThere } = await older("a draft");
    const page = await open(shelf, "two", "old", DOSE, true);
    await page.become("new", OUTSIDE);
    page.mount();
    await settled();
    expect([page.texts, page.drafts]).toEqual([OUTSIDE, ["a draft"]]);
    expect([page.view.hasUnread, isThere()]).toEqual([true, true]);
  });
  it("stays when nobody knows any more what it was made on", async () => {
    const { shelf, window, isThere } = await older();
    const { documentId, left } = shelf.kept.get(window)!;
    const waiting = left.waiting.map((each) => ({ ...each, seen: "gone" }));
    shelf.kept.set(window, { documentId, left: { ...left, waiting } });
    const page = await open(shelf, "two");
    expect([page.texts, page.drafts]).toEqual([DOSE, []]);
    expect([page.view.hasUnread, page.view.refused]).toEqual([true, null]);
    expect([isThere(), shelf.kept.get(window)?.left.waiting]).toEqual([false, waiting]);
  });
});

describe("a comment that was being written and not sent", () => {
  const begin = async () => {
    const shelf = new TestShelf();
    const page = await open(shelf, "one");
    page.view.opened!.session.write("Check the");
    page.view.opened!.session.write("Check the dose");
    expect(page.drafts).toEqual([]);
    return { shelf, page };
  };
  it.each(["old", "new"])("is a draft in the next window of the %s document", async (id) => {
    const { shelf, page } = await begin();
    page.close();
    expect((await open(shelf, "two", id)).drafts).toEqual(["Check the dose"]);
  });
  it("is a draft after a crash", async () => {
    const { shelf } = await begin();
    shelf.open.clear();
    expect((await open(shelf, "two")).drafts).toEqual(["Check the dose"]);
  });
  it("is a draft in the document that takes the place of this one", async () => {
    const { page } = await begin();
    await page.become("new", OUTSIDE);
    expect(page.drafts).toEqual(["Check the dose"]);
  });
  it("is nowhere once it was sent or given up", async () => {
    const { shelf, page } = await begin();
    page.view.opened!.session.write(null);
    expect(shelf.kept.size).toBe(0);
    page.close();
    expect((await open(shelf, "two")).drafts).toEqual([]);
  });
});
