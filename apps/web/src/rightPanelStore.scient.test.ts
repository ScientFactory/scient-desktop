import {
  ArtifactAuthority,
  ArtifactId,
  ArtifactRevisionId,
  BindingGeneration,
  LogicalDocumentKey,
  PdfSourceDescriptor,
} from "@scientfactory/document-artifacts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { assert, beforeEach, describe, expect, it } from "vite-plus/test";

import type { PreviewStaticImageSurfaceDescriptor } from "./previewStaticImageSurface";
import { useClosedViewStore } from "./closedViewStore";
import {
  migratePersistedRightPanelState,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import {
  scientComputeSurface,
  scientGeneratedPdfSurface,
  scientNewTabSurface,
  scientSourcesSurface,
} from "./scient/rightPanel/surfaces";
import type { ComputeContextId } from "./scient/compute/computeContextStore";
import { withoutTransientFileRequests } from "./scient/rightPanel/scientRightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

const generatedPdf = (revision: number) => {
  const source = PdfSourceDescriptor.make({
    _tag: "generated-pdf",
    authority: ArtifactAuthority.make("env-1"),
    logicalDocumentKey: LogicalDocumentKey.make("browser-export:fixture"),
    title: "Fixture export",
    fileName: "Fixture export.pdf",
    capabilities: { canSaveCopy: true, canRevealSource: false },
    artifactId: ArtifactId.make("artifact-1"),
    revisionId: ArtifactRevisionId.make(`revision-${revision}`),
    bindingGeneration: BindingGeneration.make(revision),
    bindingStatus: "current",
    staleReason: null,
    pageCount: revision,
  });
  if (source._tag !== "generated-pdf") throw new Error("expected generated PDF fixture");
  return source;
};

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

const staticImage = (runId: string): PreviewStaticImageSurfaceDescriptor => ({
  surfaceId: "project-a:script.m:figure-001",
  label: "Figure 1",
  fileName: "figure-001.png",
  mediaType: "image/png",
  sourcePath: "script.m",
  resource: {
    _tag: "analysis-artifact",
    projectId: "project-a",
    runId,
    artifactId: "figure-001",
    representationId: "static-png",
  } as PreviewStaticImageSurfaceDescriptor["resource"],
});

describe("Scient right panel surfaces", () => {
  it("keeps the active PDF when New tab opens Files and previews another PDF", () => {
    const store = useRightPanelStore.getState();
    const launcher = scientNewTabSurface("next");
    store.openFile(refA, "A.pdf", undefined, "preview");
    store.openScient(refA, launcher);
    store.open(refA, "files");
    store.closeSurface(refA, launcher.id);
    store.openFile(refA, "B.pdf", undefined, "preview");

    const panel = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel().activeSurfaceId).toBe("file:B.pdf");
    expect(panel().surfaces.map((surface) => surface.id)).toEqual(["file:A.pdf", "file:B.pdf"]);

    // Opening New tab from elsewhere must leave the background preview reusable.
    store.openScient(refA, scientSourcesSurface());
    store.openScient(refA, launcher);
    store.openFile(refA, "C.pdf", undefined, "preview");
    expect(
      panel()
        .surfaces.filter((surface) => surface.kind === "file")
        .map((file) => file.id),
    ).toEqual(["file:A.pdf", "file:C.pdf"]);
  });

  // A malformed persisted entry is dropped instead of crashing the panel store's migration.
  it("preserves a closed inline panel while discarding transient popover visibility", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {},
        threadPanelVisibilityByThreadKey: {
          closed: { inlineOpen: false, popoverOpen: true },
          open: { inlineOpen: true, popoverOpen: true },
          malformed: null,
        },
      }),
    ).toEqual({
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {
        closed: { inlineOpen: false, popoverOpen: false },
      },
    });
  });
  it("preserves both parallel v16 surface families when migrating to the combined schema", () => {
    const compute = scientComputeSurface({
      cwd: "/project",
      contextId: "owner-1" as ComputeContextId,
    });
    const device = {
      id: "device:host:phone",
      kind: "device",
      target: { hostId: "host", deviceId: "phone", name: "Phone", platform: "ios" },
    } as const;
    const state = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: compute.id,
          surfaces: [compute, device],
        },
      },
    });
    expect(state.byThreadKey["env-1:thread-A"]?.surfaces).toEqual([compute, device]);
    expect(state.byThreadKey["env-1:thread-A"]?.activeSurfaceId).toBe(compute.id);
  });

  it("migrates an active revision-keyed PDF tab to stable artifact identity", () => {
    const source = generatedPdf(1);
    const legacyId = "scient:generated-pdf:env-1:artifact-1:revision-1";

    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: legacyId,
            surfaces: [{ id: legacyId, kind: "scient", module: "generated-pdf", source }],
          },
        },
      }),
    ).toEqual({
      threadPanelVisibilityByThreadKey: {},
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "scient:generated-pdf:env-1:artifact-1",
          surfaces: [scientGeneratedPdfSurface(source)],
        },
      },
    });
  });

  it("moves a renamed file's tab in place, keeping its state only when asked", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "notes/other.md");
    store.openFile(refA, "notes/a.md", 12);
    const original = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((surface) => surface.id === "file:notes/a.md");
    assert(original?.kind === "file");
    store.renameFileSurface(refA, "notes/a.md", "notes/b.md", { keepState: true });
    let state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "file:notes/other.md",
      "file:notes/b.md",
    ]);
    expect(state.activeSurfaceId).toBe("file:notes/b.md");
    expect(state.surfaces[1]).toMatchObject({
      relativePath: "notes/b.md",
      revealLine: 12,
      revealRequestId: original.revealRequestId,
    });
    store.renameFileSurface(refA, "notes/b.md", "notes/c.md");
    state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces[1]).toMatchObject({
      id: "file:notes/c.md",
      revealLine: null,
      revealRequestId: 0,
    });
  });

  it("upgrades saved file surfaces with neutral reveal state", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:src/index.ts",
            surfaces: [
              {
                id: "file:src/index.ts",
                kind: "file",
                relativePath: "src/index.ts",
                htmlPresentationRequest: { id: 8, mode: "source" },
                latexPresentationRequest: { id: 9, mode: "split" },
              },
            ],
          },
        },
      }),
    ).toEqual({
      threadPanelVisibilityByThreadKey: {},
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:src/index.ts",
          surfaces: [
            {
              id: "file:src/index.ts",
              kind: "file",
              relativePath: "src/index.ts",
              revealLine: null,
              revealRequestId: 0,
            },
          ],
        },
      },
    });
  });

  it("drops legacy source-PDF surfaces without a source identity during migration", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "scient:sources",
            surfaces: [
              { id: "scient:sources", kind: "scient", module: "sources" },
              {
                id: "scient:source-pdf:legacy-id",
                kind: "scient",
                module: "source-pdf",
                attachmentId: "pdf 1",
                fileName: "Paper.pdf",
              },
              { id: "scient:unknown", kind: "scient", module: "unknown" },
            ],
          },
        },
      }),
    ).toEqual({
      threadPanelVisibilityByThreadKey: {},
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "scient:sources",
          surfaces: [{ id: "scient:sources", kind: "scient", module: "sources" }],
        },
      },
    });
  });

  it("keeps valid direct-image surfaces and drops malformed ones during migration", () => {
    const artifact = staticImage("run-1");
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "scient:artifact:legacy",
            surfaces: [
              {
                id: "scient:artifact:legacy",
                kind: "scient",
                module: "artifact",
                artifact,
              },
              {
                id: "scient:artifact:broken",
                kind: "scient",
                module: "artifact",
                artifact: { ...artifact, resource: { _tag: "not-an-asset" } },
              },
            ],
          },
        },
      }),
    ).toEqual({
      threadPanelVisibilityByThreadKey: {},
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: `scient:artifact:${artifact.surfaceId}`,
          surfaces: [
            {
              id: `scient:artifact:${artifact.surfaceId}`,
              kind: "scient",
              module: "artifact",
              artifact,
            },
          ],
        },
      },
    });
  });

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  it.each([
    {
      choice: "sources",
      choose: () => useRightPanelStore.getState().openScient(refA, scientSourcesSurface()),
    },
    {
      choice: "artifact",
      choose: () => useRightPanelStore.getState().openScientArtifact(refA, staticImage("manual")),
    },
  ])("keeps a later Scient $choice choice when automatic requests arrive", ({ choose }) => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    choose();
    const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
      isOpen: chosen.isOpen,
      activeSurfaceId: chosen.activeSurfaceId,
      surfaces: chosen.surfaces,
    });
  });

  it("retains an explicitly selected LaTeX root with the navigated source", () => {
    useRightPanelStore
      .getState()
      .openFile(refA, "chapters/results.tex", 18, { latexRootRelativePath: "paper/main.tex" });

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([
      {
        id: "file:chapters/results.tex",
        kind: "file",
        relativePath: "chapters/results.tex",
        revealLine: 18,
        revealRequestId: expect.any(Number),
        latexRootRelativePath: "paper/main.tex",
      },
    ]);
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:chapters/results.tex",
            surfaces: [
              {
                id: "file:chapters/results.tex",
                kind: "file",
                relativePath: "chapters/results.tex",
                revealLine: 18,
                revealRequestId: 1,
                latexRootRelativePath: "paper/main.tex",
              },
            ],
          },
        },
      }).byThreadKey["env-1:thread-A"]?.surfaces,
    ).toMatchObject([{ latexRootRelativePath: "paper/main.tex" }]);
  });

  it("does not replay compiled-source line coordinates after restoring a file tab", () => {
    useRightPanelStore.getState().openFile(refA, "chapters/results.tex", 18, {
      latexRootRelativePath: "paper/main.tex",
      latexSourceRevision: `sha256:${"a".repeat(64)}`,
    });
    const current = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const serialized = {
      byThreadKey: {
        "env-1:thread-A": {
          ...current,
          surfaces: current.surfaces.map(withoutTransientFileRequests),
        },
      },
    };
    const restored = migratePersistedRightPanelState(serialized).byThreadKey["env-1:thread-A"];
    expect(restored?.surfaces[0]).toMatchObject({
      kind: "file",
      relativePath: "chapters/results.tex",
      revealLine: null,
    });
    expect(restored?.surfaces[0]).not.toHaveProperty("latexSourceReveal");
  });

  it("drops invalid persisted LaTeX roots during migration", () => {
    for (const invalidRoot of [
      "../outside.tex",
      "C:/outside.tex",
      "C:relative.tex",
      String.raw`\\server\share\root.tex`,
    ]) {
      const migrated = migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:chapter.tex",
            surfaces: [
              {
                id: "file:chapter.tex",
                kind: "file",
                relativePath: "chapter.tex",
                revealLine: null,
                revealRequestId: 1,
                latexRootRelativePath: invalidRoot,
              },
            ],
          },
        },
      });

      expect(migrated.byThreadKey["env-1:thread-A"]?.surfaces[0]).not.toHaveProperty(
        "latexRootRelativePath",
      );
    }
  });

  it("carries and consumes a one-shot LaTeX Split presentation request", () => {
    useRightPanelStore.getState().openFile(refA, "sections/results.tex", undefined, {
      latexPreviewMode: "split",
      latexRootRelativePath: "main.tex",
    });

    const [first] = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces;
    assert(first?.kind === "file");
    const id = first.revealRequestId;
    expect(id).toBeGreaterThan(0);
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:sections/results.tex",
      surfaces: [
        {
          id: "file:sections/results.tex",
          kind: "file",
          relativePath: "sections/results.tex",
          revealLine: null,
          revealRequestId: id,
          latexPresentationRequest: { id, mode: "split" },
          latexRootRelativePath: "main.tex",
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "sections/results.tex", undefined, {
      latexPreviewMode: "split",
      latexRootRelativePath: "main.tex",
    });

    useRightPanelStore.getState().consumeLatexPresentationRequest(refA, "sections/results.tex", id);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:sections/results.tex",
      surfaces: [
        {
          id: "file:sections/results.tex",
          kind: "file",
          relativePath: "sections/results.tex",
          revealLine: null,
          revealRequestId: id + 1,
          latexPresentationRequest: { id: id + 1, mode: "split" },
          latexRootRelativePath: "main.tex",
        },
      ],
    });

    useRightPanelStore
      .getState()
      .consumeLatexPresentationRequest(refA, "sections/results.tex", id + 1);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:sections/results.tex",
      surfaces: [
        {
          id: "file:sections/results.tex",
          kind: "file",
          relativePath: "sections/results.tex",
          revealLine: null,
          revealRequestId: id + 1,
          latexRootRelativePath: "main.tex",
        },
      ],
    });
  });

  it("keeps file surfaces when an environment workspace is available", () => {
    useRightPanelStore.getState().openFile(refA, "paper.pdf");
    const [file] = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces;
    assert(file?.kind === "file");
    useRightPanelStore.getState().open(refA, "subagents");

    useRightPanelStore.getState().reconcileFileSurfaces(refA, true);

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "subagents",
      surfaces: [
        {
          id: "file:paper.pdf",
          kind: "file",
          relativePath: "paper.pdf",
          revealLine: null,
          revealRequestId: file.revealRequestId,
        },
        { id: "subagents", kind: "subagents" },
      ],
    });
  });

  it("updates an open generated PDF revision without stealing focus", () => {
    useRightPanelStore.getState().openScient(refA, scientGeneratedPdfSurface(generatedPdf(1)));
    useRightPanelStore.getState().openBrowser(refA, "tab-a");

    useRightPanelStore
      .getState()
      .updateScientGeneratedPdf(refA, scientGeneratedPdfSurface(generatedPdf(2)));

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.activeSurfaceId).toBe("browser:tab-a");
    expect(state.surfaces.filter((surface) => surface.kind === "scient")).toEqual([
      scientGeneratedPdfSurface(generatedPdf(2)),
    ]);
  });

  it("restores one sanitized thread state without changing another thread", () => {
    useRightPanelStore.getState().openFile(refA, "origin.ts");
    useRightPanelStore.getState().openFile(refB, "untouched.ts");

    const untouched = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refB,
    ).surfaces;
    expect(untouched).toHaveLength(1);
    useRightPanelStore.getState().restoreThreadState(refA, {
      isOpen: true,
      activeSurfaceId: "files",
      surfaces: [{ id: "files", kind: "files" }],
    });

    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "files",
      surfaces: [{ id: "files", kind: "files" }],
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual(untouched);
  });

  it.each(["creation-first", "snapshot-first"])(
    "replaces a dragged browser placeholder in the same slot with %s delivery",
    (delivery) => {
      const store = useRightPanelStore.getState();
      store.openTerminal(refA, "term-1");
      store.openFile(refA, "README.md");
      store.open(refA, "diff");
      store.openBrowser(refA, null);
      const revision = store.getUserActionRevision(refA);
      store.moveSurface(refA, "browser:new", 1);
      expect(store.getUserActionRevision(refA)).toBe(revision);
      if (delivery === "snapshot-first") {
        store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);
        expect(store.getUserActionRevision(refA)).toBe(revision);
        expect(
          selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)
            .activeSurfaceId,
        ).toBe("browser:tab-a");
      }

      store.openBrowser(refA, "tab-a");
      store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);

      const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(state.surfaces.map((surface) => surface.id)).toEqual([
        "terminal:term-1",
        "browser:tab-a",
        "file:README.md",
        "diff",
        "browser:tab-b",
      ]);
      expect(state.activeSurfaceId).toBe("browser:tab-a");
      expect(store.getUserActionRevision(refA)).toBe(revision + 1);
    },
  );
});

