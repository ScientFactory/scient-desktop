import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { computeCitationHash } from "~/scient/compute/computeCitationNavigation";
import { fileCitationHash } from "~/scient/markdownEditor/fileCitationNavigation";

import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import "~/index.css";
import { act, render } from "../../../test/render";

const popout = vi.hoisted(() => ({ reveal: vi.fn(() => false), show: vi.fn() }));
vi.mock(import("~/threadPopoutStore"), async (original) => ({
  ...(await original()),
  revealThreadPopout: popout.reveal,
  showThreadPopoutCitation: popout.show,
}));

const mocks = vi.hoisted(() => ({ observeSource: vi.fn(), dispose: vi.fn(), navigate: vi.fn() }));
vi.mock(import("./AssistantCitationSource"), async (importOriginal) => ({
  ...(await importOriginal()),
  observeAssistantCitationCommentSource: mocks.observeSource,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => mocks.navigate,
  Link: (({
    children,
    to: _to,
    params,
    hash,
    resetScroll: _resetScroll,
    ...props
  }: ComponentProps<"a"> & {
    to?: string;
    params?: { environmentId: string; threadId: string };
    hash?: string;
    resetScroll?: boolean;
  }) => (
    <a
      {...props}
      href={params ? "/" + params.environmentId + "/" + params.threadId + "#" + (hash ?? "") : "#"}
    >
      {children}
    </a>
  )) as never,
}));

import { AssistantCitationChip } from "./AssistantCitationChip";

// The mocked source observer is shared, so every test starts by resetting it.
function setup() {
  mocks.observeSource.mockReset().mockReturnValue(mocks.dispose);
  mocks.dispose.mockClear();
  mocks.navigate.mockClear();
  const source = document.createElement("p");
  source.textContent = "hello";
  document.body.append(source);
  const range = document.createRange();
  range.selectNodeContents(source);
  const sourceAnchor = { source, range, viewport: document.body } as AssistantCitationSourceAnchor;
  return { sourceAnchor, [Symbol.dispose]: () => source.remove() };
}

describe("citation hover content", () => {
  const fileCitation = {
    kind: "file" as const,
    version: 1 as const,
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
    cwd: "/Users/someone/project",
    path: "/Users/someone/project/apps/web/src/components/chat/workingPlaceholder.ts",
    revision: `sha256:${"a".repeat(64)}`,
    origin: "saved" as const,
    sourceStart: 0,
    sourceEnd: 20,
    startLine: 12,
    endLine: 18,
    from: 1,
    to: 21,
    text: "export  const\n placeholder = true;",
    prefix: "",
    suffix: "",
  };

  const sourceLink = (container: HTMLElement) => container.querySelector<HTMLAnchorElement>("a")!;
  it("delivers each document activation to its open source window without main navigation", async () => {
    using _source = setup();
    await using screen = await render(
      <AssistantCitationChip citation={fileCitation} sentMessage />,
    );
    popout.reveal.mockReturnValueOnce(true).mockReturnValueOnce(true);
    const link = sourceLink(screen.container);
    await act(async () => link.click());
    await act(async () => link.click());
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(popout.show).toHaveBeenCalledTimes(2);
    expect(popout.show).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: fileCitation.environmentId,
        threadId: fileCitation.threadId,
      }),
      {
        citation: null,
        documentHref: "#" + fileCitationHash(fileCitation),
        activation: expect.any(String),
      },
    );
    expect(popout.show.mock.calls[0]![1].activation).not.toEqual(
      popout.show.mock.calls[1]![1].activation,
    );
  });

  async function hoverFile(container: HTMLElement) {
    await userEvent.hover(sourceLink(container));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(document.querySelector('[data-slot="tooltip-popup"]')).not.toBeNull();
    });
    return document.querySelector<HTMLElement>('[data-slot="tooltip-popup"]')!;
  }
  it.each([false, true])(
    "names a Compute quote's place and links back to it (composer: %s)",
    async (composer) => {
      using _source = setup();
      const onRemove = vi.fn();
      const quote = {
        kind: "compute" as const,
        version: 1 as const,
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        cwd: "/Users/someone/project",
        place: { _tag: "cell" as const, path: "notes/analysis.ipynb", cellId: "a", number: 3 },
        text: "mean  is\n2.0",
        start: 0,
        end: 12,
        prefix: "",
        suffix: "",
      };
      await using screen = await render(
        <AssistantCitationChip
          citation={quote}
          sentMessage={!composer}
          {...(composer ? { onRemove } : {})}
        />,
      );
      expect(screen.container.querySelector("[data-compute-citation-chip]")).not.toBeNull();
      expect(screen.container.querySelector("[data-assistant-citation-chip]")).toBeNull();
      const link = sourceLink(screen.container);
      expect(link.textContent).toBe("analysis.ipynb · Cell 3 · mean is 2.0");
      expect(link.getAttribute("href")).toBe(`/environment/thread#${computeCitationHash(quote)}`);
      const popup = await hoverFile(screen.container);
      expect(popup.textContent).toContain("analysis.ipynb · Cell 3");
      expect(popup.textContent).toContain("mean is 2.0");
      await act(async () => link.click());
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({ hash: computeCitationHash(quote) }),
      );
      if (composer) {
        await act(async () => {
          screen.container
            .querySelector<HTMLButtonElement>('[aria-label="Remove Compute citation"]')!
            .click();
        });
        expect(onRemove).toHaveBeenCalledOnce();
      }
    },
  );
  // regression: 3c9d211d0a fix(find): preserve scientific citation and formula lifecycle
  it.each([false, true])(
    "keeps file citations navigating to their exact captured source (composer: %s)",
    async (composer) => {
      using _source = setup();
      await using screen = await render(
        <AssistantCitationChip citation={fileCitation} sentMessage={!composer} />,
      );
      expect(document.querySelector('[data-slot="popover-popup"]')).toBeNull();
      const source = sourceLink(screen.container);
      expect(source.getAttribute("href")).toBe(
        "/" +
          fileCitation.environmentId +
          "/" +
          fileCitation.threadId +
          "#" +
          fileCitationHash(fileCitation),
      );
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      await act(async () => source.dispatchEvent(event));
      expect(event.defaultPrevented).toBe(true);
      expect(mocks.navigate).toHaveBeenCalledWith(
        expect.objectContaining({
          params: { environmentId: fileCitation.environmentId, threadId: fileCitation.threadId },
          hash: fileCitationHash(fileCitation),
          resetScroll: false,
          state: { fileCitationActivation: expect.any(String) },
        }),
      );
      mocks.navigate.mockClear();
      const modified = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        button: 0,
        metaKey: true,
      });
      let preventedByChip = false;
      document.addEventListener(
        "click",
        (e) => {
          preventedByChip = e.defaultPrevented;
          e.preventDefault();
        },
        { once: true },
      );
      await act(async () => source.dispatchEvent(modified));
      expect(preventedByChip).toBe(false);
      expect(mocks.navigate).not.toHaveBeenCalled();
    },
  );
});

