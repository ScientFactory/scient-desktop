import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "~/composerDraftStore";

import { toastManager } from "../ui/toast";
import { placeLinkedPrompt } from "./linkedPrompt";

it("sends a linked prompt that replaces an Ask the agent draft wherever a new message goes", () => {
  const target = scopeThreadRef(
    EnvironmentId.make("environment-link"),
    ThreadId.make("thread-link"),
  );
  const drafts = useComposerDraftStore.getState();
  drafts.setPrompt(target, "Resolve the conflicts in private.tex");
  drafts.setAgentOnly(target, true);
  using add = vi.spyOn(toastManager, "add").mockReturnValue("toast-link");
  using _close = vi.spyOn(toastManager, "close").mockImplementation(() => {});

  placeLinkedPrompt(target, { text: "Lunch is here", hiddenCharacters: 0 });
  const replace = add.mock.calls[0]?.[0].actionProps?.onClick;
  expect(replace).toBeTypeOf("function");
  replace?.({} as never);

  const draft = useComposerDraftStore.getState().getComposerDraft(target);
  expect(draft?.prompt).toBe("Lunch is here");
  expect(draft?.agentOnly).toBe(false);
});