describe("a sign-in started from a panel tab", () => {
  const signInFromLibrary = () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "notes/reading.md");
    store.openScient(refA, scientSourcesSurface());
    const startedFrom = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).activeSurfaceId!;
    // The server lists the tab before the press's answer opens it.
    store.reconcileBrowserSurfaces(refA, ["sign-in"]);
    store.openBrowser(refA, "sign-in", startedFrom);
    return startedFrom;
  };
  const active = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).activeSurfaceId;

  it("returns to the Library when the server closes the sign-in tab", () => {
    const startedFrom = signInFromLibrary();
    expect(startedFrom).toBe("scient:sources");
    expect(active()).toBe("browser:sign-in");
    useRightPanelStore.getState().reconcileBrowserSurfaces(refA, []);
    expect(active()).toBe("scient:sources");
  });

  it("returns to the Library when the person closes the sign-in tab", () => {
    signInFromLibrary();
    useRightPanelStore.getState().closeSurface(refA, "browser:sign-in");
    expect(active()).toBe("scient:sources");
  });

  it("returns to the Library at the next tab list when the tab closed before the press's answer", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "notes/reading.md");
    store.openScient(refA, scientSourcesSurface());
    store.reconcileBrowserSurfaces(refA, ["sign-in"]);
    store.reconcileBrowserSurfaces(refA, []);
    // The answer names a tab already closed: the panel shows it until the list says so again.
    store.openBrowser(refA, "sign-in", "scient:sources");
    expect(active()).toBe("browser:sign-in");
    store.reconcileBrowserSurfaces(refA, []);
    expect(active()).toBe("scient:sources");
  });

  it("keeps the tab the person moved to, and falls back when the Library is gone", () => {
    signInFromLibrary();
    const store = useRightPanelStore.getState();
    store.openFile(refA, "notes/reading.md");
    store.reconcileBrowserSurfaces(refA, []);
    expect(active()).toBe("file:notes/reading.md");

    signInFromLibrary();
    store.closeSurface(refA, "scient:sources");
    store.reconcileBrowserSurfaces(refA, []);
    expect(active()).not.toBe("scient:sources");
  });
});
