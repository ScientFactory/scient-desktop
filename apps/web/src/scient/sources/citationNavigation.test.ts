import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mSource } from "gt-react";
import type * as GTReact from "gt-react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { openCitation } from "./citationNavigation";
import type { LibraryCitationCandidate } from "./libraryCitations";

// Each catalog load waits for the test, so a later click can land while an earlier one waits.
const state = vi.hoisted(() => ({
  catalogs: [] as Array<PromiseWithResolvers<unknown>>,
  openLibrarySource: vi.fn(),
  showMenu: vi.fn(async (): Promise<string | null> => "0"),
}));

vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof GTReact>()),
  getMessages: () => {
    const catalog = Promise.withResolvers<unknown>();
    state.catalogs.push(catalog);
    return catalog.promise;
  },
}));
vi.mock("./librarySourceRequest", () => ({ openLibrarySource: state.openLibrarySource }));
vi.mock("~/localApi", () => ({
  readLocalApi: () => ({ contextMenu: { show: state.showMenu } }),
}));
// These citations open details, never a PDF; this keeps pdf.js, which needs a DOM, out.
vi.mock("../annotations/pdfQuotePageLabels", () => ({}));

const environmentId = EnvironmentId.make("citations");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const source = (sourceId: string, citationKey: string): LibraryCitationCandidate => ({
  sourceId,
  citationKey,
  label: sourceId,
  title: null,
});
// Two sources share Lovelace's key, so citing it asks which one to open.
const candidates = [
  source("lovelace", "lovelace1843"),
  source("lovelace-copy", "lovelace1843"),
  source("turing", "turing1950"),
  source("hopper", "hopper1952"),
];

function click(key: string): void {
  expect(
    openCitation({
      environmentId,
      threadRef,
      root: "/project",
      documentPath: null,
      candidates,
      items: [{ key, locator: null }],
      at: { x: 1, y: 2 },
    }),
  ).toBe(true);
}

async function catalogLoads(count: number) {
  await vi.waitFor(() => expect(state.catalogs).toHaveLength(count));
  return state.catalogs;
}

afterEach(() => {
  state.catalogs.length = 0;
  vi.clearAllMocks();
});

describe("a later citation click wins", () => {
  it("does not open the Library details of a click superseded while its catalog loads", async () => {
    click("turing1950");
    await catalogLoads(1);
    click("hopper1952");
    const [first, second] = await catalogLoads(2);
    // The superseded click's catalog arrives first, so it would open first.
    first!.resolve(mSource);
    second!.resolve(mSource);
    await vi.waitFor(() => expect(state.openLibrarySource).toHaveBeenCalled());
    expect(state.openLibrarySource).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sourceId: "hopper" }),
    );
  });

  it("does not show the chooser of a click superseded while its catalog loads", async () => {
    click("lovelace1843");
    await catalogLoads(1);
    click("hopper1952");
    const [first, second] = await catalogLoads(2);
    first!.resolve(mSource);
    second!.resolve(mSource);
    await vi.waitFor(() => expect(state.openLibrarySource).toHaveBeenCalled());
    expect(state.showMenu).not.toHaveBeenCalled();
    expect(state.openLibrarySource).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sourceId: "hopper" }),
    );
  });
});
