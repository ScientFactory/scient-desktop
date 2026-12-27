import { WS_METHODS, WsWorkspaceRpcGroup } from "@t3tools/contracts/rpc";

import type { WorkspaceFileSystem } from "../../workspace/WorkspaceFileSystem.ts";
import type { ScientRpcHandlerSubset, ScientRpcObservers } from "../ScientRpcObservers.ts";
import type { PodcastJobs } from "../podcast/PodcastJobs.ts";
import { changeWorkspaceEntries } from "./WorkspaceEntryChanges.ts";
import { listOpenWithApps, openWith } from "./WorkspaceOpenWith.ts";

/** The Files panel's moves, copies, new folders, Trash and Open With. */
export const makeWorkspaceEntryRpcHandlers = ({
  observeRpcEffect,
  workspaceFileSystem,
  podcastJobs,
}: Pick<ScientRpcObservers, "observeRpcEffect"> & {
  readonly workspaceFileSystem: WorkspaceFileSystem["Service"];
  readonly podcastJobs: PodcastJobs["Service"];
}) =>
  ({
    [WS_METHODS.projectsChangeEntries]: (input) => {
      const change = changeWorkspaceEntries(workspaceFileSystem.resolveEntryPath, input);
      return observeRpcEffect(
        WS_METHODS.projectsChangeEntries,
        input.change._tag === "move" && input.change.podcast
          ? podcastJobs.guardEpisodeMove(input.cwd, input.change.items, change)
          : change,
        { "rpc.aggregate": "workspace" },
      );
    },
    [WS_METHODS.projectsOpenWithApps]: (input) =>
      observeRpcEffect(
        WS_METHODS.projectsOpenWithApps,
        listOpenWithApps(workspaceFileSystem.resolveEntryPath, input),
        { "rpc.aggregate": "workspace" },
      ),
    [WS_METHODS.projectsOpenWith]: (input) =>
      observeRpcEffect(
        WS_METHODS.projectsOpenWith,
        openWith(workspaceFileSystem.resolveEntryPath, input),
        { "rpc.aggregate": "workspace" },
      ),
  }) satisfies ScientRpcHandlerSubset<
    typeof WsWorkspaceRpcGroup,
    | typeof WS_METHODS.projectsChangeEntries
    | typeof WS_METHODS.projectsOpenWithApps
    | typeof WS_METHODS.projectsOpenWith
  >;
