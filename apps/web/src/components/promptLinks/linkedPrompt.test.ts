import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DraftId, useComposerDraftStore } from "~/composerDraftStore";

import {
  addPreparingComposerImages,
  countPreparingComposerImages,
} from "../chat/preparingComposerImages";
import { toastManager } from "../ui/toast";
import { placeLinkedPrompt } from "./linkedPrompt";

vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn(() => "toast"), close: vi.fn() } }));
vi.mock("~/lib/attachmentUploadQueue", () => ({ releaseDraftAttachments: vi.fn() }));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-1");
const threadRef = scopeThreadRef(environmentId, threadId);
const draftId = DraftId.make("draft-1");
const linked = { text: "linked prompt", hiddenCharacters: 0 };

function preparingImage() {
  const file = new File(["image bytes"], "shot.png", { type: "image/png" });
  return { id: "shot", name: file.name, file, hidden: false };
}

beforeEach(() => {
  vi.clearAllMocks();
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
  });
});

describe("placeLinkedPrompt", () => {
  it("asks before replacing an image the thread's draft is still preparing", () => {
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(
        scopeProjectRef(environmentId, ProjectId.make("project-1")),
        draftId,
        {
          threadId,
        },
      );
    addPreparingComposerImages(draftId, [preparingImage()]);

    placeLinkedPrompt(threadRef, linked);

    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");
    const ask = vi.mocked(toastManager.add).mock.calls.at(-1)?.[0];
    expect(ask?.actionProps?.children).toBe("Replace draft");

    ask?.actionProps?.onClick?.({} as never);
    expect(countPreparingComposerImages(draftId)).toBe(0);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt).toBe(linked.text);
  });

  // SCIENT-FORK:START
  it("sends a linked prompt that replaces an Ask the agent draft wherever a new message goes", () => {
    const target = scopeThreadRef(
      EnvironmentId.make("environment-link"),
      ThreadId.make("thread-link"),
    );
    const drafts = useComposerDraftStore.getState();
    drafts.setPrompt(target, "Resolve the conflicts in private.tex");
    drafts.setAgentOnly(target, true);

    placeLinkedPrompt(target, { text: "Lunch is here", hiddenCharacters: 0 });
    const replace = vi.mocked(toastManager.add).mock.calls.at(-1)?.[0].actionProps?.onClick;
    expect(replace).toBeTypeOf("function");
    replace?.({} as never);

    const draft = useComposerDraftStore.getState().getComposerDraft(target);
    expect(draft?.prompt).toBe("Lunch is here");
    expect(draft?.agentOnly).toBe(false);
  });
  // SCIENT-FORK:END
});
