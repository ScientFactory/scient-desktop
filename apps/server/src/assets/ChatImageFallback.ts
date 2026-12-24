import type { AssetCreateUrlResult, AssetResource } from "@t3tools/contracts/assets";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { issueAssetUrl } from "./AssetAccess.ts";
import { chatImageResource, findChatImage } from "./ChatImages.ts";

/** The refusals a moved or deleted file, or its removed workspace, gives. */
const FILE_IS_GONE = new Set([
  "AssetWorkspaceAssetNotFoundError",
  "AssetWorkspaceAssetInspectionError",
  "AssetWorkspaceRootNormalizationError",
  "AssetWorkspaceResolutionError",
]);
const MAX_FORK_DEPTH = 32;

/**
 * Serves the copy a chat kept of an image whose file is gone. Runs only after the live file was
 * refused, so an image in a reply follows its file for as long as there is one.
 */
export const withChatImageFallback = Effect.fnUntraced(function* <
  E extends { readonly _tag: string },
  R,
  ThreadError extends { readonly _tag: string },
  ProjectError extends { readonly _tag: string },
>(
  issued: Effect.Effect<AssetCreateUrlResult, E, R>,
  resource: AssetResource,
  threads: {
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<
      Pick<OrchestrationV2AppThread, "forkedFrom" | "lineage" | "projectId" | "worktreePath">,
      ThreadError
    >;
    readonly workspaceRoot: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<string>, ProjectError>;
  },
) {
  return yield* issued.pipe(
    Effect.catch((refusal) =>
      Effect.gen(function* () {
        const image = chatImageResource(resource);
        if (image === null || !FILE_IS_GONE.has(refusal._tag)) return yield* Effect.fail(refusal);
        const read = (threadId: ThreadId) =>
          threads.get(threadId).pipe(Effect.orElseSucceed(() => null));
        const shown = yield* read(image.threadId);
        const workspaceRoot =
          shown === null
            ? undefined
            : (shown.worktreePath ??
              Option.getOrUndefined(
                yield* threads
                  .workspaceRoot(shown.projectId)
                  .pipe(Effect.orElseSucceed(() => Option.none<string>())),
              ));
        // A fork shows its source's replies, whose images the source kept.
        const threadIds = [image.threadId];
        for (let thread = shown; thread !== null && threadIds.length < MAX_FORK_DEPTH;) {
          const source: ThreadId | null =
            thread.forkedFrom?.type === "run"
              ? thread.forkedFrom.threadId
              : thread.lineage.relationshipToParent === "fork"
                ? thread.lineage.parentThreadId
                : null;
          if (source === null || threadIds.includes(source)) break;
          threadIds.push(source);
          thread = yield* read(source);
        }
        const chatImageId = yield* findChatImage(threadIds, image, workspaceRoot);
        if (chatImageId === undefined) return yield* Effect.fail(refusal);
        return yield* issueAssetUrl({
          resource: {
            _tag: "media-file",
            threadId: image.threadId,
            path: image.path,
            chatImageId,
            ...("disposition" in resource && resource.disposition === "attachment"
              ? { disposition: "attachment" as const }
              : {}),
          },
        }).pipe(Effect.mapError(() => refusal));
      }),
    ),
  );
});
