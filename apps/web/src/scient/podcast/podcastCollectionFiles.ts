import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { part, plural, useGT } from "gt-react";
import { WorkspaceEntryChangeError } from "@t3tools/contracts/scient/workspaceEntryChanges";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { pairPodcastFiles, type PodcastFilePair } from "@t3tools/shared/podcastFiles";
import { refreshProjectFiles } from "~/components/files/projectFilesQueryState";
import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";
import { projectEnvironment } from "~/state/projects";
import { changeEntriesCommand } from "../files/changeEntriesCommand";
import { randomUUID } from "~/lib/utils";
import { beginPodcastFileMove } from "./podcastEpisodeJobs";

export type SavedEpisode = {
  key: string;
  /** The MP3's relative path as on disk, or where it would be for a script without audio. */
  path: string;
  /** The script's relative path as on disk. */
  scriptPath?: string | undefined;
  hasAudio?: false;
  title: string;
  project: EnvironmentProject;
  added: number | null;
};

// Both files carry the same suffix while in podcast Trash. Their original names
// survive app restarts and two episodes with the same name can be recovered separately.
export const trashSuffix = /\.podcast-trash-[0-9a-f-]{36}$/iu;
export const episodeKey = (project: EnvironmentProject, path: string) =>
  JSON.stringify([JSON.stringify([project.environmentId, project.id]), path]);

/** One episode's files in the Podcasts folder, named as on disk (Trash suffix included). */
type PodcastEpisodeFiles = PodcastFilePair & { trash: string };

/** Pairs Podcasts folder file names into episodes; trashed files pair only with their own suffix. */
export function pairEpisodeFiles(names: Iterable<string>): PodcastEpisodeFiles[] {
  const groups = new Map<string, string[]>();
  for (const name of names) {
    const trash = trashSuffix.exec(name)?.[0] ?? "";
    const base = name.slice(0, name.length - trash.length);
    const group = groups.get(trash);
    if (group) group.push(base);
    else groups.set(trash, [base]);
  }
  return [...groups].flatMap(([trash, bases]) =>
    pairPodcastFiles(bases).map((pair) => ({
      ...pair,
      trash,
      ...(pair.audio !== undefined && { audio: pair.audio + trash }),
      ...(pair.script !== undefined && { script: pair.script + trash }),
    })),
  );
}

/** The episode's stem and Trash suffix, read from its MP3 path. */
function episodeName(path: string) {
  const name = path.slice("Podcasts/".length);
  const trash = trashSuffix.exec(name)?.[0] ?? "";
  return { stem: name.slice(0, name.length - trash.length - ".mp3".length), trash };
}

/** Bulk file moves run a few at a time. */
const MOVE_CONCURRENCY = 4;
const isChangeError = Schema.is(WorkspaceEntryChangeError);
type FileAction = { kind: "rename"; name: string } | { kind: "trash" } | { kind: "restore" };
type Move = { from: string; to: string };
type FolderListing = { names: Set<string>; pairs: PodcastEpisodeFiles[] } | { error: unknown };

function usePodcastFileCommands() {
  return {
    change: useAtomCommand(changeEntriesCommand, { reportFailure: false }),
    list: useAtomCommand(projectEnvironment.listDirectory, { reportFailure: false }),
  };
}

