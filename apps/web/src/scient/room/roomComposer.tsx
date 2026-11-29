import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  RoomMessageId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { useSyncExternalStore, type RefObject } from "react";

import { prepareTurnAttachments } from "~/components/chat/chatViewSend";
import { type ComposerThreadTarget, useComposerDraftStore } from "~/composerDraftStore";
import { useNowMinute } from "~/hooks/useNowMinute";
import { m } from "~/i18n/messages";
import { randomUUID } from "~/lib/utils";
import {
  readThreadProjection,
  useQuietThreadProjection,
  useThreadRoomLatestExpiry,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { RoomAgentToggle } from "./RoomAgentToggle";
import { roomHasPeople } from "./roomComposerRouting";
import { useRoomDirectStore } from "./roomDirectStore";

/** The owner's "straight to the agent" switch, shown while people are in the thread. */
export function OwnerRoomAgentToggle({
  threadRef,
}: {
  readonly threadRef: ScopedThreadRef | null;
}) {
  const room = useQuietThreadProjection(threadRef)?.projection.thread.room ?? null;
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const key = threadRef === null ? "" : scopedThreadKey(threadRef);
  const on = useRoomDirectStore((state) => state.direct[key] === true);
  const nowMs = Date.parse(`${useNowMinute()}Z`);
  if (threadRef === null || !canOperate || !roomHasPeople(room, nowMs)) return null;
  return (
    <RoomAgentToggle
      size="icon-sm"
      on={on}
      onChange={(next) => useRoomDirectStore.getState().setDirect(key, next)}
    />
  );
}

const noopSubscribe = () => () => {};
const getNoopMinute = () => "";

/** Reactive counterpart to `roomPostAppliesNow` for composer buttons and setup note visibility. */
export function useRoomPostsToPeople(threadRef: ScopedThreadRef | null): boolean {
  const latestExpiresAt = useThreadRoomLatestExpiry(threadRef);
  const key = threadRef === null ? "" : scopedThreadKey(threadRef);
  const direct = useRoomDirectStore((state) => state.direct[key] === true);
  const canExpire =
    threadRef !== null &&
    !direct &&
    latestExpiresAt !== null &&
    latestExpiresAt > Date.parse(`${minuteTick.getSnapshot()}Z`);
  // Only subscribe to the minute clock while an active participant can still expire.
  const minute = useSyncExternalStore(
    canExpire ? minuteTick.subscribe : noopSubscribe,
    canExpire ? minuteTick.getSnapshot : getNoopMinute,
    getNoopMinute,
  );
  if (!canExpire) return false;
  return latestExpiresAt > Date.parse(`${minute}Z`);
}

/** Whether a plain send on this server thread currently goes to people in its room. */
export function roomPostAppliesNow(threadRef: ScopedThreadRef | null): boolean {
  if (threadRef === null) return false;
  if (useRoomDirectStore.getState().direct[scopedThreadKey(threadRef)] === true) return false;
  const room = readThreadProjection(threadRef)?.projection.thread.room ?? null;
  return roomHasPeople(room, Date.now());
}

/**
 * In a thread with people in it, the composer's message is for them until someone sends it to
 * the agent, unless the owner turned on "straight to the agent". When `applies`, the send is
 * `post` and the normal send to the agent does not run.
 */
export function useRoomComposerPost(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly promptRef: RefObject<string>;
  readonly onError: (threadId: ThreadId, message: string) => void;
}): {
  readonly applies: () => boolean;
  /** `prompt` replaces the composer's text, for a post that waited and reads its saved draft. */
  readonly post: (options?: { readonly prompt?: string }) => Promise<void>;
} {
  const roomAction = useOrchestrationCommand(threadEnvironment.roomAction, {
    label: "post message",
  });
  const threadRef =
    input.threadId === null
      ? null
      : { environmentId: input.environmentId, threadId: input.threadId };
  // Decided synchronously from live store state so dispatch never lags behind a render.
  const applies = () => roomPostAppliesNow(threadRef);
  const post = async (options?: { readonly prompt?: string }) => {
    if (input.threadId === null) return;
    const threadId = input.threadId;
    const target = input.composerDraftTarget;
    const store = useComposerDraftStore.getState();
    const draft = store.getComposerDraft(target);
    const prompt = options?.prompt ?? input.promptRef.current;
    const text = prompt.trim();
    const images = [...(draft?.images ?? [])];
    const files = [...(draft?.files ?? [])];
    if (
      (draft?.terminalContexts.length ?? 0) > 0 ||
      (draft?.reviewComments.length ?? 0) > 0 ||
      (draft?.threadContexts.length ?? 0) > 0 ||
      (draft?.environmentContexts.length ?? 0) > 0 ||
      (draft?.previewAnnotations.length ?? 0) > 0 ||
      (draft?.replyTo ?? null) !== null
    ) {
      input.onError(
        threadId,
        m(
          msg(
            "Added context only goes to the agent. Turn on Send straight to the agent, or remove it.",
          ),
        ),
      );
      return;
    }
    if (text === "" && images.length === 0 && files.length === 0) return;
    // The composer is free for the next message at once; what was posted returns only on failure.
    store.clearComposerContent(target);
    const restore = (message: string) => {
      const current = useComposerDraftStore.getState().getComposerDraft(target);
      const untouched =
        (current?.prompt.trim() ?? "") === "" &&
        (current?.images.length ?? 0) === 0 &&
        (current?.files.length ?? 0) === 0;
      if (untouched) {
        store.setPrompt(target, prompt);
        store.addImages(target, images);
        store.addFiles(target, files);
      }
      input.onError(threadId, message);
    };
    let attachments;
    try {
      attachments = await prepareTurnAttachments({
        environmentId: input.environmentId,
        attachments: [...images, ...files],
        usesAttachmentUploads: true,
        draftTarget: target,
      });
    } catch (error) {
      restore(error instanceof Error ? error.message : "A file failed to upload.");
      return;
    }
    const result = await roomAction({
      environmentId: input.environmentId,
      input: {
        threadId,
        action: {
          type: "post",
          roomMessageId: RoomMessageId.make(randomUUID()),
          text,
          attachments,
        },
      },
    });
    if (result._tag !== "Success") {
      const error = squashAtomCommandFailure(result);
      restore(error instanceof Error ? error.message : "Could not post the message.");
    }
  };
  return { applies, post };
}
