import * as Schema from "effect/Schema";
import {
  PROJECT_WRITE_FILE_BATCH_MAX_FILES,
  type ProjectWriteFileBatchInput,
} from "@t3tools/contracts/project";
import type { MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import type { MarkdownPersistenceTransport } from "./markdownPersistenceTransport";

type Participant = {
  readonly target: { readonly relativePath: string };
  readonly transport: MarkdownPersistenceTransport;
  readonly coordinator: {
    getSnapshot(): {
      readonly pending: boolean;
      readonly conflict: unknown;
      readonly publicationIntent: MarkdownSaveIntent | null;
      readonly editingBlocked: boolean;
    };
    flushNow(options: { stopOnConflict: boolean }): Promise<boolean>;
  };
};

type Member = {
  readonly first: number;
  readonly latest: number;
  readonly transport: MarkdownPersistenceTransport;
};

type Admission = {
  readonly intent: MarkdownSaveIntent;
  readonly resolve: (receipt: { revision: string }) => void;
  readonly reject: (error: unknown) => void;
};

interface Group {
  readonly members: Map<Participant, Member>;
  readonly ready: Map<Participant, Admission>;
  sending: boolean;
  admissionTimeout?: ReturnType<typeof setTimeout> | undefined;
}

export class PublicationBlocked extends Schema.TaggedError<PublicationBlocked>()(
  "PublicationBlocked",
  {
    reason: Schema.Literals([
      "checkpoint_timeout",
      "companion_conflict",
      "companion_failed",
      "owner_changed",
    ]),
  },
) {}
export class PublicationSuperseded extends Schema.TaggedError<PublicationSuperseded>()(
  "PublicationSuperseded",
  {},
) {}
export const isPublicationBlocked = Schema.is(PublicationBlocked);
export const isPublicationSuperseded = Schema.is(PublicationSuperseded);

// Each coordinator still owns its durable checkpoint, replay ID and recovery.
// Join their admitted writes only for edits that changed multiple physical files.
export class DocumentPublicationGroups {
  private readonly groups = new WeakMap<Participant, Group>();

  canJoin(entries: readonly Participant[]) {
    const peers = new Set(entries);
    for (const entry of entries) {
      const group = this.groups.get(entry);
      if (!group) continue;
      for (const peer of group.members.keys())
        if (peer.coordinator.getSnapshot().pending) peers.add(peer);
    }
    return peers.size <= PROJECT_WRITE_FILE_BATCH_MAX_FILES;
  }

  join(changes: readonly { entry: Participant; version: number }[]) {
    if (changes.length < 2) return;
    const members = new Map<Participant, Member>();
    for (const { entry } of changes) {
      const previous = this.groups.get(entry);
      if (!previous || members.has(entry)) continue;
      if (!previous.sending) this.refuse(previous, new PublicationSuperseded());
      for (const [peer, member] of previous.members) {
        if (this.groups.get(peer) !== previous) continue;
        this.groups.delete(peer);
        if (peer.coordinator.getSnapshot().pending) members.set(peer, member);
      }
    }
    for (const { entry, version } of changes) {
      if (!entry.coordinator.getSnapshot().pending) continue;
      const prior = members.get(entry);
      members.set(entry, {
        first: prior?.first ?? version,
        latest: Math.max(prior?.latest ?? version, version),
        transport: entry.transport,
      });
    }
    if (members.size < 2) return;
    const group: Group = { members, ready: new Map(), sending: false };
    for (const entry of members.keys()) this.groups.set(entry, group);
  }

  failed(entry: Participant, intent: MarkdownSaveIntent, error: unknown) {
    const group = this.groups.get(entry);
    if (group && !group.sending && intent.editVersion >= group.members.get(entry)!.first)
      this.refuse(group, error);
  }

  write(entry: Participant, intent: MarkdownSaveIntent): Promise<{ revision: string }> {
    const group = this.groups.get(entry);
    // A save started before this edit must finish on its original lane.
    if (!group || intent.editVersion < group.members.get(entry)!.first)
      return entry.transport.write(intent);
    if (intent.editVersion < group.members.get(entry)!.latest)
      return Promise.reject(new PublicationSuperseded());

    return new Promise((resolve, reject) => {
      const admission = { intent, resolve, reject };
      group.ready.set(entry, admission);
      if (group.ready.size === 1) {
        // A disconnected or paused coordinator may never call write. Only
        // bound the wait for checkpoints, never a request already on the wire.
        group.admissionTimeout = setTimeout(() => {
          this.refuse(group, new PublicationBlocked({ reason: "checkpoint_timeout" }));
        }, 15_000);
        for (const peer of group.members.keys()) {
          if (peer === entry || !peer.coordinator.getSnapshot().pending) continue;
          // Native files use keepBothVersions. Leave conflicts for explicit
          // review, but allow the next save to resume a failed companion.
          if (peer.coordinator.getSnapshot().conflict !== null) {
            this.refuse(group, new PublicationBlocked({ reason: "companion_conflict" }));
            return;
          }
          void peer.coordinator.flushNow({ stopOnConflict: false }).then((saved) => {
            if (group.sending || group.ready.get(entry) !== admission) return;
            if (saved) this.dispatch(group);
            else this.refuse(group, new PublicationBlocked({ reason: "companion_failed" }));
          });
        }
      }
      this.dispatch(group);
    });
  }

  private refuse(group: Group, error: unknown) {
    clearTimeout(group.admissionTimeout);
    for (const admission of group.ready.values()) admission.reject(error);
    group.ready.clear();
  }

  private dispatch(group: Group) {
    if (group.sending || !group.ready.size) return;
    const admitted: Admission[] = [];
    const files: ProjectWriteFileBatchInput["files"][number][] = [];
    let writer: MarkdownPersistenceTransport["writeBatch"];
    for (const [entry, member] of group.members) {
      const snapshot = entry.coordinator.getSnapshot();
      if (!snapshot.pending) continue;
      const admission = group.ready.get(entry);
      if (!admission) return;
      const { intent } = admission;
      if (
        snapshot.publicationIntent !== intent ||
        snapshot.editingBlocked ||
        entry.transport !== member.transport ||
        !entry.transport.writeBatch ||
        intent.createOnly
      ) {
        this.refuse(group, new PublicationBlocked({ reason: "owner_changed" }));
        return;
      }
      writer ??= entry.transport.writeBatch;
      admitted.push(admission);
      files.push({
        relativePath: entry.target.relativePath,
        contents: intent.source,
        expectedRevision: intent.expectedRevision,
        mutationId: intent.mutationId,
      });
    }
    if (!writer) return;
    clearTimeout(group.admissionTimeout);
    group.sending = true;
    void writer(files)
      .then((result) => {
        if (
          result.files.length !== files.length ||
          files.some((file, index) => {
            const receipt = result.files[index];
            return (
              !receipt ||
              receipt.relativePath !== file.relativePath ||
              receipt.mutationId !== file.mutationId ||
              !receipt.revision
            );
          })
        )
          throw new Error("Incomplete or mismatched file save receipts.");
        for (const peer of group.members.keys())
          if (this.groups.get(peer) === group) this.groups.delete(peer);
        for (const [index, admission] of admitted.entries())
          admission.resolve({ revision: result.files[index]!.revision });
      })
      .catch((error: unknown) => {
        group.sending = false;
        this.refuse(group, error);
      });
  }
}
