import { afterEach, expect, it, vi } from "vite-plus/test";
import { DictatedDraft, languageGroup, quality } from "./dictationMeasure";
import type { Fields } from "../analytics/experience";

function fixture() {
  vi.spyOn(performance, "now").mockReturnValue(0);
  const draft = new DictatedDraft("draft", "local");
  const observe = Object.assign(vi.fn<(name: string, fields?: Fields) => void>(), {
    context: "current",
  });
  const part = {
    observe,
    fields: { engineClass: "local-whisper", languageGroup: "he" },
    start: 0,
  };
  return { draft, part, observe };
}

afterEach(() => vi.restoreAllMocks());

it("ignores typing outside dictated spans, shifts offsets and counts an edit only within the span", () => {
  const { draft, part, observe } = fixture();
  draft.append(2, 9, 6, part);
  draft.change("a: secret", "new a: secret");
  draft.change("new a: secret", "new a: secrex");
  const receipt = draft.dispatch();
  receipt("queued");
  receipt("unconfirmed");
  expect(observe).toHaveBeenCalledTimes(2);
  expect(observe).toHaveBeenLastCalledWith(
    "queued",
    expect.objectContaining({ mixedTyping: true, clips: 1, edit: "minor" }),
  );
  expect(JSON.stringify(observe.mock.calls)).not.toContain("secret");
});
it("tracks multiple clips, removes attribution on a context change, and deduplicates restoration", () => {
  const { draft, part, observe } = fixture();
  draft.append(0, 4, 4, part);
  expect(draft.matches("draft", "remote")).toBe(false);
  expect(
    draft.matches("draft", "local", {
      ...part,
      observe: Object.assign(vi.fn(), { context: "other" }),
    }),
  ).toBe(false);
  draft.append(4, 9, 4, { ...part, fields: { engineClass: "chatgpt", languageGroup: "en" } });
  const receipt = draft.dispatch();
  receipt("unconfirmed");
  receipt("restored");
  receipt("restored");
  expect(observe.mock.calls.map(([s]) => s)).toEqual(["dispatched", "unconfirmed", "restored"]);
  expect(observe.mock.calls[1]?.[1]).toMatchObject({
    engineClass: "mixed",
    languageGroup: "mixed",
    clips: 2,
    edit: "none",
  });
  vi.spyOn(performance, "now").mockReturnValue(1_800_001);
  expect(draft.matches("draft", "local")).toBe(false);
});
it.each([
  ["a,bc", "a.bc", "punctuation"],
  ["abcd", "", "removed"],
  ["abcd", "xyz", "substantial"],
])("describes bounded changes from %s", (before, after, edit) => {
  const { draft, part, observe } = fixture();
  draft.append(0, 4, 4, part);
  draft.change(before, after);
  draft.close("discarded");
  expect(observe).toHaveBeenLastCalledWith("discarded", expect.objectContaining({ edit }));
});
it("never treats an unobserved replacement as an unchanged send", () => {
  const { draft, part, observe } = fixture();
  draft.append(0, 4, 4, part);
  draft.dispatch(8)("accepted");
  expect(observe).toHaveBeenLastCalledWith(
    "accepted",
    expect.objectContaining({ edit: "unknown" }),
  );
});
it("reports only broad language and amplitude classes", () => {
  const clip = {
    wavBytes: new Uint8Array(364),
    base64: "",
    sampleRateHz: 24000 as const,
    durationMs: 7,
  };
  expect(quality(clip)).toBe("quiet");
  const view = new DataView(clip.wavBytes.buffer);
  view.setInt16(44, 32767, true);
  expect(quality(clip)).toBe("clipping");
  view.setInt16(44, 2000, true);
  expect(quality(clip)).toBe("normal");
  expect([languageGroup("he-IL"), languageGroup("private")]).toEqual(["he", "other"]);
});

it("keeps a blocked draft and attributes a restored retry exactly once", () => {
  const { draft, part, observe } = fixture();
  draft.append(0, 4, 4, part);
  const ownership = vi.fn();
  const blocked = draft.dispatch(4, ownership);
  blocked("settled");
  expect(ownership).not.toHaveBeenCalled();
  const reject = draft.dispatch(4, ownership);
  reject("cleared");
  reject("attempted");
  reject("rejected");
  reject("restored");
  reject("restored");
  reject("settled");
  expect(ownership.mock.calls.map(([, attached]) => attached)).toEqual([false, true]);
  const retry = draft.dispatch(4, ownership);
  retry("cleared");
  retry("attempted");
  retry("accepted");
  retry("settled");
  retry("restored");
  expect(observe.mock.calls.map(([step]) => step)).toEqual([
    "dispatched",
    "blocked",
    "dispatched",
    "rejected",
    "restored",
    "dispatched",
    "accepted",
  ]);
  expect(observe.mock.calls.at(-1)?.[1]).toMatchObject({ resubmitted: true, edit: "none" });
  expect(ownership.mock.calls.at(-1)?.[1]).toBe(false);
});

it("reserves unconfirmed for attempts without a durable command result", () => {
  const { draft, part, observe } = fixture();
  draft.append(0, 4, 4, part);
  const receipt = draft.dispatch();
  receipt("attempted");
  receipt("settled");
  expect(observe.mock.calls.at(-1)?.[0]).toBe("unconfirmed");
});
