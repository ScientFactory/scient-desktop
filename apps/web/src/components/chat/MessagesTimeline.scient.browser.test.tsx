// Scient timeline behavior in the real browser: fork, direction, sanitizing, Mermaid copy
// and local tool icons. Upstream's own cases stay in MessagesTimeline.browser.test.tsx.
import { ComposerContextId, EnvironmentId, MessageId, RunId } from "@t3tools/contracts";
import { ContentDirectionScope } from "../../scient/bidi/ContentDirectionScope";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextClipboardHtml,
  decodeComposerContextFragment,
} from "@t3tools/shared/composerContextClipboard";
import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { act, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    dataUpdatedAt: 0,
    error: "Pull request not found",
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

const preview =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrls: (environmentId, resources) =>
    resources.map((resource) =>
      environmentId === ENVIRONMENT_ID &&
      resource._tag === "attachment" &&
      resource.attachmentId === "generated"
        ? preview
        : null,
    ),
}));

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

type TimelineProps = ComponentProps<typeof MessagesTimeline>;
type Entry = TimelineProps["timelineEntries"][number];

// The timeline remembers scroll position and open disclosures per thread key,
// so every render gets a fresh thread.
function baseProps(): Omit<TimelineProps, "timelineEntries"> {
  return {
    isWorking: false,
    listRef: createRef<LegendListRef | null>(),
    latestRun: null,
    turnDiffSummaries: [],
    runs: [],
    routeThreadKey: `environment-local:thread-${Math.random().toString(36).slice(2)}`,
    onOpenThread: () => {},
    onForkFromRun: async () => {},
    supportsConversationRollback: false,
    onRevertToTurnCount: () => {},
    isRevertingCheckpoint: false,
    onImageExpand: () => {},
    activeThreadEnvironmentId: ENVIRONMENT_ID,
    markdownCwd: undefined,
    resolvedTheme: "light",
    timestampFormat: "locale",
    workspaceRoot: undefined,
    anchorMessageId: null,
    onAnchorReady: () => {},
    onAnchorSizeChanged: () => {},
    contentInsetEndAdjustment: 0,
    emptyPlaceholderInset: 0,
    onIsAtEndChange: () => {},
  };
}
function message(
  text: string,
  overrides: Partial<
    Extract<
      Entry,
      {
        kind: "message";
      }
    >["message"]
  > = {},
  id = "message-1",
): Entry {
  return {
    id: `entry-${id}`,
    kind: "message",
    createdAt: CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "user",
      text,
      runId: null,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      streaming: false,
      ...overrides,
    },
  };
}
function v2Item(type: string, fields: Record<string, unknown>) {
  const id = (fields.id as string | undefined) ?? type;
  return {
    position: 0,
    visibility: "local",
    sourceThreadId: "thread-1",
    sourceItemId: id,
    item: {
      id,
      threadId: "thread-1",
      runId: "run-1",
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: null,
      completedAt: null,
      updatedAt: {},
      type,
      ...fields,
    },
  } as never;
}

