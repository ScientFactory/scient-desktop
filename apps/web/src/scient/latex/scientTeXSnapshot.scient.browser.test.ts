import { expect, it, vi } from "vite-plus/test";
import { randomUUID } from "~/lib/utils";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { loadCompiledDocument, saveCompiledDocument } from "./scientTeXSnapshot";

it("reopens only exact saved projections, evicts old entries and tolerates storage failure", async () => {
  const database = "test-" + randomUUID();
  const open = indexedDB.open.bind(indexedDB);
  const spy = vi
    .spyOn(indexedDB, "open")
    .mockImplementation((_name, version) => open(database, version));
  const source = "First $a$.\r\n\r\nNext.";
  const doc = projectLatexVisualDocument(source);
  const load = (scope: string) => loadCompiledDocument(scope, source, source);
  try {
    expect(await load("0")).toBeNull();
    using written = vi.spyOn(Date, "now").mockReturnValue(1000);
    expect(await saveCompiledDocument("0", doc, source)).toBe(true);
    expect(await load("0")).toStrictEqual(doc);
    expect(await load("1")).toBeNull();
    expect(await loadCompiledDocument("0", source + " ", source)).toBeNull();
    expect(await loadCompiledDocument("0", source, source + " ")).toBeNull();
    written.mockReturnValue(2000);
    for (const id of ["1", "2", "3", "4"])
      expect(await saveCompiledDocument(id, doc, source)).toBe(true);
    expect(await load("0")).toBeNull();
    expect(await load("4")).toStrictEqual(doc);
    spy.mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    expect(await load("4")).toBeNull();
    expect(await saveCompiledDocument("4", doc, source)).toBe(false);
  } finally {
    spy.mockRestore();
    indexedDB.deleteDatabase(database);
  }
});
