import { assert, expect, it } from "vite-plus/test";

import { AgentDesk } from "./agentDesk.ts";
import type { OfficeAgentEdit } from "./agentEdits.ts";
import { OfficeDocument } from "./officeDocument.ts";
import { all, together } from "./testDocument.ts";
import { wordFile } from "./testPeers.ts";

const author = "Scient agent";

it("keeps the source read that an abstract was based on while it waits", async () => {
  const { ada, shared, document, everywhere } = together([
    "Abstract: pending",
    "Results: 18",
    "End",
  ]);
  const desk = new AgentDesk("agent:1");
  const original = document.read();
  desk.read(original, original);
  const summary = original[0]!.id;
  const source = original[1]!.id;
  const propose = (count: string) =>
    desk.edit([{ op: "replace", paragraph: summary, old: "pending", new: count }], {
      author,
      dependsOn: [source],
    });
  const pending = propose("18");
  ada.type(1, "1", 9);
  ada.sync();
  // A second request reads the new number before the first one is executed.
  const current = document.read();
  desk.read([current[1]!], current);
  const refused = expect(pending.run(document, "d")).rejects.toThrow(/now reads: Results: 118/u);
  shared.go();
  await refused;
  pending.leave();
  assert.deepEqual(everywhere(), all("Abstract: pending|Results: 118|End"));

  ada.type(2, "New ");
  const updated = propose("118");
  const reply = updated.run(document, "d");
  shared.go();
  await reply;
  updated.leave();
  assert.deepEqual(everywhere(), all("Abstract: 118|Results: 118|New End"));
});

it("distinguishes source sets for retries, including read-only sources", async () => {
  const document = new OfficeDocument(wordFile(["Abstract", "Results"]));
  const desk = new AgentDesk("agent:1");
  const current = document.read();
  const summary = current[0]!.id;
  const results = current[1]!.id;
  const header = current.find((p) => p.story.endsWith("header1.xml"))!;
  desk.read([current[0]!, current[1]!], current);
  const insert: OfficeAgentEdit[] = [{ op: "insert", after: summary, text: ["Caption"] }];
  const submit = async (dependsOn: string[]) => {
    const request = desk.edit(insert, { author, dependsOn });
    try {
      return await request.run(document, "d");
    } finally {
      request.leave();
    }
  };
  const first = await submit([results]);
  await expect(submit([results, header.id])).rejects.toThrow(/not read yet/u);
  desk.read([header], document.read());
  const second = await submit([results, header.id]);
  assert.notEqual(second.edit, first.edit);
  assert.equal((await submit([header.id, results])).edit, second.edit);
  assert.deepEqual(
    document
      .read()
      .filter((p) => p.story === "body")
      .map((p) => p.text),
    ["Abstract", "Caption", "Caption", "Results"],
  );
});
