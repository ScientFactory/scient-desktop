// oxlint-disable effecttsgo/node-builtin-import -- Exercise the production ledger against a disposable project.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import type { RecordingSessionPart } from "@t3tools/contracts/recordingSession";
import { makeRecordingSessions, recordingContentHash } from "./RecordingSessions.ts";

it("combines recordings atomically and keeps the cited transcript through reorder, split and Trash", async () => {
  const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-sessions-"));
  try {
    const project = await NodeFSP.realpath(temporary);
    const root = NodePath.join(project, "Transcripts");
    await NodeFSP.mkdir(root);
    const sources = ["Monday.webm", "Tuesday.webm"].map((name) => NodePath.join(project, name));
    const ids = sources.map(() => NodeCrypto.randomUUID());
    const revision = "2026-11-27-Lesson-abcdef01";
    const transcript = NodePath.join(root, "fixture.json");
    const noteDirectories = sources.map((_, index) => `2026-11-27-Lesson-abcdef0${index + 2}`);
    const writeNote = async (relativeDirectory: string, text: string) => {
      const directory = NodePath.join(project, relativeDirectory);
      const name = `notes-${NodeCrypto.randomUUID()}`;
      await NodeFSP.mkdir(directory, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(directory, `${name}.json`),
        JSON.stringify({ threadId: "notes-thread", recipe: "lesson" }),
      );
      await NodeFSP.writeFile(NodePath.join(directory, `${name}.md`), text);
    };
    const snapshotNotes = async (snapshotPath: string) => {
      const { notes } = JSON.parse(
        await NodeFSP.readFile(NodePath.join(project, snapshotPath), "utf8"),
      ) as { notes: string[] };
      return Promise.all(
        notes.map((file) => NodeFSP.readFile(NodePath.join(project, file), "utf8")),
      );
    };
    const published = (text: string) =>
      JSON.stringify({ segments: [{ id: "a", start: 1, end: 4, text, speaker: "Dana" }] });
    await NodeFSP.writeFile(transcript, published("x = −2"));
    await Promise.all(sources.map((source) => NodeFSP.writeFile(source, "audio")));
    await writeNote(`Transcripts/${noteDirectories[0]}`, "Monday recording notes");
    await writeNote(`Transcripts/${noteDirectories[1]}`, "Tuesday recording notes");
    const context = {
      project,
      root,
      trashFiles: async (parts: readonly RecordingSessionPart[]) =>
        parts.map(({ source, mediaSource }) => mediaSource ?? source),
      recording: async (source: string) => {
        const index = sources.indexOf(source);
        if (index < 0) throw new Error("Unknown recording.");
        return {
          source,
          recordingId: ids[index]!,
          title: NodePath.basename(source),
          created: index,
          duration: 10,
          revision,
          contentHash: await recordingContentHash(source),
        };
      },
      revision: async (source: string) => ({
        transcript,
        recording: noteDirectories[sources.indexOf(source)]!,
      }),
    };
    const execute = makeRecordingSessions();
    const { session: original } = await execute(context, { kind: "ensure", source: sources[0]! });
    const { session: renamed } = await execute(context, {
      kind: "edit",
      id: original!.id,
      version: original!.version,
      title: "The substitution",
    });
    const { snapshot: single } = await execute(context, {
      kind: "snapshot",
      id: renamed!.id,
      version: renamed!.version,
    });
    expect(await snapshotNotes(single!.path)).toEqual(["Monday recording notes"]);
    await writeNote(`Transcripts/sessions/notes-${renamed!.id}`, "Monday session notes");
    const { session: combined } = await execute(context, {
      kind: "combine",
      selection: [{ source: sources[1]! }, { id: renamed!.id, version: renamed!.version }],
    });
    expect(combined?.parts.map(({ source }) => source)).toEqual(sources);
    const { snapshot } = await execute(context, {
      kind: "snapshot",
      id: combined!.id,
      version: combined!.version,
    });
    await writeNote(`Transcripts/sessions/notes-${combined!.id}`, "Combined session notes");
    const { snapshot: withSessionNotes } = await execute(context, {
      kind: "snapshot",
      id: combined!.id,
      version: combined!.version,
    });
    expect(await snapshotNotes(withSessionNotes!.path)).toEqual([
      "Combined session notes",
      "Monday session notes",
      "Monday recording notes",
      "Tuesday recording notes",
    ]);
    const { session: reordered } = await execute(context, {
      kind: "reorder",
      id: combined!.id,
      version: combined!.version,
      partId: combined!.parts[1]!.id,
      direction: "earlier",
    });
    await expect(
      execute(context, { kind: "split", id: combined!.id, version: combined!.version }),
    ).rejects.toThrow("This session changed");
    const { sessions } = await execute(context, {
      kind: "split",
      id: combined!.id,
      version: reordered!.version,
    });
    const singleton = sessions.find(({ id }) => id === original!.id)!;
    expect(singleton).toMatchObject({ title: "The substitution", archived: false });
    expect(sessions.filter(({ archived }) => !archived)).toHaveLength(2);

    await NodeFSP.writeFile(transcript, published("x = 2"));
    const readAfterRestart = makeRecordingSessions();
    const cited = await readAfterRestart(context, {
      kind: "read-snapshot",
      contextRevision: snapshot!.contextRevision,
    });
    expect(cited.snapshot?.parts.map(({ source }) => source)).toEqual(sources);
    expect(
      (
        await readAfterRestart(context, {
          kind: "snapshot-part",
          contextRevision: snapshot!.contextRevision,
          partId: snapshot!.parts[0]!.id,
        })
      ).segments,
    ).toEqual([{ id: "a", start: 1, end: 4, text: "x = −2", speaker: "Dana" }]);

    const { session: trashed } = await execute(context, {
      kind: "trash",
      id: singleton.id,
      version: singleton.version,
    });
    await expect(NodeFSP.access(sources[0]!)).rejects.toMatchObject({ code: "ENOENT" });
    await NodeFSP.writeFile(sources[0]!, "replacement");
    await expect(
      execute(context, { kind: "restore", id: singleton.id, version: trashed!.version }),
    ).rejects.toThrow("already occupies");
    await NodeFSP.unlink(sources[0]!);
    await execute(context, { kind: "restore", id: singleton.id, version: trashed!.version });
    expect(await NodeFSP.readFile(sources[0]!, "utf8")).toBe("audio");
  } finally {
    await NodeFSP.rm(temporary, { recursive: true, force: true });
  }
});

