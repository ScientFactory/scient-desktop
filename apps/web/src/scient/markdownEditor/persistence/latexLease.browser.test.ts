import { randomUUID } from "~/lib/utils";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { indexedDbMarkdownDrafts } from "./markdownDraftCheckpoint";
import {
  MarkdownPersistenceRegistry,
  documentKeepsCheckpoint,
} from "./markdownPersistenceRegistry";
import type { MarkdownPersistenceTransport } from "./markdownPersistenceTransport";

it.each([512 * 1024, 1258291, 2 * 1024 * 1024])(
  "saves and reopens %i bytes through a journaled manuscript lease",
  async (size) => {
    const target = {
      environmentId: EnvironmentId.make("test"),
      cwd: "/disposable/" + randomUUID(),
      relativePath: "paper.latex",
    };
    let disk = { source: "a".repeat(size), revision: "r1" };
    const io: MarkdownPersistenceTransport = {
      read: async () => ({ ...disk }),
      write: async (intent) => {
        if (intent.expectedRevision !== disk.revision) throw Error("stale");
        disk = { source: intent.source, revision: "r2" };
        return { revision: disk.revision };
      },
      project: vi.fn(),
      subscribe: () => () => {},
      classifyFailure: () => "terminal",
    };
    const open = () =>
      new MarkdownPersistenceRegistry({
        createTransport: () => io,
        checkpointStore: indexedDbMarkdownDrafts,
        keepsCheckpoint: documentKeepsCheckpoint,
        cleanTtlMs: 0,
      }).open(target);
    const lease = await open();
    const next = "\u03c0" + disk.source.slice(2);
    try {
      expect(lease.change(next, 0)).toBe(true);
      expect(await lease.flushNow()).toBe(true);
      expect(disk.source === next).toBe(true);
    } finally {
      lease.release();
    }
    const reopened = await open();
    try {
      expect(reopened.getSnapshot().draftSource === next).toBe(true);
      expect(reopened.getSnapshot().pending).toBe(false);
    } finally {
      reopened.release();
    }
  },
);

it.each([
  ["paper.tex", "refs.bib"],
  ["refs.bib", "paper.ltx"],
] as const)(
  "commits both IndexedDB receipts for a large rename from %s to %s",
  async (from, to) => {
    const target = {
      environmentId: EnvironmentId.make("test"),
      cwd: "/disposable/" + randomUUID(),
      relativePath: from,
    };
    const source = "a".repeat(512 * 1024);
    const io: MarkdownPersistenceTransport = {
      read: async () => ({ source, revision: "r1" }),
      write: vi.fn(),
      project: vi.fn(),
      subscribe: () => () => {},
      classifyFailure: () => "terminal",
    };
    const registry = new MarkdownPersistenceRegistry({
      createTransport: () => io,
      checkpointStore: indexedDbMarkdownDrafts,
      keepsCheckpoint: documentKeepsCheckpoint,
    });
    const lease = await registry.open(target, {});
    try {
      const move = lease.beginMove({ ...target, relativePath: to })!;
      try {
        expect(await move.preflight()).toBe("empty");
        const intent = await move.admitRename();
        expect(
          await move.acknowledgeRename({
            destinationRelativePath: to,
            revision: intent.expectedRevision,
          }),
        ).toBe(true);
        expect(await move.commit()).toBe(true);
      } finally {
        move.finish();
      }
      expect(lease.target.relativePath).toBe(to);
      expect(lease.getSnapshot().draftSource === source).toBe(true);
    } finally {
      lease.release();
    }
  },
);
