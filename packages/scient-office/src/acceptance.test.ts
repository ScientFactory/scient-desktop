import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { assert, describe, it } from "vite-plus/test";

import { applyAgentEdits } from "./agentEdits.ts";
import { OfficeDocument, type OfficeNews, readWord } from "./officeDocument.ts";
import { all, Shared, textOf, together } from "./testDocument.ts";
import { FIXTURE, wordFile } from "./testPeers.ts";
import { differences } from "./word/compare.ts";
import { openWord } from "./word/open.ts";
import { textAndReview } from "./word/read.ts";

// oxlint-disable-next-line effecttsgo/node-builtin-import -- reads one fixture.
import * as NodeFS from "node:fs";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

describe("what becomes part of a document", () => {
  it("says every answer once, in order, and the word about a turn after those before it", () => {
    const { shared, document, ada, ben } = together(["abc"]);
    const news: string[] = [];
    let last = document.entries;
    document.onNews((each: OfficeNews) => {
      if (each.kind === "word") return void news.push(`${each.window.slice(0, 3)} turn`);
      assert.equal(each.seq, last + each.entries.length);
      last = each.seq;
      news.push(...each.entries.map(({ actor }) => actor));
    });
    ada.type(0, "x");
    ada.push();
    ben.type(0, "y");
    ben.push();
    shared.go();
    assert.deepEqual(
      news.filter((each) => each !== "ada turn"),
      ["person:ada", "ben turn", "person:ben"],
    );
    assert.equal(last, document.entries);
  });
  it("gives a window that comes back its name again, also after a restart", () => {
    const { document } = together(["abc"]);
    const name = document.open("ada", "person:ada");
    const { length } = document.record.log;
    assert.equal(document.open("ada", "person:ada"), name);
    assert.equal(document.record.log.length, length);
    const again = new OfficeDocument(document.opening, copy(document.record.log));
    assert.equal(again.open("ada", "person:ada"), name);
    assert.notEqual(again.open("ada", "person:other"), name);
  });
  it("counts only changes as something to save", () => {
    const { document, ada, shared } = together(["abc"]);
    assert.isTrue(document.isSameSince(0));
    ada.type(0, "x");
    ada.sync();
    const { entries } = document.save();
    assert.isFalse(document.isSameSince(0));
    shared.person("dan");
    assert.isTrue(document.isSameSince(entries));
  });
  it("takes no change after one that is lost, and says how many that are", () => {
    const { document, ada } = together(["abc"]);
    for (const letter of "xyz") {
      ada.type(0, letter);
      ada.sync();
    }
    const log = copy(document.record.log);
    const at = log.findIndex(({ entry }) => "effects" in entry);
    const again = new OfficeDocument(document.opening);
    assert.equal(again.replay(log.toSpliced(at + 1, 1)), 1);
    assert.equal(textOf(again.read()), "xabc");
    // What is lost is not in the list, so all that is there can be used again.
    assert.equal(new OfficeDocument(document.opening).replay(again.record.log), 0);
  });

  it("notices text and names that a saved file would not hold", () => {
    const name = (id: string) => (xml: string) => xml.replace("<w:p>", `<w:p w14:paraId="${id}">`);
    const pkg = (text: string, id: string) => openWord(wordFile([text], name(id)));
    assert.deepEqual(differences(pkg("abc", "00000001"), pkg("abc", "00000001")), []);
    assert.lengthOf(differences(pkg("abc", "00000001"), pkg("abd", "00000001")), 1);
    assert.lengthOf(differences(pkg("abc", "00000001"), pkg("abc", "00000002")), 1);
  });

  it("works in a file that calls Word's names something else", () => {
    const parts = unzipSync(wordFile(["abc"]));
    parts["word/document.xml"] = strToU8(
      '<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><x:body><x:p><x:r><x:t>abc</x:t></x:r></x:p></x:body></x:document>',
    );
    const shared = new Shared(zipSync(parts));
    const [ada, ben] = [shared.person("ada"), shared.person("ben")];
    ada.type(0, "X");
    ada.sync();
    ben.type(0, "Y", 4);
    shared.go();
    assert.deepEqual([ada.texts, ben.texts], [["XabcY"], ["XabcY"]]);
    const { bytes, faults } = shared.document.save();
    assert.deepEqual(faults, []);
    assert.equal(textOf(readWord(bytes)), "XabcY");
  });
  it("keeps a real manuscript whole through people, an agent, a save and a restart", async () => {
    const shared = new Shared(new Uint8Array(NodeFS.readFileSync(FIXTURE)));
    const { document } = shared;
    const [ada, ben] = [shared.person("ada"), shared.person("ben")];
    const plain = document
      .read()
      .filter((p) => p.story === "body" && p.text.length > 20 && !p.text.includes("\uFFFC"));
    const [first, second] = plain as [(typeof plain)[0], (typeof plain)[0]];
    const at = (id: string) =>
      ada.port.paragraphs().findIndex(({ paragraphId }) => paragraphId === id);
    ada.type(at(first.id), "עומר ", first.offsets[5]!);
    ada.sync();
    ben.pull();
    ben.type(at(second.id), "BEN ", 0);
    const done = document.command("agent:1", (editor) =>
      applyAgentEdits(
        editor,
        [
          { op: "replace", paragraph: second.id, old: "BEN ", new: "Ben " },
          { op: "insert", after: first.id, text: ["AGENT"] },
        ],
        { author: "Scient agent" },
        new Map(document.read().map((p) => [p.id, textAndReview(p)])),
      ),
    );
    shared.go();
    await done;
    const text = textOf(document.read());
    for (const word of ["עומר ", "Ben ", "AGENT"]) assert.include(text, word);
    const saved = document.save();
    assert.deepEqual(saved.faults, []);
    assert.equal(textOf(readWord(saved.bytes)), text);
    const again = new OfficeDocument(document.opening, copy(document.record.log));
    assert.equal(textOf(again.read()), text);
    for (const { window } of [ada, ben])
      assert.deepEqual(differences(document.pkg, window.shown.pkg), []);
  });
});

