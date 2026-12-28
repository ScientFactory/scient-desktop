import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { parseThreadLinkHref } from "@t3tools/shared/threadLinks";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { MarkdownThreadLink } from "./MarkdownThreadLink";

// SCIENT-FORK: static rendering has no browser window. Navigation runs only on click.
vi.mock("~/lib/ownerWindow", () => ({ useOwnerWindow: () => null }));

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const { reads, shells } = vi.hoisted(() => ({
  reads: vi.fn(),
  shells: new Map<
    string,
    { environmentId: string; id: string; title: string; projectId: string | null }
  >(),
}));
// The link reads each candidate's shell through its quiet shell atom.
vi.mock("../../state/threads", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../state/threads")>();
  return {
    ...original,
    environmentThreadShells: {
      ...original.environmentThreadShells,
      quietThreadShellAtom: (ref: ScopedThreadRef) => {
        reads(ref);
        return Atom.make(shells.get(`${ref.environmentId}/${ref.threadId}`) ?? null);
      },
    },
  };
});
vi.mock("../../state/entities", () => ({
  useThreadRefs: () => [],
  useProject: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    params,
    ...props
  }: ComponentProps<"a"> & { params: { environmentId: string; threadId: string } }) => (
    <a {...props} href={`/${params.environmentId}/${params.threadId}`} />
  ),
  // A side chat's chip navigates to its parent's tab on click.
  useNavigate: () => () => Promise.resolve(),
}));

const environmentId = EnvironmentId.make("remote");
const otherEnvironmentId = EnvironmentId.make("lab");
const threadId = ThreadId.make("thread-1");

function setup(shell: { environmentId: EnvironmentId; title: string }) {
  reads.mockClear();
  shells.clear();
  shells.set(`${shell.environmentId}/${threadId}`, { ...shell, id: threadId, projectId: null });
}

describe("MarkdownThreadLink identity", () => {
  it("resolves an ID-only link inside the message environment", () => {
    setup({ environmentId, title: "Current title" });
    const html = renderToStaticMarkup(
      <MarkdownThreadLink
        environmentId={environmentId}
        link={parseThreadLinkHref("t3-thread://v1/thread-1")!}
        label="Written title"
      />,
    );
    expect(reads).toHaveBeenCalledWith(expect.objectContaining({ environmentId, threadId }));
    expect(html).toContain('href="/remote/thread-1"');
    expect(html).toContain('data-markdown-copy="[Current title](t3-thread://v2/remote/thread-1)"');
  });

  it("retains an old cross-environment link's environment instead of converting it to local identity", () => {
    setup({ environmentId: otherEnvironmentId, title: "Saved title" });
    const html = renderToStaticMarkup(
      <MarkdownThreadLink
        environmentId={environmentId}
        link={parseThreadLinkHref("t3-thread://v1/lab/thread-1")!}
        label="Saved title"
      />,
    );
    expect(reads).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: otherEnvironmentId, threadId }),
    );
    expect(html).toContain('href="/lab/thread-1"');
    expect(html).toContain('data-markdown-copy="[Saved title](t3-thread://v2/lab/thread-1)"');
  });
});
