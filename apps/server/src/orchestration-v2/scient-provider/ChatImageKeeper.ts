import type { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ProviderAdapterV2InternalEvent } from "@t3tools/provider-core/server/ProviderAdapter";
import { isWorkspaceImagePreviewPath, viewedImagePreviewPath } from "@t3tools/shared/mediaPreview";
import {
  classifyMarkdownImageSource,
  viewedImageMarkdownSource,
} from "@t3tools/shared/markdownLinks";
import { toolOutputImages } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { keepChatImage } from "../../assets/ChatImages.ts";
import { hasMessageMediaMarkup } from "../../assets/MessageMediaSizes.ts";
import type { ServerConfig } from "../../config.ts";
import { inferImageExtension } from "../../imageMime.ts";

const MAX_REPLY_IMAGES = 32;

type KeepInput = Parameters<typeof keepChatImage>[0];

interface ChatImageKeeperShape {
  readonly keep: (input: KeepInput) => Effect.Effect<string | undefined>;
}

/** Keeps the server's copy of an image a chat shows. The default keeps none. */
export class ChatImageKeeper extends Context.Reference<ChatImageKeeperShape>(
  "scient/orchestration-v2/ChatImageKeeper",
  {
    defaultValue: () => ({ keep: () => Effect.undefined }),
  },
) {}

export const layer = Layer.effect(
  ChatImageKeeper,
  Effect.gen(function* () {
    const context = yield* Effect.context<
      ServerConfig | FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
    >();
    return {
      // A missing copy costs a later preview; it never costs the turn.
      keep: Effect.fn("ChatImageKeeper.keep")((input) =>
        keepChatImage(input).pipe(
          Effect.provide(context),
          Effect.tapError((cause) => Effect.logWarning(cause.message, { cause })),
          Effect.orElseSucceed(() => undefined),
          // Detached: opening a file on a stuck mount is uninterruptible, and the join is not.
          Effect.forkDetach,
          Effect.flatMap((kept) =>
            Fiber.join(kept).pipe(
              Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(kept))),
            ),
          ),
        ),
      ),
    };
  }),
);

function returnedImage(output: unknown): KeepInput["returned"] {
  const image = toolOutputImages(output)[0];
  return image?.data === undefined
    ? undefined
    : {
        bytes: Buffer.from(image.data, "base64"),
        extension: inferImageExtension({ mimeType: image.mimeType }),
      };
}

/**
 * Copies the images an event adds to the chat before the event is stored, while their files are
 * still what the agent saw. One per run: an item that is sent again keeps its first copy.
 * `owns` sees every event in order and says whether this run stores it.
 */
export const makeChatImageCapture = (
  keeper: ChatImageKeeperShape,
  workspaceRoot: string,
  owns: (event: ProviderAdapterV2InternalEvent) => boolean,
) => {
  const viewed = new Map<TurnItemId, string>();
  const keepAll = (threadId: ThreadId, paths: ReadonlyArray<string>) =>
    Effect.forEach(paths, (path) => keeper.keep({ threadId, path, workspaceRoot }), {
      concurrency: 4,
      discard: true,
    });
  const capture = Effect.fnUntraced(function* (
    event: Extract<ProviderAdapterV2InternalEvent, { readonly type: "turn_item.updated" }>,
  ) {
    const item = event.turnItem;
    if (item.type === "assistant_message") {
      if (item.streaming || !hasMessageMediaMarkup(item.text)) return event;
      const { chatMarkdownImageSources } = yield* Effect.promise(
        () => import("@t3tools/shared/markdownPipeline"),
      );
      const paths = chatMarkdownImageSources(item.text).flatMap((destination) => {
        const source = classifyMarkdownImageSource(destination, workspaceRoot);
        return source._tag === "WorkspaceFile" && isWorkspaceImagePreviewPath(source.path)
          ? [source.path]
          : [];
      });
      yield* keepAll(item.threadId, [...new Set(paths)].slice(0, MAX_REPLY_IMAGES));
      return event;
    }
    if (item.type !== "dynamic_tool" || item.status !== "completed") return event;
    const path = viewedImagePreviewPath(item.viewedImagePath);
    if (path === undefined) return event;
    let chatImageId = viewed.get(item.id);
    if (chatImageId === undefined) {
      const source = classifyMarkdownImageSource(viewedImageMarkdownSource(path), workspaceRoot);
      if (source._tag !== "WorkspaceFile") return event;
      chatImageId = yield* keeper.keep({
        threadId: item.threadId,
        path: source.path,
        workspaceRoot,
        returned: returnedImage(item.output),
        openedAt: item.startedAt === null ? undefined : DateTime.toEpochMillis(item.startedAt),
      });
      if (chatImageId === undefined) return event;
      viewed.set(item.id, chatImageId);
    }
    return { ...event, turnItem: { ...item, chatImageId } };
  });
  return (event: ProviderAdapterV2InternalEvent) =>
    !owns(event) || event.type !== "turn_item.updated"
      ? Effect.succeed(event)
      : // One deadline for all of an event's images: a stuck mount must not hold the run.
        capture(event).pipe(
          Effect.timeoutOption("2 seconds"),
          Effect.map(Option.getOrElse(() => event)),
        );
};
