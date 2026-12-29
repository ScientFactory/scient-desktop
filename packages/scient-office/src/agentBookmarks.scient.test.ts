import { expect, it } from "vite-plus/test";

import { type AgentCall, AgentDesk } from "./agentDesk.ts";
import { OfficeDocument, type WordParagraph } from "./officeDocument.ts";
import { all, together } from "./testDocument.ts";
import { partOf, runXml, smallFile } from "./testPeers.ts";

it.each(["selection", "quote", "suggestion", "batch"])(
  "protects a Word cross-reference when a %s would erase its bookmark",
  async (mode) => {
    const document = new OfficeDocument(
      smallFile([
        '<w:p><w:del w:id="2" w:author="Ada"><w:r><w:delText>old </w:delText></w:r></w:del>' +
          '<w:bookmarkStart w:id="4" w:name="_Ref1"/>' +
          runXml("Source") +
          '<w:bookmarkEnd w:id="4"/>' +
          runXml(" note") +
          "</w:p>",
        '<w:p><w:fldSimple w:instr=" REF _Ref1 ">' + runXml("Source") + "</w:fldSimple></w:p>",
      ]),
    );
    const desk = new AgentDesk("agent:1");
    const before = document.read();
    desk.read(before, before);
    const { id: paragraph } = before[0]!;
    const note = { op: "replace", paragraph, old: "note", new: "entry" } as const;
    const author = "Scient";
    // The rightmost change runs first, so the second one covers the remaining bookmark.
    const quoted =
      mode === "batch"
        ? ([
            { op: "replace", paragraph, old: "rce", new: "" },
            { op: "replace", paragraph, old: "Sou", new: "" },
          ] as const)
        : ([{ op: "replace", paragraph, old: "Source", new: "" }] as const);
    const request =
      mode === "selection"
        ? desk.replaceSelection("handle", "", () => selected(before[0]!, "Source"))
        : desk.edit([note, ...quoted], {
            author,
            suggest: mode === "suggestion",
          });
    await expect(run(document, request)).rejects.toThrow(/bookmark/u);
    expect(document.isSameSince(0)).toBe(true);
    expect(document.read()).toEqual(before);

    await run(document, desk.edit([note], { author }));
    expect(document.read()[0]!.text).toBe("Source entry");
    const saved = document.save();
    expect(saved.faults).toEqual([]);
    expect(partOf(saved.bytes)).toMatch(
      /bookmarkStart[^>]*_Ref1.*Source.*bookmarkEnd.*REF _Ref1/su,
    );
    document.destroy();
  },
);

async function run(document: OfficeDocument, call: AgentCall) {
  try {
    return await call.run(document, "d");
  } finally {
    call.leave();
  }
}

function selected(p: WordParagraph, text: string) {
  const offset = p.text.indexOf(text);
  const end = offset + text.length;
  return {
    text,
    from: { paragraph: p.id, offset },
    to: { paragraph: p.id, offset: end },
    model: [p.offsets[offset]!, p.offsets[end - 1]! + 1] as const,
  };
}

