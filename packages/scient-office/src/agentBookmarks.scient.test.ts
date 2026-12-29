import { expect, it } from "vite-plus/test";

import { AgentDesk } from "./agentDesk.ts";
import { OfficeDocument } from "./officeDocument.ts";
import { partOf, runXml, smallFile } from "./testPeers.ts";

it.each(["selection", "quote", "suggestion", "batch"])(
  "protects a Word cross-reference when a %s replaces its whole bookmark",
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
    const { id: paragraph, offsets } = before[0]!;
    const note = { op: "replace", paragraph, old: "note", new: "entry" } as const;
    const author = "Scient";
    // The rightmost change runs first, so the second one covers the remaining bookmark.
    const quoted =
      mode === "batch"
        ? ([
            { op: "replace", paragraph, old: "rce", new: "" },
            { op: "replace", paragraph, old: "Sou", new: "Book" },
          ] as const)
        : ([{ op: "replace", paragraph, old: "Source", new: "Book" }] as const);
    const request =
      mode === "selection"
        ? desk.replaceSelection("handle", "Book", () => ({
            from: { paragraph, offset: 0 },
            to: { paragraph, offset: 6 },
            model: [offsets[0]!, offsets[5]! + 1],
            text: "Source",
          }))
        : desk.edit([note, ...quoted], {
            author,
            suggest: mode === "suggestion",
          });
    await expect(request.run(document, "d")).rejects.toThrow(/bookmark/u);
    request.leave();
    expect(document.isSameSince(0)).toBe(true);
    expect(document.read()).toEqual(before);

    const other = desk.edit([note], { author });
    await other.run(document, "d");
    other.leave();
    expect(document.read()[0]!.text).toBe("Source entry");
    const saved = document.save();
    expect(saved.faults).toEqual([]);
    expect(partOf(saved.bytes)).toMatch(
      /bookmarkStart[^>]*_Ref1.*Source.*bookmarkEnd.*REF _Ref1/su,
    );
    document.destroy();
  },
);
