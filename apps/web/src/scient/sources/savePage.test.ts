import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientProjectState } from "@t3tools/contracts/scientProject";
import { expect, it, vi } from "vite-plus/test";

import { paperLibraryAction, savePageToLibrary } from "./savePage";

const folder = (state: ScientProjectState, canInitialize = false, message?: string) => ({
  root: "/work",
  state,
  canInitialize,
  issues: message ? [{ path: "x", message }] : [],
  existingFiles: [],
});

type Args = Required<Parameters<typeof savePageToLibrary>>;

function savingInto(found: ReturnType<typeof folder>) {
  const host = {
    inspect: vi.fn(async () => found),
    initialize: vi.fn(async () => ({ ...folder("initialized"), created: [], preserved: [] })),
    save: vi.fn<NonNullable<Args[2]>["save"]>(async () => ({
      outcome: "added",
      sourceId: "src",
      revision: 1,
      passageSaved: false,
    })),
  };
  const save = (project: Args[0]["project"]) =>
    savePageToLibrary(
      {
        environmentId: EnvironmentId.make("local"),
        root: "/work",
        project,
        page: { url: "https://doi.org/10.1/x", title: "A paper", selection: null, meta: [] },
        m: ((message: string) => message) as Args[0]["m"],
      },
      {} as Args[1],
      host,
    );
  return { host, save };
}

it("sets up a folder that is not a Scient project before saving, and says so", async () => {
  const { host, save } = savingInto(folder("ordinary", true));
  expect(await save({ title: "Tardigrades" })).toMatchObject({ setUp: true });
  expect(host.initialize).toHaveBeenCalledWith(
    expect.objectContaining({ root: "/work", title: "Tardigrades" }),
  );
  expect(host.initialize.mock.invocationCallOrder[0]).toBeLessThan(
    host.save.mock.invocationCallOrder[0]!,
  );
  expect(host.save.mock.calls[0]![1]).not.toHaveProperty("pin");
});

it("saves to the Library alone in a thread without a project", async () => {
  const { host, save } = savingInto(folder("ordinary", true));
  expect(await save({ title: "No project", isScratch: true })).toMatchObject({ setUp: false });
  expect(host.initialize).toHaveBeenCalledOnce();
  expect(host.save.mock.calls[0]![1]).toMatchObject({ pin: false });
});

it("leaves a set-up folder alone", async () => {
  const { host, save } = savingInto(folder("initialized"));
  expect(await save({ title: "Tardigrades" })).toMatchObject({ setUp: false });
  expect(host.initialize).not.toHaveBeenCalled();
});

it("saves nothing and gives the reason when the folder's files conflict", async () => {
  const { host, save } = savingInto(folder("conflicting", false, "PROJECT.md is a folder."));
  await expect(save({ title: "Tardigrades" })).rejects.toThrow("PROJECT.md is a folder.");
  expect(host.initialize).not.toHaveBeenCalled();
  expect(host.save).not.toHaveBeenCalled();
});

it("offers to add a paper to the project only when the project lacks it", () => {
  const project = {};
  expect(paperLibraryAction(null, project)).toBe("save");
  expect(paperLibraryAction({ pinned: false }, project)).toBe("add-to-project");
  expect(paperLibraryAction({ pinned: true }, project)).toBe("open");
  expect(paperLibraryAction({ pinned: false }, { isScratch: true })).toBe("open");
});