async function movePodcastFiles({
  episodes,
  action,
  messages,
  change,
  list,
  onMoved,
  restore,
}: ReturnType<typeof usePodcastFileCommands> & {
  episodes: SavedEpisode[];
  action: FileAction;
  messages: {
    invalidName: string;
    movePending: string;
    incompleteListing: string;
    scriptExists: string;
    audioExists: string;
    filesMissing: string;
    partiallyMoved: string;
    updateFailed: (count: number) => string;
    movedToTrash: (count: number) => string;
    undo: string;
  };
  onMoved: (episode: SavedEpisode, path: string) => void;
  restore: (episodes: SavedEpisode[]) => void;
}) {
  if (
    action.kind === "rename" &&
    (!action.name ||
      /[<>:"/\\|?*]|[. ]$/u.test(action.name) ||
      Array.from(action.name).some((c) => c.charCodeAt(0) < 32) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(action.name))
  ) {
    toastManager.add({ type: "error", title: messages.invalidName });
    return false;
  }
  const affected = new Set<EnvironmentProject>();
  const trashed: SavedEpisode[] = [];
  let failureCount = 0;
  let firstError = "";
  const fail = (episode: SavedEpisode, error: unknown) => {
    failureCount++;
    if (!firstError)
      firstError = episode.title + ": " + (error instanceof Error ? error.message : String(error));
  };
  try {
    // List each folder again before changing files: a script can have been
    // added or removed since this collection was opened.
    const listings = new Map(
      await Promise.all(
        [...new Set(episodes.map((episode) => episode.project))].map(
          async (project): Promise<[EnvironmentProject, FolderListing]> => {
            const listing = await list({
              environmentId: project.environmentId,
              input: {
                cwd: project.workspaceRoot,
                relativeDirectory: "Podcasts",
                view: "ordinary",
              },
            });
            if (listing._tag !== "Success")
              return [project, { error: squashAtomCommandFailure(listing) }];
            if (!listing.value.complete)
              return [project, { error: new Error(messages.incompleteListing) }];
            const names = listing.value.entries
              .filter((entry) => entry.kind === "file")
              .map((entry) => entry.name);
            return [project, { names: new Set(names), pairs: pairEpisodeFiles(names) }];
          },
        ),
      ),
    );
    // Plan in order, reserving each target so two episodes in one batch cannot claim one name.
    const plans: { episode: SavedEpisode; items: Move[]; moved: SavedEpisode }[] = [];
    for (const episode of episodes) {
      const listing = listings.get(episode.project);
      if (!listing) continue;
      if ("error" in listing) {
        fail(episode, listing.error);
        continue;
      }
      const { stem, trash } = episodeName(episode.path);
      const files = listing.pairs.find(
        (pair) =>
          (pair.audio && "Podcasts/" + pair.audio) ===
            (episode.hasAudio === false ? undefined : episode.path) &&
          (pair.script && "Podcasts/" + pair.script) === episode.scriptPath,
      );
      if (!files) {
        fail(episode, new Error(messages.filesMissing));
        continue;
      }
      const suffix = action.kind === "trash" ? ".podcast-trash-" + randomUUID() : "";
      const target = (name: string) => {
        if (action.kind === "trash") return name + suffix;
        if (action.kind === "restore") return name.slice(0, name.length - trash.length);
        // Each file keeps its own extension; a script's stem can differ from the MP3's in case.
        const base = name.slice(0, name.length - trash.length);
        return action.name + base.slice(base.lastIndexOf("."));
      };
      const audio = target(files.audio ?? stem + ".mp3" + trash);
      const script = target(files.script ?? stem + ".md" + trash);
      const own = new Set([files.audio, files.script]);
      // Episodes pair by exact name, but a folder can ignore letter case, so a name differing
      // only in case is taken too.
      const taken = (name: string) =>
        [...listing.names].some(
          (entry) => !own.has(entry) && entry.toLowerCase() === name.toLowerCase(),
        );
      // The renamed episode would otherwise pair with another episode's file.
      if (taken(audio)) {
        fail(episode, new Error(messages.audioExists));
        continue;
      }
      if (taken(script)) {
        fail(episode, new Error(messages.scriptExists));
        continue;
      }
      const items = [
        ...(files.audio ? [{ from: files.audio, to: audio }] : []),
        ...(files.script ? [{ from: files.script, to: script }] : []),
      ].filter((item) => item.from !== item.to);
      if (!items.length) continue;
      for (const item of items) {
        listing.names.delete(item.from);
        listing.names.add(item.to);
      }
      plans.push({
        episode,
        items: items.map((item) => ({ from: "Podcasts/" + item.from, to: "Podcasts/" + item.to })),
        moved: {
          ...episode,
          key: episodeKey(episode.project, "Podcasts/" + audio),
          path: "Podcasts/" + audio,
          scriptPath: files.script && "Podcasts/" + script,
        },
      });
    }
    await Effect.runPromise(
      Effect.forEach(
        plans,
        ({ episode, items, moved }) =>
          Effect.promise(async () => {
            const { project } = episode;
            const release = beginPodcastFileMove(project.environmentId, project.id, [
              episodeName(episode.path).stem,
              episodeName(moved.path).stem,
            ]);
            if (!release) {
              fail(episode, new Error(messages.movePending));
              return;
            }
            const move = (moves: Move[], guard: boolean) =>
              change({
                environmentId: project.environmentId,
                input: {
                  cwd: project.workspaceRoot,
                  change: {
                    _tag: "move",
                    items: moves,
                    collision: "ask",
                    ...(guard ? { podcast: true } : {}),
                  },
                },
              });
            affected.add(project);
            try {
              const result = await move(items, true);
              if (result._tag !== "Success") {
                const error = squashAtomCommandFailure(result);
                if (isChangeError(error)) {
                  const reverse = (error.completed ?? [])
                    .flatMap((item) =>
                      item.to && item.from ? [{ from: item.to, to: item.from }] : [],
                    )
                    .reverse();
                  if (reverse.length && (await move(reverse, false))._tag !== "Success")
                    throw new Error(messages.partiallyMoved);
                }
                throw error;
              }
              onMoved(episode, moved.path);
              if (action.kind === "trash") trashed.push(moved);
            } catch (error) {
              fail(episode, error);
            } finally {
              release();
            }
          }),
        { concurrency: MOVE_CONCURRENCY, discard: true },
      ),
    );
    if (failureCount)
      toastManager.add({
        type: "error",
        title: messages.updateFailed(failureCount),
        description: firstError,
      });
    if (trashed.length) {
      const toast = toastManager.add({
        type: "success",
        title: messages.movedToTrash(trashed.length),
        actionProps: {
          children: messages.undo,
          onClick: () => {
            toastManager.close(toast);
            restore(trashed);
          },
        },
      });
    }
    return failureCount === 0;
  } finally {
    for (const project of affected)
      refreshProjectFiles(project.environmentId, project.workspaceRoot);
  }
}

export function usePodcastFileActions(onMoved: (episode: SavedEpisode, path: string) => void) {
  const gt = useGT();
  const commands = usePodcastFileCommands();
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const apply = async (episodes: SavedEpisode[], action: FileAction): Promise<boolean> => {
    if (locked.current || !episodes.length) return false;
    locked.current = true;
    setBusy(true);
    return movePodcastFiles({
      ...commands,
      episodes,
      action,
      messages: {
        invalidName: gt`Choose a valid file name.`,
        movePending: gt`Another change is still running`,
        incompleteListing: gt`Could not list all podcasts.`,
        scriptExists: gt`A script with this name already exists.`,
        audioExists: gt`A recording with this name already exists.`,
        filesMissing: gt`The episode files are no longer in the project.`,
        partiallyMoved: gt`Only part of the episode moved. Check both files in the project folder.`,
        updateFailed: (count) =>
          gt`${plural({ count }, { one: part`Could not update one podcast`, other: part`Could not update ${{ count }} podcasts` })}`,
        movedToTrash: (count) =>
          gt`${plural({ count }, { one: part`Moved one podcast to Trash`, other: part`Moved ${{ count }} podcasts to Trash` })}`,
        undo: gt`Undo`,
      },
      onMoved,
      restore: (trashed) => {
        void apply(trashed, { kind: "restore" });
      },
    }).finally(() => {
      locked.current = false;
      setBusy(false);
    });
  };
  return { apply, busy };
}
