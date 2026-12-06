import * as Schema from "effect/Schema";
import { useRef, useState } from "react";
import { part, plural, useGT } from "gt-react";
import { WorkspaceEntryChangeError } from "@t3tools/contracts";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { refreshProjectFiles } from "~/components/files/projectFilesQueryState";
import { toastManager } from "~/components/ui/toast";
import { useAtomCommand } from "~/state/use-atom-command";
import { projectEnvironment } from "~/state/projects";
import { changeEntriesCommand } from "../files/changeEntriesCommand";
import { randomUUID } from "~/lib/utils";

export type SavedEpisode = {
  key: string;
  path: string;
  audioName: string;
  title: string;
  project: EnvironmentProject;
  added: number | null;
  hasScript: boolean;
  hasAudio?: false;
};

// Both files carry the same suffix while in podcast Trash. Their original names
// survive app restarts and two episodes with the same name can be recovered separately.
export const trashSuffix = /\.podcast-trash-[0-9a-f-]{36}$/iu;
export const episodeKey = (project: EnvironmentProject, path: string) =>
  JSON.stringify([JSON.stringify([project.environmentId, project.id]), path]);
export function scriptPathFor(path: string) {
  const audioPath = path.replace(trashSuffix, "");
  return audioPath.slice(0, -4) + ".md" + path.slice(audioPath.length);
}
const isChangeError = Schema.is(WorkspaceEntryChangeError);
type FileAction = { kind: "rename"; name: string } | { kind: "trash" } | { kind: "restore" };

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
  const affected = new Set<EnvironmentProject>();
  const trashed: SavedEpisode[] = [];
  let failureCount = 0;
  let firstError = "";
  try {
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
    // Refresh the directory before changing files: a script can have been
    // added or removed since this collection was opened.
    const directoryPaths = new Map<EnvironmentProject, Set<string>>();
    for (const episode of episodes) {
      const { project, path } = episode;
      const environmentId = project.environmentId;
      const cwd = project.workspaceRoot;
      try {
        let paths = directoryPaths.get(project);
        if (!paths) {
          const listing = await list({
            environmentId,
            input: { cwd, relativeDirectory: "Podcasts", view: "ordinary" },
          });
          if (listing._tag !== "Success") throw squashAtomCommandFailure(listing);
          if (!listing.value.complete) throw new Error(messages.incompleteListing);
          paths = new Set(listing.value.entries.map((entry) => entry.relativePath));
          directoryPaths.set(project, paths);
        }
        const to =
          action.kind === "trash"
            ? path + ".podcast-trash-" + randomUUID()
            : action.kind === "restore"
              ? path.replace(trashSuffix, "")
              : "Podcasts/" + action.name + episode.audioName.slice(-4);
        if (to === path) continue;
        const previousScript = scriptPathFor(path);
        const nextScript = scriptPathFor(to);
        const items = paths.has(path) ? [{ from: path, to }] : [];
        // Episodes pair by name in any letter case, so a target differing only in case is taken.
        const taken = (target: string) =>
          [...paths].some(
            (entry) => entry !== path && entry.toLowerCase() === target.toLowerCase(),
          );
        // The renamed episode would otherwise pair with another episode's recording.
        if (taken(to)) throw new Error(messages.audioExists);
        if (paths.has(previousScript)) items.push({ from: previousScript, to: nextScript });
        else if (taken(nextScript)) throw new Error(messages.scriptExists);
        if (items.length === 0) throw new Error(messages.filesMissing);
        affected.add(project);
        const move = (moves: typeof items) =>
          change({
            environmentId,
            input: { cwd, change: { _tag: "move", items: moves, collision: "ask" } },
          });
        const result = await move(items);
        if (result._tag !== "Success") {
          const error = squashAtomCommandFailure(result);
          if (isChangeError(error)) {
            const reverse = (error.completed ?? [])
              .flatMap((item) => (item.to && item.from ? [{ from: item.to, to: item.from }] : []))
              .reverse();
            if (reverse.length && (await move(reverse))._tag !== "Success")
              throw new Error(messages.partiallyMoved);
          }
          throw error;
        }
        for (const item of items) {
          paths.delete(item.from);
          paths.add(item.to);
        }
        onMoved(episode, to);
        if (action.kind === "trash")
          trashed.push({ ...episode, key: episodeKey(project, to), path: to });
      } catch (error) {
        failureCount++;
        if (!firstError)
          firstError =
            episode.title + ": " + (error instanceof Error ? error.message : String(error));
      }
    }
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