const bold = (text: string) => `<w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r>`;
const marked = (text: string, name: string, id = 4) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${text}<w:bookmarkEnd w:id="${id}"/>`;

it.each(["Methods", "X", "🧪"])(
  "keeps both heading targets and bold when replacing %s in one undo",
  async (text) => {
    const heading = (word: string) => marked(marked(bold(word), "_Ref1"), "_Toc123", 5);
    const { shared, document, everywhere } = together([
      `<w:p>${runXml("A ")}${heading(text)}${runXml(" here")}</w:p>`,
      "End",
    ]);
    const desk = new AgentDesk("agent:1");
    const target = selected(document.read()[0]!, text);
    const request = run(
      document,
      desk.replaceSelection("h", "Materials", () => target),
    );
    shared.go();
    const { edit } = await request;
    expect(everywhere()).toEqual(all("A Materials here|End"));
    expect(partOf(document.save().bytes)).toContain(heading("Materials"));
    const undo = run(document, desk.undo(edit!));
    shared.go();
    await undo;
    expect(everywhere()).toEqual(all(`A ${text} here|End`));
    expect(partOf(document.save().bytes)).toContain(heading(text));
    document.destroy();
  },
);

it("edits across a point bookmark and keeps the Word cursor marker", async () => {
  const document = new OfficeDocument(
    smallFile([`<w:p>${runXml("the co")}${marked("", "_GoBack")}${runXml("hort end")}</w:p>`]),
  );
  const desk = new AgentDesk("agent:1");
  const rows = document.read();
  desk.read(rows, rows);
  await run(
    document,
    desk.edit([{ op: "replace", paragraph: rows[0]!.id, old: "cohort", new: "group" }], {
      author: "Scient",
    }),
  );
  expect(document.read()[0]!.text).toBe("the group end");
  expect(partOf(document.save().bytes)).toContain(marked("", "_GoBack"));
  document.destroy();
});

it.each([
  ["accept", "Methods", "Materials"],
  ["reject", "Methods", "Materials"],
  ["accept", "Study methods", "Study design"],
] as const)("keeps the bookmark after %s for %s", async (decision, old, replacement) => {
  const document = new OfficeDocument(
    smallFile([
      `<w:p>${runXml("A ")}${marked(bold(old), "_Ref1")}${runXml(" here")}</w:p>`,
      '<w:p><w:fldSimple w:instr=" REF _Ref1 ">' + runXml(old) + "</w:fldSimple></w:p>",
    ]),
  );
  const desk = new AgentDesk("agent:1");
  const rows = document.read();
  desk.read(rows, rows);
  const paragraph = rows[0]!.id;
  await run(
    document,
    desk.edit([{ op: "replace", paragraph, old, new: replacement }], {
      author: "Scient",
      suggest: true,
    }),
  );
  const revisions = document.read()[0]!.revisions;
  expect(revisions).toMatchObject([
    {
      kind: "replace",
      author: "Scient",
      original: old.split(" ").at(-1),
      proposed: replacement.split(" ").at(-1),
      reviewable: true,
    },
  ]);
  await run(
    document,
    desk.edit([{ op: "review", paragraph, revision: revisions[0]!.id, decision }], {
      author: "Scient",
    }),
  );
  const saved = document.save();
  expect(saved.faults).toEqual([]);
  const anchor = partOf(saved.bytes)
    .split('<w:bookmarkStart w:id="4" w:name="_Ref1"/>')[1]!
    .split('<w:bookmarkEnd w:id="4"/>')[0]!;
  expect(anchor).toContain("<w:b/>");
  expect(anchor.replace(/<[^>]+>/gu, "")).toBe(decision === "accept" ? replacement : old);
  expect(partOf(saved.bytes)).toContain(" REF _Ref1 ");
  document.destroy();
});

it("revises the end of its own bookmarked suggestion and leaves the adjacent author alone", async () => {
  const pending = '<w:ins w:id="51" w:author="Ada">' + runXml("new ") + "</w:ins>";
  const document = new OfficeDocument(
    smallFile([`<w:p>${marked(runXml("Study ") + pending + bold("methods"), "_Toc123")}</w:p>`]),
  );
  const desk = new AgentDesk("agent:1");
  const propose = (who: AgentDesk, old: string, text: string) => {
    const rows = document.read();
    who.read(rows, rows);
    return run(
      document,
      who.edit([{ op: "replace", paragraph: rows[0]!.id, old, new: text }], {
        author: "Scient",
        suggest: true,
      }),
    );
  };
  await propose(desk, "methods", "main design");
  const before = document.read();
  await expect(propose(new AgentDesk("agent:2"), "design", "plan")).rejects.toThrow(/suggestion/u);
  expect(document.read()).toEqual(before);
  const { edit } = await propose(desk, "design", "plan");
  const [changed] = document.read();
  expect(changed!.revisions).toMatchObject([
    { kind: "insert", author: "Ada", proposed: "new " },
    { kind: "replace", author: "Scient", original: "methods", proposed: "main plan" },
  ]);
  const xml = partOf(document.save().bytes);
  expect(
    xml.slice(xml.indexOf("_Toc123"), xml.indexOf("<w:bookmarkEnd")).replace(/<[^>]+>/gu, ""),
  ).toContain("Study new methodsmain plan");
  await run(document, desk.undo(edit!));
  expect(document.read()).toEqual(before);
  document.destroy();
});

it.each(["bookmark", "content control", "hyperlink", "comment"] as const)(
  "protects an enclosed %s but permits replacing just its text",
  async (kind) => {
    const word = "<w:r><w:t>Alpha</w:t></w:r>";
    const wrapped = {
      bookmark: marked(word, "Source"),
      "content control": `<w:sdt><w:sdtPr><w:tag w:val="result-3"/></w:sdtPr><w:sdtContent>${word}</w:sdtContent></w:sdt>`,
      hyperlink: `<w:hyperlink w:anchor="End">${word}</w:hyperlink>`,
      comment: word,
    }[kind];
    const document = new OfficeDocument(
      smallFile([
        `<w:p>${runXml("p ")}${wrapped}${runXml(" s")}</w:p>`,
        `<w:p>${marked(runXml("End"), "End", 5)}</w:p>`,
      ]),
    );
    const desk = new AgentDesk("agent:1");
    const rows = document.read();
    desk.read(rows, rows);
    const paragraph = rows[0]!.id;
    if (kind === "comment") {
      const { changed } = await run(
        document,
        desk.edit([{ op: "comment", paragraph, text: "Alpha", comment: "Check" }], {
          author: "Ada",
        }),
      );
      await run(
        document,
        desk.edit(
          [
            {
              op: "replyComment",
              paragraph,
              commentId: changed[0]!.comments![0]!.id,
              text: "Checked",
            },
          ],
          { author: "Ben" },
        ),
      );
    }
    const before = document.read();
    const bytes = partOf(document.save().bytes);
    const replace = (text: string) =>
      run(
        document,
        desk.replaceSelection(text, "Beta", () => selected(before[0]!, text)),
      );
    await expect(replace("p Alpha s")).rejects.toThrow(kind);
    expect(document.read()).toEqual(before);
    expect(partOf(document.save().bytes)).toBe(bytes);
    await replace("Alpha");
    expect(document.read()[0]!.text).toBe("p Beta s");
    if (kind === "comment")
      expect(document.read()[0]!.comments).toMatchObject([{ text: "Check" }, { text: "Checked" }]);
    else expect(partOf(document.save().bytes)).toContain(wrapped.replace("Alpha", "Beta"));
    document.destroy();
  },
);