async function renderElement(element: ReactElement) {
  const container = document.createElement("div");
  container.style.cssText = "height: 1200px; width: 900px; display: flex; flex-direction: column;";
  const screen = await render(element, {
    container,
  });
  const buttons = (name: string | RegExp) =>
    [...container.querySelectorAll<HTMLElement>("button, [role=button]")].filter((button) => {
      const label = button.getAttribute("aria-label") ?? button.textContent ?? "";
      return typeof name === "string" ? label === name : name.test(label);
    });
  return Object.assign(screen, {
    text: () => container.textContent ?? "",
    buttons,
    button: (name: string | RegExp) => {
      const [match] = buttons(name);
      if (!match) throw new Error(`Missing button: ${String(name)}`);
      return match;
    },
  });
}
function renderTimeline(entries: ReadonlyArray<Entry>, props: Partial<TimelineProps> = {}) {
  return renderElement(
    <MessagesTimeline {...baseProps()} timelineEntries={entries as Entry[]} {...props} />,
  );
}
async function copyRange(range: Range) {
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const clipboardData = new DataTransfer();
  const event = new ClipboardEvent("copy", {
    bubbles: true,
    cancelable: true,
    clipboardData,
  });
  const target = range.startContainer.parentElement!;
  try {
    await act(async () => target.dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    return clipboardData;
  } finally {
    selection.removeAllRanges();
  }
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
}
describe("MessagesTimeline messages", () => {
  it("displays and expands a generated image saved without a preview URL", async () => {
    const onImageExpand = vi.fn<TimelineProps["onImageExpand"]>();
    await using screen = await renderTimeline(
      [
        message("", {
          role: "assistant",
          attachments: [
            {
              type: "image",
              id: "generated",
              name: "generated-image.png",
              mimeType: "image/png",
              sizeBytes: 70,
            },
          ],
        }),
      ],
      { onImageExpand },
    );
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector<HTMLImageElement>('img[alt="generated-image.png"]')
          ?.naturalWidth,
      ).toBeGreaterThan(0),
    );
    await click(screen.button("Preview generated-image.png"));
    expect(onImageExpand).toHaveBeenCalledWith({
      index: 0,
      images: [expect.objectContaining({ src: preview, name: "generated-image.png" })],
    });
  });

  // regression: dd5876e157 fix(web): preserve Mermaid source when copying selected text (#16249)
  it("exports context records only after selecting the chip, not its link in Mermaid source", async () => {
    const record = {
      version: 1 as const,
      kind: "image" as const,
      contextId: ComposerContextId.make("image-1"),
      label: "shot.png",
      attachmentId: "attachment-1",
      name: "shot.png",
      mimeType: "image/png",
      sizeBytes: 1,
    };
    const link = `[shot.png](t3-context://v1/image/${record.contextId})`;
    const code = `flowchart LR\n    A --> B\n%% ${link}`;
    const source = `\`\`\`mermaid\n${code}\n\`\`\``;
    await using screen = await renderTimeline([
      message(`Before\n\n${source}\n\nAfter\n\n${link}`, {
        context: {
          version: 1,
          records: [record],
        },
        attachments: [
          {
            type: "image",
            id: record.attachmentId,
            name: record.name,
            mimeType: record.mimeType,
            sizeBytes: record.sizeBytes,
          },
        ],
      }),
    ]);
    screen.container.querySelector(".scient-mermaid-card")!.scrollIntoView({
      block: "center",
    });
    await vi.waitFor(() =>
      expect(screen.container.querySelector(".scient-mermaid-inline svg")).not.toBeNull(),
    );
    const paragraphs = [...screen.container.querySelectorAll("p")];
    const before = paragraphs.find((p) => p.textContent === "Before")!.firstChild!;
    const after = paragraphs.find((p) => p.textContent === "After")!.firstChild!;
    const chip = screen.button(/^Image attachment, shot\.png,/);
    const range = document.createRange();
    range.setStart(before, 0);
    range.setEnd(after, 5);
    const withoutChip = await copyRange(range);
    expect(withoutChip.getData("text/plain")).toBe(`Before\n\n${source}\n\nAfter`);
    expect(withoutChip.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME)).toBe("");
    expect(decodeComposerContextClipboardHtml(withoutChip.getData("text/html"))).toBeNull();
    range.setEndAfter(chip);
    const withChip = await copyRange(range);
    expect(withChip.getData("text/plain")).toBe(`Before\n\n${source}\n\nAfter\n\n!${link}`);
    expect(
      decodeComposerContextFragment(withChip.getData(COMPOSER_CONTEXT_CLIPBOARD_MIME))?.records,
    ).toEqual([record]);
    expect(decodeComposerContextClipboardHtml(withChip.getData("text/html"))?.records).toEqual([
      record,
    ]);
    const html = new DOMParser().parseFromString(withChip.getData("text/html"), "text/html");
    expect(html.body.textContent).toContain(code);
  });
});

