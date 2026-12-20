import { describe, expect, it } from "@effect/vitest";
import * as Yazl from "yazl";

import {
  anchorTail,
  checkInsertion,
  htmlTextLines,
  markdownLines,
  readDocDiscussion,
  textExportLines,
} from "./docDiscussion.ts";

const zip = async (files: Record<string, string>) => {
  const file = new Yazl.ZipFile();
  for (const [name, text] of Object.entries(files)) file.addBuffer(Buffer.from(text), name);
  file.end();
  const chunks: Buffer[] = [];
  for await (const chunk of file.outputStream) chunks.push(chunk as Buffer);
  return new Uint8Array(Buffer.concat(chunks));
};

describe("readDocDiscussion", () => {
  it("quotes the original text under a pending replacement and keeps later offsets aligned", async () => {
    const bytes = await zip({
      "word/document.xml":
        '<w:document><w:body><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Trial </w:t></w:r>' +
        '<w:ins w:author="Ann" w:date="D1"><w:r><w:t>green</w:t></w:r></w:ins>' +
        '<w:del w:author="Ann" w:date="D1"><w:r><w:delText>blue</w:delText></w:r></w:del>' +
        '<w:r><w:t> baseline.</w:t></w:r><w:commentRangeEnd w:id="0"/></w:p>' +
        '<w:p><w:commentRangeStart w:id="1"/><w:r><w:t>Next</w:t></w:r><w:commentRangeEnd w:id="1"/></w:p></w:body></w:document>',
      "word/comments.xml":
        '<w:comments><w:comment w:id="0" w:author="A"><w:p><w:r><w:t>Check</w:t></w:r></w:p></w:comment>' +
        '<w:comment w:id="1" w:author="A"><w:p><w:r><w:t>Another</w:t></w:r></w:p></w:comment></w:comments>',
    });
    const discussion = await readDocDiscussion(bytes);
    expect(discussion.comments[0]?.quote).toBe("Trial blue baseline.");
    expect(discussion.comments[1]?.at).toBe("Trial blue baseline.\n".length);
    expect(discussion.suggestions).toMatchObject([
      { kind: "replace", replaces: "blue", text: "green" },
    ]);
  });

  it("reads anchored comments, replies, resolution and pending suggestions from a DOCX export", async () => {
    const bytes = await zip({
      "word/document.xml":
        "<w:document><w:body>" +
        '<w:p><w:r><w:t>Intro </w:t></w:r><w:commentRangeStart w:id="0"/><w:r><w:t>Results</w:t></w:r><w:commentRangeEnd w:id="0"/></w:p>' +
        '<w:p><w:r><w:t>Keep this. </w:t></w:r><w:del w:author="Ann" w:id="1" w:date="D1"><w:r><w:delText>Old.</w:delText></w:r></w:del><w:ins w:author="Ann" w:id="1" w:date="D1"><w:r><w:t>New.</w:t></w:r></w:ins></w:p>' +
        '<w:p><w:r><w:t>Tail</w:t></w:r><w:ins w:author="Bo" w:id="2"><w:r><w:t> added</w:t></w:r></w:ins></w:p>' +
        "</w:body></w:document>",
      "word/comments.xml":
        '<w:comments><w:comment w:id="0" w:author="Ann" w:date="C0"><w:p w14:paraId="P0"><w:r><w:t>Check numbers</w:t></w:r></w:p></w:comment>' +
        '<w:comment w:id="1" w:author="Bo"><w:p w14:paraId="P1"><w:r><w:t>Done</w:t></w:r></w:p></w:comment></w:comments>',
      "word/commentsExtended.xml":
        '<w15:commentsEx><w15:commentEx w15:paraId="P0" w15:done="1"/><w15:commentEx w15:paraId="P1" w15:paraIdParent="P0"/></w15:commentsEx>',
    });
    const discussion = await readDocDiscussion(bytes);
    expect(discussion.comments).toEqual([
      {
        author: "Ann",
        date: "C0",
        text: "Check numbers",
        quote: "Results",
        at: 6,
        resolved: true,
        replies: [{ author: "Bo", text: "Done" }],
      },
    ]);
    expect(discussion.suggestions).toEqual([
      {
        kind: "replace",
        author: "Ann",
        date: "D1",
        text: "New.",
        replaces: "Old.",
        after: "Keep this. ",
      },
      { kind: "insert", author: "Bo", text: " added", after: "Tail" },
    ]);
  });
});

describe("finding and checking an insertion", () => {
  it("keeps bracketed body text and drops only the trailing comment block", () => {
    const exported = "To do[a][b]\r\n[x] buy milk\r\n[ ] call Bo\r\n[a]Who buys?\r\n[b]Reply";
    expect(textExportLines(exported)).toEqual(["To do", "[x] buy milk", "[ ] call Bo"]);
    expect(textExportLines("[x] done\r\n[a] not a comment")).toEqual([
      "[x] done",
      "[a] not a comment",
    ]);
  });

  it("strips Markdown and comment markers down to paragraph text", () => {
    expect(markdownLines("# **Title**\n\n* item \\*one\\*\n\n| a | b |\n| --- | --- |\n")).toEqual([
      "Title",
      "item *one*",
      " a | b",
    ]);
    expect(textExportLines("Results[a]\r\nnext\r\n[a]Note")).toEqual(["Results", "next"]);
  });

  it("picks the shortest unique tail of the anchor's paragraph", () => {
    const lines = [
      "A long opening paragraph that ends the same way.",
      "Another paragraph that ends the same way.",
    ];
    expect(anchorTail(lines, "Another")).toEqual({
      paragraph: lines[1],
      tail: "nother paragraph that ends the same way.",
    });
    expect(anchorTail(lines, "missing")).toBeUndefined();
  });

  it("accepts new paragraphs right after the anchor and flags everything else", () => {
    const before = ["Head", "Anchor here", "Next"];
    const good = checkInsertion(
      before,
      ["Head", "Anchor here", "New one", "* two", "", "Next"],
      "here",
      ["New one", "two"],
    );
    expect(good).toEqual({ added: ["New one", "* two"], problems: [], trailingBlank: true });
    const moved = checkInsertion(before, ["Head", "New one", "Anchor here", "Next"], "here", [
      "New one",
    ]);
    expect(moved.problems).toEqual([
      'The new text follows "Head" rather than the anchor paragraph.',
    ]);
    const damaged = checkInsertion(before, ["Head", "Anchor here", "New one"], "here", ["New one"]);
    expect(damaged.problems[0]).toContain('"Next"');
  });

  it("reads the visible lines of inserted HTML", () => {
    expect(
      htmlTextLines(
        "<h2>Title &amp; more</h2><p>a <b>b</b></p><table><tr><td>k</td><td>v</td></tr></table>",
      ),
    ).toEqual(["Title & more", "a b", "k", "v"]);
  });
});

it("rejects a second insertion beyond the original blank lines", () => {
  const check = checkInsertion(
    ["Anchor", "", "", "Sentinel"],
    ["Anchor", "New", "", "", "Sentinel", "Elsewhere"],
    "Anchor",
    ["New"],
  );
  expect(check.problems).toContain("Text was added in 2 places.");
});
