import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "@effect/vitest";

import { beginIssueCommentPost, editIssueCommentDraft, issueCommentDraftAtom } from "./issues.ts";

it.each(["internal", "public"] as const)(
  "requires a new click after changing a dictated %s comment's audience",
  (audience) => {
    const registry = AtomRegistry.make();
    const atom = issueCommentDraftAtom(EnvironmentId.make("env"), "issue");
    const body = "dictated words";
    editIssueCommentDraft(registry, atom, { audience });
    const next = audience === "internal" ? "public" : "internal";
    editIssueCommentDraft(registry, atom, { audience: next, body });
    expect(beginIssueCommentPost(registry, atom, { body, audience })).toBeNull();
    expect(registry.get(atom)).toEqual({ audience: next, body, posting: false });
    expect(beginIssueCommentPost(registry, atom, { body, audience: next })).toEqual({
      audience: next,
      body,
      posting: true,
    });
    registry.dispose();
  },
);