describe("comment card", () => {
  function Commented(props: { readonly sourceAnchor: AssistantCitationSourceAnchor }) {
    const [open, setOpen] = useState(true);
    return (
      <>
        <AssistantCitationChip
          citation={{
            version: 1,
            environmentId: EnvironmentId.make("environment"),
            threadId: ThreadId.make("thread"),
            messageId: MessageId.make("source"),
            text: "hello",
            start: 0,
            end: 5,
            prefix: "",
            suffix: "",
          }}
          commentEditor={{
            open,
            sourceAnchor: props.sourceAnchor,
            onOpenChange: setOpen,
            onSave: () => true,
          }}
        />
        <button type="button" onClick={() => setOpen(true)}>
          Reopen
        </button>
      </>
    );
  }

  it("moves off the text it covers by its grip, and opens again beside that text", async () => {
    using fixture = setup();
    await using screen = await render(<Commented sourceAnchor={fixture.sourceAnchor} />);
    const card = () => document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
    await vi.waitFor(() => expect(card()).not.toBeNull());
    // Measured once it has scaled in.
    const settled = async () => {
      await vi.waitFor(() => expect(card()?.hasAttribute("data-starting-style")).toBe(false));
      await Promise.all(
        card()!
          .getAnimations()
          .map((animation) => animation.finished),
      );
    };
    await settled();
    const placed = card()!.getBoundingClientRect();
    const grip = screen.getByRole("button", { name: "Move" });
    // The arrow keys move it 16 px, and 64 with Shift.
    grip.element().focus();
    await userEvent.keyboard("{ArrowDown}{Shift>}{ArrowRight}{/Shift}");
    await vi.waitFor(() => {
      const moved = card()!.getBoundingClientRect();
      expect(moved.top - placed.top).toBeCloseTo(16, 0);
      expect(moved.left - placed.left).toBeCloseTo(64, 0);
    });
    // A drag moves it with the pointer, never past the window's edge.
    const before = card()!.getBoundingClientRect();
    const target = document.createElement("div");
    target.style.cssText = "position:fixed;right:40px;bottom:40px;width:20px;height:20px";
    document.body.append(target);
    using _target = { [Symbol.dispose]: () => target.remove() };
    await userEvent.dragAndDrop(grip, page.elementLocator(target));
    await vi.waitFor(() => {
      const dragged = card()!.getBoundingClientRect();
      expect(dragged.top === before.top && dragged.left === before.left).toBe(false);
      expect(dragged.left).toBeGreaterThanOrEqual(0);
      expect(dragged.top).toBeGreaterThanOrEqual(0);
    });
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(card()).toBeNull());
    await screen.getByRole("button", { name: "Reopen" }).click();
    await settled();
    await vi.waitFor(() => {
      const reopened = card()?.getBoundingClientRect();
      expect(reopened?.left).toBeCloseTo(placed.left, 0);
      expect(reopened?.top).toBeCloseTo(placed.top, 0);
    });
  });

  // regression: a card moved to the window's bottom grew past it as a long comment was typed.
  it("stays inside the window when it grows after being moved to the edge", async () => {
    using fixture = setup();
    await using screen = await render(<Commented sourceAnchor={fixture.sourceAnchor} />);
    const card = () => document.querySelector<HTMLElement>('[data-slot="popover-popup"]')!;
    await vi.waitFor(() => expect(card().hasAttribute("data-starting-style")).toBe(false));
    screen.getByRole("button", { name: "Move" }).element().focus();
    await userEvent.keyboard(`{Shift>}${"{ArrowDown}".repeat(30)}{/Shift}`);
    await vi.waitFor(() =>
      expect(card().getBoundingClientRect().bottom).toBeCloseTo(window.innerHeight - 8, 0),
    );
    const before = card().getBoundingClientRect().height;
    await userEvent.click(screen.getByRole("textbox", { name: "Comment on selected text" }));
    await userEvent.keyboard("line{Shift>}{Enter}{/Shift}".repeat(6));
    await vi.waitFor(() => {
      const grown = card().getBoundingClientRect();
      expect(grown.height).toBeGreaterThan(before);
      expect(grown.bottom).toBeLessThanOrEqual(window.innerHeight - 7);
    });
  });
});
