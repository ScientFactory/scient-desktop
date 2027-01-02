import type { MarkdownPersistenceTransport } from "../markdownEditor/persistence/markdownPersistenceTransport";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  documentTracksSourceChanges,
  documentReconcileStrategy,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { MarkdownDraftCheckpoint } from "../markdownEditor/persistence/markdownDraftCheckpoint";
import { assembleLatexProject } from "./latexProjectContext";
import { commitProjectEdit, type ProjectSessions } from "./latexProjectTransaction";
import type { VisualProjectFile } from "./latexProjectVisual";
import {
  createLatexEditorSourceSnapshot,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "./latexSourceEditPlan";

import { compileScientex } from "./latexVisualDocument";
import { createInkSession } from "./scientTeX/inkDocument";
import { SourceSessionHistory } from "./sourceSessionHistory";

const defaultRoot =
  "\\documentclass{article}\r\n\\begin{document}\r\nStart.\r\n\r\n\\input{chapter}\r\n\r\nEnd.\r\n\\end{document}";

export function multiOwnerFixture(
  rootText = defaultRoot,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- literal TeX fixture content
  chapterText = "Body.",
  revisions = { root: "main-0", chapter: "chapter-0" },
  writeBatch?: MarkdownPersistenceTransport["writeBatch"],
) {
  const transport: { beforeWrite?: (path: string) => void } = {};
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
          transport.beforeWrite?.(relativePath);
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
  const assembleFiles = (files: ReadonlyMap<string, VisualProjectFile>) =>
    assembleLatexProject("main.tex", files, { absent: { has: (path) => !files.has(path) } });
  function assemble() {
    const files: ReadonlyMap<string, VisualProjectFile> = new Map(
      [...byPath].map(([path, lease]) => [path, file(lease)]),
    );
    const { document, context } = assembleFiles(files);
    return {
      document,
      context,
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
  const assemblies: string[][] = [];
  /** Real sessions for the production writer; `assemblies` lists the readings it makes. */
  const sessions: ProjectSessions = {
    lease: (path) => byPath.get(path),
    assemble: (files) => {
      assemblies.push([...files.values()].map(({ contents }) => contents));
      return assembleFiles(files);
    },
  };
  function write(request: LatexVisualEditRequest): LatexVisualEditOutcome {
    const { document, context, files, editorSnapshot } = read();
    const result = commitProjectEdit(
      { root: "main.tex", project: { document, context }, files, editorSnapshot },
      request,
      sessions,
    );
    if (!result.accepted) return result;
    const { project, ...reading } = result.reading;
    current = { ...project, ...reading };
    return {
      accepted: true,
      snapshot: reading.editorSnapshot,
      inverseEdit: result.inverseEdit,
      ...(result.reusedAssembly ? { reusedAssembly: true } : {}),
    };
  }
  const dispose = () => {
    root.release();
    chapter.release();
  };
  return {
    root,
    chapter,
    registry,
    transport,
    read,
    write,
    sessions,
    assemblies,
    dispose,
    [Symbol.dispose]: dispose,
  };
}

export function historyFixture(...args: Parameters<typeof multiOwnerFixture>) {
  const f = multiOwnerFixture(...args);
  const history = new SourceSessionHistory(f.root);
  function identity() {
    const { document, files } = f.read();
    const members = document.paths.map((path) => {
      const file = files.get(path)!;
      return { path, contents: file.contents, ...file.owner! };
    });
    return { ...members[0]!, files: members };
  }
  const current = f.read().editorSnapshot;
  const session = createInkSession(
    compileScientex(current.source, 0, current.setupSource),
    current,
    {
      write: f.write,
      read: f.read,
      reveal: () => {},
      history,
      identity: identity(),
    },
  );
  history.setHistoryOwner(identity());
  history.registerHistory(session.paper.history);
  return { ...f, history, session, identity };
}
