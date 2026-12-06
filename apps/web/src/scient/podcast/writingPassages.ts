import {
  MAX_PODCAST_SCRIPT_CHARACTERS,
  type MessageId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { livePodcastScript } from "./podcastVersions";
import { environmentThreadStateAtom } from "~/state/threads";

// Retain the thread subscription while the user works elsewhere. While synthesis is busy,
// coalesce token updates into the latest projection instead of queueing copies of the script.
export async function* writingPassages(
  ref: ScopedThreadRef,
  messageId: MessageId,
  signal: AbortSignal,
) {
  const atom = environmentThreadStateAtom(ref.environmentId, ref.threadId);
  let changed = true;
  let wake: (() => void) | undefined;
  const notify = () => {
    changed = true;
    wake?.();
  };
  const release = appAtomRegistry.subscribe(atom, notify);
  signal.addEventListener("abort", notify);
  let previous = "";
  try {
    while (true) {
      signal.throwIfAborted();
      if (!changed)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      signal.throwIfAborted();
      changed = false;
      wake = undefined;
      const result = appAtomRegistry.get(atom);
      if (AsyncResult.isFailure(result)) throw new Error("Couldn’t follow the podcast thread.");
      if (!AsyncResult.isSuccess(result)) continue;
      const state = result.value;
      if (state.status === "deleted" || Option.isSome(state.error))
        throw new Error("Couldn’t follow the podcast thread.");
      if (Option.isNone(state.data)) continue;
      const projection = state.data.value;
      const run = projection.runs.findLast((item) => item.userMessageId === messageId);
      if (!run) continue;
      if (["cancelled", "failed", "interrupted", "rolled_back"].includes(run.status))
        throw new Error("Writing ended before the script was complete.");
      const final = run.status === "completed";
      const text = final
        ? (projection.messages.findLast(
            (item) => item.role === "assistant" && item.runId === run.id && !item.streaming,
          )?.text ?? "")
        : livePodcastScript(projection, run.id);
      const script = final ? text.trim() : text.slice(0, text.lastIndexOf("\n") + 1);
      if (script.length > MAX_PODCAST_SCRIPT_CHARACTERS) {
        if (final) throw new Error("Shorten the script before generating audio.");
        continue;
      }
      if (final && (!script || script === "PODCAST_SOURCES_UNREADABLE"))
        throw new Error("Writing finished without a usable podcast script.");
      if (final || script !== previous) {
        previous = script;
        yield { script, final };
      }
      if (final) return;
    }
  } finally {
    signal.removeEventListener("abort", notify);
    release();
  }
}