describe("MessagesTimeline Scient messages", () => {
  it("forks from a completed assistant response", async () => {
    const onForkFromRun = vi.fn(async () => {});
    // the clicked message is the public fork boundary
    // (docs/internals/scient-fork-divergence.md, Native V2 reliability model).
    const onForkAssistantMessage = vi.fn();
    await using screen = await renderTimeline(
      [
        {
          ...message(
            "Done",
            {
              role: "assistant",
              runId: RunId.make("run-1"),
            },
            "assistant-1",
          ),
          projectedItem: v2Item("assistant_message", {
            id: "assistant-item-1",
            messageId: "assistant-1",
            text: "Done",
            streaming: false,
          }),
        } as Entry,
      ],
      // UPSTREAM.md preserves server-owned boundary resolution.
      {
        onForkFromRun,
        onForkAssistantMessage,
      },
    );
    // One Fork action, under Scient's label rather than upstream's "Fork from this response".
    expect(
      screen.container.querySelectorAll('[aria-label="Fork conversation from this response"]'),
    ).toHaveLength(1);
    expect(screen.container.querySelector('[aria-label="Fork from this response"]')).toBeNull();
    // Scient fork V2 receives the message, not a client-chosen run boundary.
    await click(screen.button("Fork conversation from this response"));
    expect(onForkAssistantMessage).toHaveBeenCalledExactlyOnceWith("assistant-1");
    expect(onForkFromRun).not.toHaveBeenCalled();
  });
});
const MESSAGE_CREATED_AT = CREATED_AT;
const buildProps = baseProps;
function buildUserTimelineEntry(text: string) {
  return {
    id: "entry-1",
    kind: "message" as const,
    createdAt: MESSAGE_CREATED_AT,
    message: {
      id: MessageId.make("message-1"),
      role: "user" as const,
      text,
      runId: null,
      createdAt: MESSAGE_CREATED_AT,
      updatedAt: MESSAGE_CREATED_AT,
      streaming: false,
    },
  };
}
function buildAssistantTimelineEntry(
  options:
    | string
    | {
        readonly id?: string;
        readonly runId?: string;
        readonly streaming?: boolean;
        readonly text?: string;
      } = {},
) {
  const {
    id = "assistant-1",
    runId = "turn-1",
    streaming = false,
    text = "Completed response",
  } = typeof options === "string"
    ? {
        text: options,
      }
    : options;
  return {
    id: `entry-${id}`,
    kind: "message" as const,
    createdAt: MESSAGE_CREATED_AT,
    message: {
      id: MessageId.make(id),
      role: "assistant" as const,
      text,
      runId: RunId.make(runId),
      createdAt: MESSAGE_CREATED_AT,
      updatedAt: MESSAGE_CREATED_AT,
      streaming,
    },
  };
}
async function renderScientMarkup(element: ReactElement) {
  await using host = await renderElement(element);
  await vi.waitFor(() => expect(host.container.textContent?.trim()).not.toBe(""));
  return host.container.innerHTML;
}
it("applies Scient BiDi to user messages while keeping HTML literal", async () => {
  const { MessagesTimeline } = await import("./MessagesTimeline");
  await using screen = await renderElement(
    <ContentDirectionScope direction="rtl">
      <MessagesTimeline
        {...buildProps()}
        timelineEntries={[
          buildUserTimelineEntry(
            [
              "הפסקה הראשונה",
              "",
              "- פריט אחד",
              "- English item",
              "",
              "שלב ראשון → שלב שני",
              "",
              "```",
              "שלום → עולם",
              "```",
              "",
              '<script>globalThis.__t3Xss = 1</script><img src="x" onerror="globalThis.__t3Xss = 2">',
            ].join("\n"),
          ),
        ]}
      />
    </ContentDirectionScope>,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-timeline-row-kind]")).not.toBeNull(),
  );
  const markup = screen.container.innerHTML;
  expect(markup).toContain('dir="rtl"');
  expect(markup).toContain("<ul");
  expect(markup).toContain("שלב ראשון ← שלב שני");
  expect(markup).toContain("שלום → עולם");
  expect(markup).toContain("&lt;script&gt;globalThis.__t3Xss = 1&lt;/script&gt;");
  expect(markup).toContain("onerror=");
  expect(markup).not.toMatch(/<script(?:\s|>)/i);
  expect(markup).not.toMatch(/<img(?:\s|>)/i);
});

