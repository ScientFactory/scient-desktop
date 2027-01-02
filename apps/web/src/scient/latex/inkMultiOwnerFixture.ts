import type { MarkdownPersistenceTransport } from "../markdownEditor/persistence/markdownPersistenceTransport";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  applyDocumentEditBatch,
  documentTracksSourceChanges,
  documentReconcileStrategy,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { MarkdownDraftCheckpoint } from "../markdownEditor/persistence/markdownDraftCheckpoint";
import { assembleLatexProject } from "./latexProjectContext";
import { planVisualProjectEdit, type VisualProjectFile } from "./latexProjectVisual";
import {
  createLatexEditorSourceSnapshot,
  invertLatexSourcePatches,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

const defaultRoot =
  "\\documentclass{article}\r\n\\begin{document}\r\nStart.\r\n\r\n\\input{chapter}\r\n\r\nEnd.\r\n\\end{document}";

export function multiOwnerFixture(
  rootText = defaultRoot,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- literal TeX fixture content
  chapterText = "Body.",
  revisions = { root: "main-0", chapter: "chapter-0" },
  writeBatch?: MarkdownPersistenceTransport["writeBatch"],
) {
  const drafts = new Map<string, MarkdownDraftCheckpoint>();
  const registry = new MarkdownPersistenceRegistry({
    reconcile: documentReconcileStrategy,
    tracksSourceChanges: documentTracksSourceChanges,
    cleanLimit: 0,
    checkpointStore: {
      read: async (key) => drafts.get(key),
      replace: async (key, expected, next) => {
        if (drafts.get(key)?.token !== expected) return false;
        if (next) drafts.set(key, next);
        else drafts.delete(key);
        return true;
      },
    },
    createTransport: ({ relativePath }) => {
      let source = relativePath === "main.tex" ? rootText : chapterText;
      let revision = relativePath === "main.tex" ? revisions.root : revisions.chapter;
      return {
        ...(writeBatch && { writeBatch }),
        read: async () => ({ source, revision }),
        write: async (intent) => {
          if (intent.expectedRevision !== revision) throw new Error("Unexpected revision");
          source = intent.source;
          revision += "+";
          return { revision };
        },
        classifyFailure: () => "terminal",
        subscribe: () => () => {},
        project: () => {},
      };
    },
  });
  const open = (relativePath: string, contents: string, revision: string) =>
    registry.acquire(
      { environmentId: EnvironmentId.make("multi-owner"), cwd: "/fixture", relativePath },
      {
        relativePath,
        contents,
        revision,
        byteLength: new TextEncoder().encode(contents).length,
        truncated: false,
      },
    )!;
  const root = open("main.tex", rootText, revisions.root);
  const chapter = open("chapter.tex", chapterText, revisions.chapter);
  const byPath = new Map([
    ["main.tex", root],
    ["chapter.tex", chapter],
  ]);
  function file(lease: MarkdownPersistenceLease): VisualProjectFile {
    const { draftSource, baselineRevision, editVersion } = lease.getSnapshot();
    return {
      contents: draftSource,
      revision: baselineRevision,
      truncated: false,
      owner: { documentId: lease.documentId, editVersion },
    };
  }
  function assemble() {
    const files = new Map([...byPath].map(([path, lease]) => [path, file(lease)]));
    const { document, context } = assembleLatexProject("main.tex", files, {
      absent: { has: (path) => !files.has(path) },
    });
    return {
      document,
      files,
      editorSnapshot: createLatexEditorSourceSnapshot(
        document.source,
        root.getSnapshot().draftSource,
        context.setupSource,
      ),
    };
  }
  let current = assemble();
  function read() {
    for (const [name, lease] of byPath)
      if (current.files.get(name)!.owner!.editVersion !== lease.getSnapshot().editVersion) {
        current = assemble();
        break;
      }
    return current;
  }
  function write({
    snapshot,
    edit,
    expectedTarget,
  }: LatexVisualEditRequest): LatexVisualEditOutcome {
    const before = read();
    if (snapshot !== before.editorSnapshot) return { accepted: false, reason: "Stale project" };
    const plan = planVisualProjectEdit(
      before.document,
      edit,
      before.files,
      "main.tex",
      expectedTarget,
    );
    if (plan.error) return { accepted: false, reason: plan.error };
    const batch = [...plan.edits].map(([path, edit]) => ({ lease: byPath.get(path)!, edit }));
    const result = applyDocumentEditBatch(batch);
    if (!result.accepted) return result;
    const next = read();
    return {
      accepted: true,
      snapshot: next.editorSnapshot,
      inverseEdit: {
        source: next.document.source,
        patches: [],
        physical: [...plan.edits].map(([path, edit]) => ({
          path,
          documentId: edit.documentId,
          source: next.files.get(path)!.contents,
          patches: invertLatexSourcePatches(before.files.get(path)!.contents, edit.patches),
        })),
      },
    };
  }
  const dispose = () => {
    root.release();
    chapter.release();
  };
  return { root, chapter, registry, read, write, dispose, [Symbol.dispose]: dispose };
}
