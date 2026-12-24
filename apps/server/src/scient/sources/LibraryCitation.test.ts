// oxlint-disable effecttsgo/node-builtin-import -- Citation tests exercise real project files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { initializeScientProject } from "@scientfactory/project-init";
import {
  editableMetadataFromRecord,
  type ScientSourceCandidate,
  type ScientSourceRecord,
} from "@scientfactory/scient-sources";
import { importScientSource, readScientSourceRecord } from "@scientfactory/scient-sources/store";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { citeLibrarySources, renameCitationKeyInProject } from "./LibraryCitation.ts";
import { updateScientSource } from "./ScientSourcesCoordinator.ts";

const fixtures: string[] = [];

afterEach(async () => {
  await Promise.all(
    fixtures.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

async function project(): Promise<string> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-cite-"));
  fixtures.push(root);
  await initializeScientProject({ root });
  return root;
}

function candidate(
  sourceKey: string,
  title: string,
  identifiers: ScientSourceCandidate["identifiers"],
): ScientSourceCandidate {
  return {
    sourceKey,
    type: "article",
    customType: null,
    title,
    creators: [
      { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null },
    ],
    issuedRaw: "1843",
    issuedYear: 1843,
    identifiers,
    abstract: null,
    containerTitle: null,
    publisher: null,
    volume: null,
    issue: null,
    pages: null,
    language: null,
    url: null,
    tags: [],
    externalReferences: [],
    fieldProvenance: [],
    pdfAvailable: false,
    pdfFileName: null,
    pdfAttachmentCount: 0,
  };
}

async function add(root: string, value: ScientSourceCandidate): Promise<ScientSourceRecord> {
  const imported = await importScientSource({
    root,
    operationId: NodeCrypto.randomUUID(),
    candidate: value,
  });
  if (!imported.record) throw new Error("Expected an imported record.");
  return imported.record;
}

describe("citing Library sources", () => {
  it("returns the citation and reports problems without withholding it", async () => {
    const root = await project();
    const missing = await add(
      root,
      candidate("A", "Notes on the engine", [{ scheme: "doi", value: "10.1000/missing" }]),
    );
    await add(root, candidate("B", "Sketch of the engine", []));

    const result = await citeLibrarySources(
      { root, sources: [missing.sourceId, "LOVELACE1843SKETCH", "nobody2000"], format: "markdown" },
      {
        resolveIdentifiers: async (identifiers) =>
          identifiers.map((identifier) => ({ status: "not-found", identifier })),
      },
    );

    expect(result.citation).toBe("[@lovelace1843notes; @lovelace1843sketch]");
    expect(result.notFound).toEqual(["nobody2000"]);
    expect(result.bibliography).toBe("current");
    expect(result.sources[0]).toMatchObject({
      citationKey: "lovelace1843notes",
      status: "problem",
    });
    expect(result.sources[0]?.problems.map((problem) => problem.kind)).toContain(
      "identifier-not-found",
    );
    expect(result.sources[1]?.problems.map((problem) => problem.kind)).toEqual(["no-identifier"]);

    const latex = await citeLibrarySources(
      { root, sources: [missing.sourceId], format: "latex" },
      {
        resolveIdentifiers: async (identifiers) =>
          identifiers.map((identifier) => ({ status: "unavailable", identifier })),
      },
    );
    expect(latex.citation).toBe("\\cite{lovelace1843notes}");
    expect(latex.sources[0]?.problems.map((problem) => problem.kind)).toEqual(["not-checked"]);
  });

  it("carries a deliberate key rename into the project's documents", async () => {
    const root = await project();
    const record = await add(root, candidate("A", "Notes on the engine", []));
    await NodeFSP.mkdir(NodePath.join(root, "chapters"));
    await NodeFSP.writeFile(
      NodePath.join(root, "paper.md"),
      "\uFEFFÉmilie 𝛼 lovelace1843notes: [@lovelace1843notes].\r\n",
    );
    await NodeFSP.writeFile(
      NodePath.join(root, "chapters", "one.tex"),
      "日本語 lovelace1843notes: \\cite{lovelace1843notes,other}.\n",
    );
    await NodeFSP.writeFile(NodePath.join(root, "untouched.md"), "No citations here.\n");

    const result = await updateScientSource({
      root,
      sourceId: record.sourceId,
      expectedRevision: record.revision,
      metadata: { ...editableMetadataFromRecord(record), citationKey: "ada-notes" },
    });

    expect(result.outcome).toBe("updated");
    expect(result.citationKeyRenamedIn).toEqual(["paper.md", "chapters/one.tex"]);
    expect(await NodeFSP.readFile(NodePath.join(root, "paper.md"), "utf8")).toBe(
      "\uFEFFÉmilie 𝛼 lovelace1843notes: [@ada-notes].\r\n",
    );
    expect(await NodeFSP.readFile(NodePath.join(root, "chapters", "one.tex"), "utf8")).toBe(
      "日本語 lovelace1843notes: \\cite{ada-notes,other}.\n",
    );
    expect((await readScientSourceRecord(root, record.sourceId))?.citationKey).toBe("ada-notes");
  });

  // regression: a rename rewrote a key inside a body definition Visual keeps locked.
  it("reports a LaTeX file whose key is cited inside a definition and leaves it as written", async () => {
    const root = await project();
    const defined = "\\newcommand{\\zz}{\\cite{old-key}}\n\nA \\zz.\n";
    await NodeFSP.writeFile(NodePath.join(root, "defined.tex"), defined);
    await NodeFSP.writeFile(NodePath.join(root, "plain.tex"), "A \\mbox{\\cite{old-key}}.\n");

    const result = await renameCitationKeyInProject(root, "old-key", "new-key");

    expect(result.renamedIn).toEqual(["plain.tex"]);
    expect(result.skipped).toEqual([
      { path: "defined.tex", reason: "Used inside a LaTeX definition. Rename it in Source." },
    ]);
    expect(await NodeFSP.readFile(NodePath.join(root, "defined.tex"), "utf8")).toBe(defined);
    expect(await NodeFSP.readFile(NodePath.join(root, "plain.tex"), "utf8")).toBe(
      "A \\mbox{\\cite{new-key}}.\n",
    );
  });

  it("preserves non-UTF-8 citation documents byte-for-byte and reports them", async () => {
    const root = await project();
    const documents = [
      { path: "legacy.md", text: "Café [@old-key].\r\n" },
      { path: "legacy.tex", text: "Café \\cite{old-key}.\r\n" },
    ].map(({ path, text }) => ({ path, bytes: Buffer.from(text, "latin1") }));
    for (const { path, bytes } of documents) {
      await NodeFSP.writeFile(NodePath.join(root, path), bytes);
    }

    const result = await renameCitationKeyInProject(root, "old-key", "new-key");

    expect(result.renamedIn).toEqual([]);
    expect(result.skipped).toEqual(
      documents.map(({ path }) => ({
        path,
        reason: "Not valid UTF-8; left unchanged to preserve the file's encoding.",
      })),
    );
    for (const { path, bytes } of documents) {
      expect(await NodeFSP.readFile(NodePath.join(root, path))).toEqual(bytes);
    }
  });

  // regression: a rename stopped after 300 documents and six folder levels, without a word.
  it("reaches every document at any depth and reports what it could not rename", async () => {
    const root = await project();
    const record = await add(root, candidate("A", "Notes on the engine", []));
    const deep = NodePath.join(root, "a", "b", "c", "d", "e", "f", "g");
    await NodeFSP.mkdir(deep, { recursive: true });
    await NodeFSP.mkdir(NodePath.join(root, "docs"));
    const cited = "[@lovelace1843notes]\r\n";
    for (let index = 0; index <= 300; index++) {
      await NodeFSP.writeFile(
        NodePath.join(root, "docs", `${String(index).padStart(3, "0")}.md`),
        cited,
      );
    }
    await NodeFSP.writeFile(NodePath.join(deep, "deep.md"), cited);
    const outside = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-outside-"));
    fixtures.push(outside);
    await NodeFSP.writeFile(NodePath.join(outside, "linked.md"), cited);
    await NodeFSP.symlink(NodePath.join(outside, "linked.md"), NodePath.join(root, "linked.md"));
    await NodeFSP.symlink(outside, NodePath.join(root, "linked-folder"), "dir");
    await NodeFSP.symlink(NodePath.join(outside, "linked.md"), NodePath.join(root, ".linked.md"));
    await NodeFSP.writeFile(NodePath.join(root, ".draft.md"), cited);
    for (const folder of [".notes", ".git", ".scient"]) {
      await NodeFSP.mkdir(NodePath.join(root, folder), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(root, folder, "hidden.md"), cited);
    }

    const result = await updateScientSource({
      root,
      sourceId: record.sourceId,
      expectedRevision: record.revision,
      metadata: { ...editableMetadataFromRecord(record), citationKey: "ada-notes" },
    });

    expect(result.citationKeyRenamedIn).toHaveLength(303);
    expect(await NodeFSP.readFile(NodePath.join(root, ".draft.md"), "utf8")).toBe(
      "[@ada-notes]\r\n",
    );
    expect(await NodeFSP.readFile(NodePath.join(root, "docs", "300.md"), "utf8")).toBe(
      "[@ada-notes]\r\n",
    );
    expect(await NodeFSP.readFile(NodePath.join(deep, "deep.md"), "utf8")).toBe("[@ada-notes]\r\n");
    expect(result.citationKeyRenameSkipped).toHaveLength(3);
    expect(result.citationKeyRenameSkipped).toEqual(
      expect.arrayContaining([
        { path: ".notes", reason: "Not searched: a hidden folder." },
        {
          path: ".linked.md",
          reason: "A link or special file; Scient does not follow it.",
        },
        {
          path: "linked.md",
          reason: "A link or special file; Scient does not follow it.",
        },
      ]),
    );
    for (const folder of [".notes", ".git", ".scient"]) {
      expect(await NodeFSP.readFile(NodePath.join(root, folder, "hidden.md"), "utf8")).toBe(cited);
    }
    expect(await NodeFSP.readFile(NodePath.join(outside, "linked.md"), "utf8")).toBe(cited);
  });
});
