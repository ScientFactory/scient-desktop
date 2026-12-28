import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeComposerCitation } from "@t3tools/shared/composerCitations";
import { expect, it } from "vite-plus/test";
import { projectInlineReferences } from "./inlineReferences.ts";

it("exports the browser passage with its source, without attributing it to an assistant", () => {
  const text = serializeComposerCitation({
    kind: "browser",
    version: 1,
    environmentId: EnvironmentId.make("env"),
    threadId: ThreadId.make("thread"),
    tabId: "tab",
    title: "Report",
    source: "/project/report.html",
    text: "Quoted text",
  });
  const { references } = projectInlineReferences({
    text,
    records: [],
    attachments: [],
    roots: ["/project"],
  });
  expect(references).toMatchObject([
    { label: "Browser quote", place: "Report · report.html", text: "Quoted text" },
  ]);
});
