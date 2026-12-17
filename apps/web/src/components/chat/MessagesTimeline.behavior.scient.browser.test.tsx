import { EnvironmentId, MessageId, RunId } from "@t3tools/contracts";

import type { LegendListRef } from "@legendapp/list/react";
import { createRef, type ComponentProps, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render } from "../../../test/render";
import { MessagesTimeline } from "./MessagesTimeline";

const environmentQuery = vi.hoisted(() => ({
  error: "Pull request not found",
  data: null as unknown,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: environmentQuery.data,
    dataUpdatedAt: 0,
    error: environmentQuery.error,
    failure: null,
    isPending: false,
    isSuccess: false,
    refresh: () => {},
  })) as never,
}));

// Inspect configuration while retaining LegendList's actual browser layout and effects.
vi.mock(import("@legendapp/list/react"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    LegendList: ((props: ComponentProps<typeof actual.LegendList>) => {
      const visible = props.maintainVisibleContentPosition;
      return (
        <div
          data-scient-list-probe="true"
          style={{
            display: "contents",
          }}
          data-anchor-index={props.anchoredEndSpace?.anchorIndex}
          data-anchor-offset={props.anchoredEndSpace?.anchorOffset}
          data-anchor-max-size={props.anchoredEndSpace?.anchorMaxSize}
          data-content-inset-end={props.contentInsetEndAdjustment}
          data-maintain-scroll-at-end={props.maintainScrollAtEnd ? "enabled" : undefined}
          data-maintain-visible-content-position={
            typeof visible === "object" ? "object" : String(visible)
          }
          data-maintain-visible-content-position-size={
            typeof visible === "object" ? visible.size : undefined
          }
          data-maintain-visible-content-position-data={
            typeof visible === "object" ? visible.data : undefined
          }
        >
          <actual.LegendList {...props} />
        </div>
      );
    }) as typeof actual.LegendList,
  };
});
const liveThreadTitles = new Map<string, string>();
vi.mock(import("../../state/entities"), async (original) => {
  const entities = await original();
  return {
    ...entities,
    useQuietThreadShell: (ref: Parameters<typeof entities.useQuietThreadShell>[0]) => {
      const shell = entities.useQuietThreadShell(ref);
      const title = ref ? liveThreadTitles.get(ref.threadId) : undefined;
      return title === undefined
        ? shell
        : ({
            title,
            archivedAt: null,
            deletedAt: null,
          } as unknown as typeof shell);
    },
  };
});
const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const CREATED_AT = "2026-03-17T19:12:28.000Z";

// SCIENT-FORK:START — browser image fixtures must decode, unlike static-renderer placeholders.

// SCIENT-FORK:END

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

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

it("opens an interrupted run's work, and closes it when a newer run starts", async () => {
  const runId = RunId.make("run-stopped");
  const nextRunId = RunId.make("run-next");
  const message = (id: string, role: "user" | "assistant", text: string, run = runId) =>
    ({
      id,
      kind: "message",
      createdAt: CREATED_AT,
      message: {
        id: MessageId.make(id),
        role,
        text,
        runId: run,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT,
        streaming: false,
      },
    }) as Entry;
  const entries = [
    message("ask", "user", "Check the data."),
    message("progress", "assistant", "Reading the files first."),
    work("step", { label: "Read data.csv", tone: "tool", runId }),
    message("answer", "assistant", "Two rows are missing."),
  ];
  const props = baseProps();
  const run = (id: RunId, status: "running" | "interrupted") => ({
    isWorking: status === "running",
    runningRunId: status === "running" ? id : null,
    latestRun: {
      runId: id,
      status,
      startedAt: CREATED_AT,
      completedAt: status === "running" ? null : CREATED_AT,
    },
  });
  const timeline = (state: ReturnType<typeof run>, shown = entries) => (
    <MessagesTimeline {...props} {...state} timelineEntries={shown} />
  );
  await using screen = await renderElement(timeline(run(runId, "running")));
  const fold = () =>
    screen.container
      .querySelector(`[data-timeline-row-id="turn-fold:${runId}"] [aria-expanded]`)
      ?.getAttribute("aria-expanded");

  await screen.rerender(timeline(run(runId, "interrupted")));
  await vi.waitFor(() => expect(fold()).toBe("true"));

  const next = message("ask-next", "user", "Fix them.", nextRunId);
  await screen.rerender(timeline(run(nextRunId, "running"), [...entries, next]));
  await vi.waitFor(() => expect(fold()).toBe("false"));
});

describe("MessagesTimeline work rows", () => {
  // regression: da7c4f234d test(web): chat markdown and timeline tests run in a real browser (#20905)
  it.each([
    [
      "**Viewing image first** with *care*, ~~old~~ `code` and [context](https://example.com)",
      "Viewing image first with care, old code and context",
      1,
    ],
    ["first paragraph\n\nsecond paragraph", "first paragraph second paragraph", 0],
    ["- first\n- second", "first second", 0],
  ] as const)(
    "shows plain text for a V2 reasoning preview: %s",
    async (markdown, expected, strongCount) => {
      await using screen = await renderTimeline([
        work("reasoning-preview", {
          label: markdown,
          detail: markdown,
          tone: "thinking",
          itemType: "reasoning",
          toolLifecycleStatus: "completed",
        }),
      ]);
      const row = () =>
        screen.container.querySelector<HTMLElement>("[role=button][aria-expanded]")!;
      const preview = () => row().textContent!.replace(/\s+/g, " ");
      expect(preview()).toContain(expected);
      expect(screen.container.querySelectorAll("strong")).toHaveLength(0);
      await click(row());
      expect(screen.container.querySelectorAll("strong")).toHaveLength(strongCount);
      expect(screen.container.querySelectorAll("[data-scient-reasoning-trace]")).toHaveLength(1);
      await click(row());
      expect(preview()).toContain(expected);
      await vi.waitFor(() => expect(screen.container.querySelectorAll("strong")).toHaveLength(0));
    },
  );
});

// SCIENT-FORK:START - fork, attachment, direction, and activity policy in the real browser timeline.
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

// regression: da7c4f234d test(web): chat markdown and timeline tests run in a real browser (#20905)
it("renders unknown attachment types as inert rows instead of crashing", async () => {
  const entry = {
    ...buildUserTimelineEntry("Play the recording."),
    message: {
      ...buildUserTimelineEntry("Play the recording.").message,
      attachments: [
        {
          // A newer server can introduce attachment types this build does
          // not know. They ride the open contract member.
          type: "recording",
          id: "attachment-voice-memo",
          name: "voice-memo.ogg",
          mimeType: "audio/ogg",
          sizeBytes: 42,
        },
      ],
    },
  };
  await using screen = await renderElement(
    <MessagesTimeline {...buildProps()} timelineEntries={[entry]} />,
  );
  await vi.waitFor(() =>
    expect(screen.container.querySelector("[data-timeline-row-kind]")).not.toBeNull(),
  );
  const markup = screen.container.innerHTML;
  expect(markup).toContain("voice-memo.ogg");
  expect(markup).not.toContain('aria-label="Download voice-memo.ogg"');
  expect(markup).not.toContain('alt="voice-memo.ogg"');
  expect(markup).not.toContain("<a href=");
});

// SCIENT-FORK:END

// SCIENT-FORK:START — first-message framing and snapshot metadata survive actual image decoding.

// SCIENT-FORK:END

// SCIENT-FORK:START — disclosure preserves reader ownership after restoration (UPSTREAM.md).

// SCIENT-FORK:END

// SCIENT-FORK:START — attachment chips compose with upstream's nested work disclosures.

// SCIENT-FORK:END