describe("a file changed outside", () => {
  const merged = async (base: string[], mine: string[], theirs: string[]) => {
    const document = new OfficeDocument(wordFile(base));
    await document.merge(wordFile(base), wordFile(mine));
    const { conflicts } = await document.merge(wordFile(base), wordFile(theirs));
    const text = textOf(document.read());
    assert.deepEqual(document.save().faults, []);
    document.destroy();
    return { text, conflicts: conflicts.map(({ kind, base }) => `${kind} ${base}`) };
  };
  it.each([
    [
      "a copy of a paragraph",
      ["A b", "C d"],
      ["A b", "XC d"],
      ["A b", "A b", "C d"],
      "A b|A b|XC d",
    ],
    [
      "the same new one in another place",
      ["A", "B", "C"],
      ["A", "N", "B", "C"],
      ["A", "B", "N", "C"],
      "A|N|B|N|C",
    ],
    ["the same new one in the same place", ["A", "B"], ["A", "N", "B"], ["A", "N", "B"], "A|N|B"],
    ["the same new one twice", ["A", "B"], ["A", "N", "B"], ["A", "N", "N", "B"], "A|N|N|B"],
    ["an empty one", ["A", "B"], ["A", "B c"], ["A", "", "B"], "A||B c"],
    ["one in place of the first", ["A", "B"], ["A", "B c"], ["X", "Y", "B"], "X|Y|B c"],
    ["some at the end", ["A"], ["A"], ["A", "X", "Y"], "A|X|Y"],
  ])("takes in %s", async (_, base, mine, theirs, text) => {
    assert.deepEqual(await merged(base, mine, theirs), { text, conflicts: [] });
  });

  it("compares styles by name, and reports one that another program renamed", async () => {
    const styled = (text: string, style: string) =>
      `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const style = (id: string, name: string) =>
      `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/></w:style>`;
    const withStyles = (file: Uint8Array, ...styles: string[]) => {
      const parts = unzipSync(file);
      const xml = strFromU8(parts["word/styles.xml"]!);
      parts["word/styles.xml"] = strToU8(
        xml.replace("</w:styles>", `${styles.join("")}</w:styles>`),
      );
      return zipSync(parts);
    };
    const file = withStyles(
      wordFile([styled("One", "Q1"), styled("Two", "Q1"), styled("Three", "Q2")]),
      style("Q1", "Quote One"),
      style("Q2", "Quote Two"),
    );
    const styles = async (theirs: Uint8Array) => {
      const document = new OfficeDocument(file);
      const { conflicts } = await document.merge(file, theirs);
      const now = document.read().flatMap((p) => (p.story === "body" ? [p.style] : []));
      document.destroy();
      return { now, conflicts: conflicts.map((c) => `${c.kind} ${c.base} → ${c.theirs}`) };
    };
    const body = [styled("One", "A"), styled("Two", "A"), styled("Three", "A")];
    // The same style under another ID, and one paragraph that got another.
    const ids = withStyles(wordFile(body), style("A", "Quote One"));
    assert.deepEqual(await styles(ids), {
      now: ["Quote One", "Quote One", "Quote One"],
      conflicts: [],
    });
    const names = withStyles(wordFile(body), style("A", "quote one"));
    assert.deepEqual(await styles(names), {
      now: ["Quote One", "Quote One", "Quote One"],
      conflicts: ["style-changed Quote One → quote one"],
    });
  });

  it("goes in between the words of someone who is writing", async () => {
    const { file, shared, document, ada, everywhere } = together(["One", "Two"]);
    const other = new Shared(file).person("dan");
    other.type(1, " more", 3);
    ada.type(0, "x");
    const done = document.merge(file, other.port.save());
    shared.go();
    assert.deepEqual((await done).conflicts, []);
    assert.deepEqual(everywhere(), all("xOne|Two more"));
    // Someone else did that, so what she did before stays.
    assert.isFalse(ada.window.steps.can("undo"));
  });
});