it("names a voice for the whole recording and hands the names to Ask", async () => {
  const temporary = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-sessions-"));
  try {
    const project = await NodeFSP.realpath(temporary);
    const root = NodePath.join(project, "Transcripts");
    await NodeFSP.mkdir(root);
    const source = NodePath.join(project, "Meeting.webm");
    await NodeFSP.writeFile(source, "audio");
    const transcript = NodePath.join(root, "fixture.json");
    await NodeFSP.writeFile(
      transcript,
      JSON.stringify({
        segments: [
          { id: "a", start: 0, end: 2, text: "Hello", speaker: "Speaker 1" },
          { id: "b", start: 2, end: 4, text: "Hi", speaker: "Speaker 2" },
        ],
      }),
    );
    const recordingId = NodeCrypto.randomUUID();
    const context = {
      project,
      root,
      trashFiles: async () => [],
      recording: async () => ({
        source,
        recordingId,
        title: "Meeting",
        created: 0,
        duration: 10,
        revision: "2026-12-18-Meeting-abcdef01",
      }),
      revision: async () => ({ transcript, recording: "2026-12-18-Meeting-abcdef01" }),
    };
    const execute = makeRecordingSessions();
    const { session } = await execute(context, { kind: "ensure", source });
    const { session: named } = await execute(context, {
      kind: "name-speaker",
      id: session!.id,
      version: session!.version,
      recordingId,
      speaker: "Speaker 2",
      name: " Dana ",
    });
    expect(named?.speakers).toEqual([{ recordingId, speaker: "Speaker 2", name: "Dana" }]);
    const { snapshot } = await execute(context, {
      kind: "snapshot",
      id: named!.id,
      version: named!.version,
    });
    const evidence = JSON.parse(
      await NodeFSP.readFile(
        NodePath.join(project, NodePath.dirname(snapshot!.path), `${snapshot!.parts[0]!.id}.json`),
        "utf8",
      ),
    ) as { segments: { speaker: string }[] };
    expect(evidence.segments.map(({ speaker }) => speaker)).toEqual(["Speaker 1", "Dana"]);
    const { session: cleared } = await execute(context, {
      kind: "name-speaker",
      id: named!.id,
      version: named!.version,
      recordingId,
      speaker: "Speaker 2",
      name: "",
    });
    expect(cleared?.speakers).toBeUndefined();
  } finally {
    await NodeFSP.rm(temporary, { recursive: true, force: true });
  }
});
