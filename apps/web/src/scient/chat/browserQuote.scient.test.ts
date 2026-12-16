import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { browserQuoteSource } from "./browserQuote";

vi.mock("../documentExport/htmlPdfSourceStore", () => ({
  readHtmlPdfRelation: () => ({
    authorizedUrl: "http://localhost:5000/api/assets/temporary/report.html",
    source: { _tag: "workspace-html", absolutePath: "/project/report.html" },
  }),
}));
const ref = { environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("thread") };
it("only attributes the tracked HTML page to its file and never saves its temporary URL", () => {
  expect(
    browserQuoteSource(ref, "tab", "http://localhost:5000/api/assets/temporary/report.html#intro"),
  ).toBe("/project/report.html");
  expect(
    browserQuoteSource(ref, "tab", "http://localhost:5000/api/assets/other/report.html"),
  ).not.toContain("other");
  expect(browserQuoteSource(ref, "tab", "https://example.com/second?q=test#intro")).toBe(
    "https://example.com/second",
  );
});