it("draws website tool icons locally instead of fetching a web favicon", async () => {
  const websiteEntry = (
    id: string,
    toolIcon: {
      pageUrl: string;
      faviconUrl?: string;
    },
  ) => ({
    id: `entry-${id}`,
    kind: "work" as const,
    createdAt: "2026-03-17T19:12:28.000Z",
    entry: {
      id: `work-${id}`,
      createdAt: "2026-03-17T19:12:28.000Z",
      label: `Opened page ${id}`,
      tone: "tool" as const,
      toolIcon: {
        _tag: "website" as const,
        ...toolIcon,
      },
    },
  });
  const render = (entry: ReturnType<typeof websiteEntry>) =>
    renderScientMarkup(<MessagesTimeline {...buildProps()} timelineEntries={[entry]} />);

  // A page's /favicon.ico, a provider-supplied web favicon, and GitHub's hosted assets.
  for (const markup of [
    await render(
      websiteEntry("plain", {
        pageUrl: "https://example.org/report",
      }),
    ),
    await render(
      websiteEntry("explicit", {
        pageUrl: "https://example.org/report",
        faviconUrl: "https://cdn.example.org/icon.png",
      }),
    ),
    await render(
      websiteEntry("github", {
        pageUrl: "https://github.com/pingdotgg/t3code",
      }),
    ),
  ]) {
    expect(markup).toContain("Opened page");
    expect(markup).not.toMatch(/<img[^>]*src="(?:https?:)?\/\//u);
    expect(markup).not.toContain('rel="preload"');
  }
  // Icon bytes the provider already delivered still draw.
  expect(
    await render(
      websiteEntry("inline", {
        pageUrl: "https://example.org/report",
        faviconUrl: "data:image/png;base64,iVBORw0KGgo=",
      }),
    ),
  ).toContain('src="data:image/png;base64,iVBORw0KGgo="');
});

// regression: cf7bfd1c93 fix(web): preserve XML-like tags in user messages (#4133)
it("preserves XML-like source inside user code spans and fences", async () => {
  await using screen = await renderElement(
    <MessagesTimeline
      {...buildProps()}
      timelineEntries={[
        buildUserTimelineEntry(
          [
            'Inline `<tag attr="x">`',
            "",
            "```xml",
            '<root><child enabled="true" /></root>',
            "```",
          ].join("\n"),
        ),
      ]}
    />,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-timeline-row-kind]")).not.toBeNull(),
  );
  const markup = screen.container.innerHTML;
  expect(markup).toContain("data-inline-code");
  expect(screen.container.querySelector("code[data-inline-code]")?.textContent).toBe(
    '<tag attr="x">',
  );
  expect(screen.container.textContent).toContain('<root><child enabled="true" /></root>');
});
// regression: cf7bfd1c93 fix(web): preserve XML-like tags in user messages (#4133)
// The only timeline test that fails when the sanitizer is removed from the render pipeline.
it("sanitizes executable HTML while preserving supported assistant markup", async () => {
  await using screen = await renderElement(
    <MessagesTimeline
      {...buildProps()}
      timelineEntries={[
        buildAssistantTimelineEntry({
          text: [
            '<details open onclick="globalThis.__t3Xss = 1">',
            "<summary>Safe details</summary>",
            "<script>globalThis.__t3Xss = 2</script>",
            '<img src="x" onerror="globalThis.__t3Xss = 3">',
            '<a href="javascript:globalThis.__t3Xss = 4">Unsafe link</a>',
            "</details>",
          ].join(""),
        }),
      ]}
    />,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-timeline-row-kind]")).not.toBeNull(),
  );
  const markup = screen.container.innerHTML;
  expect(markup).toContain('data-markdown-details=""');
  expect(markup).toContain("Safe details");
  expect(markup).not.toMatch(/<script(?:\s|>)/i);
  expect(markup).not.toContain("onclick=");
  expect(markup).not.toContain("onerror=");
  expect(markup).not.toContain("javascript:");
  // Words shows a raw script as escaped text (GFM's tag filter); it never runs.
  expect(screen.container.querySelector("script")).toBeNull();
  expect((globalThis as { __t3Xss?: number }).__t3Xss).toBeUndefined();
});
// SCIENT-FORK:START — a command reads left to right in a right-to-left interface, even with a
// Hebrew file name in it.
it("keeps an agent's command left to right in a right-to-left interface", async () => {
  document.documentElement.dir = "rtl";
  using _direction = {
    [Symbol.dispose]: () => document.documentElement.removeAttribute("dir"),
  };
  const command = "ls -la && head -n 8 'שלום.md'";
  await using screen = await renderTimeline([
    work("work-1", {
      runId: RunId.make("run-1"),
      label: "Ran command",
      command,
      tone: "tool",
      itemType: "command_execution",
      toolLifecycleStatus: "completed",
    }),
  ]);
  // The finished turn folds its work; open it.
  await click(await vi.waitFor(() => screen.button(/^Worked for/)));
  const node = await vi.waitFor(() => {
    const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
    for (let next = walker.nextNode(); next; next = walker.nextNode()) {
      if (next.textContent === command) return next;
    }
    throw new Error("command not shown");
  });
  const left = (offset: number) => {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect().left;
  };
  // "ls" comes first, on the left of the quoted Hebrew name.
  expect(left(0)).toBeLessThan(left(command.indexOf("ש")));
});
// SCIENT-FORK:END

function work(id: string, entry: Record<string, unknown>): Entry {
  return {
    id,
    kind: "work",
    createdAt: CREATED_AT,
    entry: {
      id,
      createdAt: CREATED_AT,
      ...entry,
    },
  } as Entry;
}
