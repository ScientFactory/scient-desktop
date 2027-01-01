// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- Playwright callbacks run outside the Effect runtime.

import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  PREVIEW_AUTOMATION_MAX_TIMEOUT_STEP_CHARS,
  PREVIEW_AUTOMATION_MAX_TIMEOUT_STEPS,
  type PreviewAutomationClickInput,
  type PreviewAutomationConsoleEntry,
  type PreviewAutomationDragInput,
  type PreviewAutomationEvaluateInput,
  type PreviewAutomationHoverInput,
  type PreviewAutomationNetworkEntry,
  type PreviewAutomationPressInput,
  type PreviewAutomationScrollInput,
  type PreviewAutomationScrollResult,
  type PreviewAutomationSelectInput,
  type PreviewAutomationSelectResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotInput,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationSnapshotPixels,
  type PreviewAutomationSnapshotStage,
  type PreviewAutomationTypeInput,
  type PreviewAutomationUploadInput,
  type PreviewAutomationWaitForInput,
} from "@t3tools/contracts/previewAutomation";

import * as Schema from "effect/Schema";
import type {
  CDPSession,
  ConsoleMessage,
  // SCIENT-FORK
  ElementHandle,
  Frame,
  Locator,
  Page,
  Request,
} from "playwright-core";
import * as NodeCrypto from "node:crypto";
import * as NodeUtil from "node:util";
import { BrowserControlInterrupted, BrowserWaitTimeout } from "./SessionControl.ts";
import { rawAsset } from "../rawAsset.ts";
import type { BrowserRecordingFrameRate } from "@t3tools/contracts/preview";
import * as Function from "effect/Function";
// SCIENT-FORK
import {
  CheckTime,
  HeldTarget,
  recordTargets,
  TargetChanged,
} from "../scient/browser/TargetIdentity.ts";
// SCIENT-FORK
import {
  collapsedSections,
  focusSnapshot,
  isCramped,
  selectSnapshotTree,
  treeBudget,
} from "../scient/browser/SnapshotFocus.ts";

const isBrowserControlInterrupted = Schema.is(BrowserControlInterrupted);

const MAX_VISIBLE_TEXT_LENGTH = 20_000;
const MAX_SCREENSHOT_WIDTH = 1280;
// Two attempts must fit in a snapshot's 10-second deadline.
const SCREENSHOT_TIMEOUT_MS = 3_000;
// Bound isolated-world JPEG shrinking so a JS dialog or busy page falls back instead of dropping stills.
const SHRINK_STILL_TIMEOUT_MS = 500;
const WAIT_POLL_MS = 100;
const FRAME_TEXT_PROBE_MS = 500;
export const DIAGNOSTIC_BUFFER_LIMIT = 200;

export class ServerBrowserOperationError extends Schema.TaggedError<ServerBrowserOperationError>()(
  "ServerBrowserOperationError",
  {
    tag: Schema.String,
    message: Schema.String,
    detail: Schema.optional(Schema.Unknown),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const isServerBrowserOperationError = Schema.is(ServerBrowserOperationError);

export const toOperationError = (
  cause: unknown,
  timeoutMs?: number,
): ServerBrowserOperationError => {
  if (isBrowserControlInterrupted(cause))
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationControlInterruptedError",
      message: cause.message,
      detail: cause.reason,
    });
  if (isServerBrowserOperationError(cause)) return cause;
  const message = cause instanceof Error ? cause.message : String(cause);
  const firstLine = message.split("\n")[0] ?? message;
  if (cause instanceof Error && cause.name === "TimeoutError") {
    // SCIENT-FORK:START — Report where the action waited, not only its last line. Scient's own
    // (Playwright's are no DOMException) says the work never started, so a retry repeats nothing.
    const steps = timeoutSteps(cause);
    const notStarted = cause instanceof DOMException;
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: withActionabilityReason(firstLine, cause),
      detail:
        timeoutMs === undefined && steps.length === 0 && !notStarted
          ? undefined
          : {
              ...(notStarted ? { reason: firstLine } : {}),
              ...(cause instanceof BrowserWaitTimeout ? { waitStage: cause.waitStage } : {}),
              ...(timeoutMs === undefined ? {} : { timeoutMs }),
              ...(steps.length === 0 ? {} : { steps }),
            },
    });
    // SCIENT-FORK:END
  }
  // SCIENT-FORK:START — Say how to recover. A drag may have pressed its source by then.
  const ambiguous = /strict mode violation: (.*) resolved to (\d+) elements/.exec(message);
  if (ambiguous)
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `${ambiguous[1]} matches ${ambiguous[2]} elements. Use aria-ref=<ref> from a preview_snapshot, or a selector only one of them matches.`,
      detail: { failureClass: "target_ambiguous" },
    });
  // SCIENT-FORK:END
  // SCIENT-FORK:START — Every way Playwright and the page refuse to read a target.
  if (
    /while parsing (?:css )?selector|Unknown engine|Unexpected token|is not a valid (?:selector|XPath expression)|Unknown attribute "|Invalid regular expression/i.test(
      // A target can hold a line break; the page's own text only follows in the call log.
      message.split("\nCall log:")[0]!,
    )
  ) {
    // SCIENT-FORK:END
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationInvalidSelectorError",
      message: firstLine,
    });
  }
  if (/not an <input>|not editable|not an editable/i.test(message)) {
    return new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: firstLine,
    });
  }
  return new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: firstLine,
  });
};

/** Playwright puts why an element was not actionable in its call log, below the first line. */
const withActionabilityReason = (message: string, cause: Error) => {
  // Call logs can include page text, markup and URLs. Only pass through known wait states.
  const lines = NodeUtil.stripVTControlCharacters(cause.message).split("\n");
  for (const entry of lines.reverse()) {
    const line = entry.trim().replace(/^(?:-|\d+ ×) /, "");
    if (line.endsWith(" intercepts pointer events")) {
      return `${message} Playwright last saw: another element intercepts pointer events.`;
    }
    if (
      /^element is (?:not (?:visible|enabled|stable|editable)|outside of the viewport)$/.test(
        line,
      ) ||
      line === "waiting for scheduled navigations to finish" ||
      line === "element was detached from the DOM, retrying"
    ) {
      return `${message} Playwright last saw: ${line}.`;
    }
    if (line.startsWith("locator resolved to ")) break;
    if (line.startsWith("waiting for locator(")) {
      return `${message} Playwright was waiting for the locator to match.`;
    }
  }
  return message;
};

// SCIENT-FORK:START — Playwright's call log, last lines first kept, so a timeout names the step it hung on.
/**
 * The last lines of the call log Playwright appends to a timeout, each cut short. Element
 * previews in it can quote a `data:` URL, which is reduced to its media type as elsewhere.
 */
const timeoutSteps = (cause: Error): ReadonlyArray<string> => {
  const lines = NodeUtil.stripVTControlCharacters(cause.message).split("\n");
  const start = lines.findIndex((line) => line.trim() === "Call log:");
  if (start === -1) return [];
  return lines
    .slice(start + 1)
    .map((line) => line.trim().replace(/^- ?/, "").trim())
    .filter((line) => line !== "")
    .slice(-PREVIEW_AUTOMATION_MAX_TIMEOUT_STEPS)
    .map((line) => {
      const step = line.replace(/(?<![a-z\d])data:[^\s"'<>]*/gi, withoutDataPayload);
      return step.length > PREVIEW_AUTOMATION_MAX_TIMEOUT_STEP_CHARS
        ? `${step.slice(0, PREVIEW_AUTOMATION_MAX_TIMEOUT_STEP_CHARS - 1).replace(/[\uD800-\uDBFF]$/, "")}…`
        : step;
    });
};
// SCIENT-FORK:END

const DEFAULT_TIMEOUT_MS = 15_000;
const TARGET_COUNT_MS = 250;

interface PageRefs {
  generation: string;
  readonly refs: Map<string, string>;
  // SCIENT-FORK:START
  /** Moves when a takeover, a newer snapshot or the page's own navigation ends a read under way. */
  revision: number;
  /** Counts the frames that navigated or left, and keeps each one's latest count. */
  frameChanges: number;
  readonly changedFrames: WeakMap<Frame, number>;
  /** Told when the page opens a dialog, which blocks every read until it is answered. */
  readonly onDialog: Set<() => void>;
  // SCIENT-FORK:END
}
const pageRefs = new WeakMap<Page, PageRefs>();
// A compact runtime namespace prevents old refs from aliasing after a server restart.
const refNamespace = NodeCrypto.randomUUID().slice(0, 8);
let snapshotSequence = 0;
const nextRefGeneration = () => `${refNamespace}-${(++snapshotSequence).toString(36)}`;

/** A takeover revokes previously issued refs even when the document stays unchanged. */
export const invalidateRefs = (page: Page) => {
  const state = pageRefs.get(page);
  if (state) {
    // SCIENT-FORK:START
    state.revision += 1;
    revokeRefs(state);
  }
};

const revokeRefs = (state: PageRefs) => {
  state.generation = nextRefGeneration();
  state.refs.clear();
  // SCIENT-FORK:END
};

const refsFor = (page: Page) => {
  let state = pageRefs.get(page);
  if (!state) {
    // SCIENT-FORK:START — Track changed frames during a read. An unrelated frame
    // starting or leaving must not revoke the main document's controls.
    const created: PageRefs = {
      generation: nextRefGeneration(),
      refs: new Map<string, string>(),
      revision: 0,
      frameChanges: 0,
      changedFrames: new WeakMap(),
      onDialog: new Set(),
    };
    state = created;
    pageRefs.set(page, created);
    const frameChanged = (frame: Frame) => {
      created.changedFrames.set(frame, ++created.frameChanges);
      created.generation = nextRefGeneration();
      // Native refs distinguish framed controls but do not identify their owning Frame here.
      for (const [ref, nativeRef] of created.refs)
        if (nativeRef.startsWith("f")) created.refs.delete(ref);
    };
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return frameChanged(frame);
      // Even a same-address history entry can select another record.
      invalidateRefs(page);
    });
    page.on("framedetached", frameChanged);
    page.on("dialog", () => {
      for (const opened of created.onDialog) opened();
    });
  }
  return state;
};
// SCIENT-FORK:END

// SCIENT-FORK:START — Requests a page awaits the whole answer to, which may yet bring a target.
const unanswered = new WeakMap<Page, Set<Request>>();
/** Called as a tab is attached, so the page's first requests count. `cdp` has its Page domain on. */
export const watchPage = (page: Page, cdp: CDPSession) => {
  const requests = new Set<Request>();
  unanswered.set(page, requests);
  page.on("request", (request) => requests.add(request));
  page.on("requestfinished", (request) => requests.delete(request));
  page.on("requestfailed", (request) => requests.delete(request));
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (frame.parentId) return;
    // A new document abandons what the last one awaited, and nothing reports those requests.
    requests.clear();
    // Reloaded, it has the same address and none of the same controls.
    invalidateRefs(page);
  });
};
/** An event stream stays open for as long as the page does, so it is not waited for. */
const isFetching = (page: Page) =>
  [...(unanswered.get(page) ?? [])].some((request) => request.resourceType() !== "eventsource");
// SCIENT-FORK:END

// SCIENT-FORK:START
const staleRef = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationInvalidSelectorError",
    message:
      "This element ref is stale or belongs to another tab. Take a fresh snapshot and use its locator.",
    detail: { staleRef: true },
  });
const isRef = (selector: string | undefined) => /^\s*aria-ref\s*=/.test(selector ?? "");
/** How long the page may take to put back an element it took out. */
const REF_RETURN_MS = 500;
/** A ref names one element, so once the page has dropped it no longer wait finds it. */
const requireRefShown = async (locator: Locator) => {
  const gone = await locator
    .waitFor({ state: "attached", timeout: REF_RETURN_MS })
    .then(() => false, isTimeout);
  if (gone) throw staleRef();
};
// SCIENT-FORK:END

const targetLocator = (
  page: Page,
  input: { readonly locator?: string | undefined; readonly selector?: string | undefined },
): Locator | null => {
  const selector = input.locator ?? input.selector;
  if (selector === undefined) return null;
  const engines = selector.replace(
    /\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    " ",
  );
  if (/(?:^|>>)\s*\*?aria-ref\s*=/.test(engines)) {
    const ref = /^\s*aria-ref\s*=\s*(\S+)\s*$/.exec(selector)?.[1];
    const nativeRef = ref === undefined ? undefined : pageRefs.get(page)?.refs.get(ref);
    // SCIENT-FORK
    if (nativeRef === undefined) throw staleRef();
    return page.locator(`aria-ref=${nativeRef}`);
  }
  // Playwright's strict locators reject ambiguous controls rather than acting on row one.
  return page.locator(selector);
};

export type PointerReporter = (
  point: { readonly x: number; readonly y: number },
  phase: "move" | "click",
) => Promise<void>;

// Locator.scrollIntoViewIfNeeded resolves its node once and fails when the page replaces it; the
// input actions after it re-resolve, so the scroll does too, within the same timeout.
const DETACHED = /^locator\.scrollIntoViewIfNeeded: Element is not attached to the DOM(?:\n|$)/;

const scrollIntoView = async (locator: Locator, timeout: number) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await locator.scrollIntoViewIfNeeded({ timeout: Math.max(1, deadline - Date.now()) });
    } catch (cause) {
      if (!(cause instanceof Error && DETACHED.test(cause.message)) || Date.now() >= deadline) {
        throw cause;
      }
    }
  }
};

const targetPoint = async (
  page: Page,
  locator: Locator | null,
  input: { readonly x?: number | undefined; readonly y?: number | undefined },
  timeout: () => number,
) => {
  if (locator === null) return { x: input.x ?? 0, y: input.y ?? 0 };
  await scrollIntoView(locator, timeout());
  const box = await locator.boundingBox({ timeout: timeout() });
  if (box) return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const viewport = page.viewportSize();
  return { x: (viewport?.width ?? 0) / 2, y: (viewport?.height ?? 0) / 2 };
};

/** Finding a locator's point costs a scroll and a box read, which the input action then repeats. */
const pointAt = async (
  pointer: PointerReporter | undefined,
  phase: "move" | "click",
  ...target: Parameters<typeof targetPoint>
) => {
  if (pointer) await pointer(await targetPoint(...target), phase);
};

const SNAPSHOT_SCRIPT = rawAsset("preview/snapshot.raw.js");
const RESOURCE_TIMINGS_SCRIPT = `[...performance.getEntriesByType("navigation"), ...performance.getEntriesByType("resource")].map(
  (timing) => ({
    url: timing.name,
    initiator: timing.initiatorType,
    status: timing.responseStatus,
    endedAt: performance.timeOrigin + timing.startTime + timing.duration,
  }),
)`;

const MASKED_VALUE = "••••••••";

/**
 * A `data:` URL carries its content, which can be a whole file, and URLs and diagnostics
 * reach tool results and provider logs. Keeps only the media type: the payload can hold any
 * character and parameters are page-chosen too.
 */
export const withoutDataPayload = (url: string) => {
  // Read the scheme as a browser would: it ignores leading controls and spaces, and tabs and
  // newlines anywhere. A snapshot's YAML value may be quoted and escaped; an escape that isn't a
  // tab or newline still decodes to something that can't start a scheme.
  const value = url
    .replace(/^["']/, "")
    .replace(/\\(x[\da-f]{2}|u[\da-f]{4}|.)/gi, (_escape, code: string) =>
      code.length > 1
        ? String.fromCharCode(Number.parseInt(code.slice(1), 16))
        : ({ t: "\t", n: "\n", r: "\r", '"': '"', "\\": "\\" }[code] ?? "\u0001"),
    )
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\u0000-\u0020]+/, "");
  const parsed = /^data:([^,;]*)/i.exec(value);
  if (!parsed) return url;
  const type = parsed[1]!.trim();
  const mediaType = /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(type) ? type : "";
  return `data:${mediaType},…`;
};

/**
 * Chromium's own console messages, which carry no arguments, quote `data:` URLs whole, as in a
 * blocked navigation or a CSP violation. Everything after the first one goes, since Chromium
 * accepts any type and a payload can hold any character. What a page logs itself is its own
 * text, like anything else it shows, so it stays.
 */
export const consoleText = (message: ConsoleMessage) =>
  message.args().length > 0
    ? message.text()
    : message.text().replace(/(?<![a-z\d])data:[^,;]*[,;][\s\S]*/i, withoutDataPayload);

// Split on LF alone: a value keeps any U+2028 that a multiline regex would treat as a line end.
const withoutTreeDataPayloads = (tree: string) =>
  tree
    .split("\n")
    .map((line) => {
      const url = /^(\s*- \/url: )(.*)$/s.exec(line);
      return url ? url[1] + withoutDataPayload(url[2]!) : line;
    })
    .join("\n");

// The broker waits 15s for the host; a snapshot, retry included, answers well before.
const SNAPSHOT_TIMEOUT_MS = 10_000;
const FRAME_ANSWER_MS = 1_000;
const CATCH_UP_FRAMES = 30;
const CATCH_UP_LIMIT_MS = 2_000;

// Include password and CSS-masked text in open shadow roots, normalized like accessible text.
const DOTTED_SCRIPT = rawAsset("preview/maskedText.raw.js");

const pageChanged = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: "The page changed while capturing its snapshot. Take another snapshot.",
    // SCIENT-FORK: a fixed reason analytics keep.
    detail: { failureClass: "snapshot_page_changed" },
  });
// SCIENT-FORK:START
const snapshotFailure = (cause: unknown) =>
  isServerBrowserOperationError(cause)
    ? (cause.detail as { failureClass?: unknown } | undefined)?.failureClass
    : undefined;
/** What Chromium and Playwright answer once the document a read was about is gone. */
const DOCUMENT_GONE =
  /Execution context was destroyed|Cannot find context with specified id|No frame (?:for|with) given id|Inspected target navigated|[Ff]rame (?:was|got) detached/;
// SCIENT-FORK:END

type SnapshotStage = typeof PreviewAutomationSnapshotStage.Type;

/**
 * Running stages are counted, since a retry can overlap the previous attempt's unanswered
 * screenshot. A stage whose own timeout fired has stopped running but is still the cause.
 */
interface SnapshotStages {
  // SCIENT-FORK: A queued read has only the time left on its caller's clock.
  readonly timeoutMs: number;
  closed: boolean;
  readonly running: Map<SnapshotStage, number>;
  readonly timedOut: Set<SnapshotStage>;
}

const snapshotTimedOut = (stages: SnapshotStages) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `Snapshot capture timed out after ${stages.timeoutMs}ms. Try the snapshot again.`,
    detail: {
      timeoutMs: stages.timeoutMs,
      pendingStages: [...new Set([...stages.timedOut, ...stages.running.keys()])],
    },
  });

const frameUnanswered = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `A frame on the page didn't answer within ${FRAME_ANSWER_MS}ms, so its content couldn't be checked for hidden values. Try the snapshot again.`,
    detail: {
      timeoutMs: FRAME_ANSWER_MS,
      pendingStages: ["frames"],
      failureClass: "snapshot_frame_unanswered",
    },
  });

const isTimeout = (cause: unknown) => cause instanceof Error && cause.name === "TimeoutError";

const VALUE_TOO_LONG = "A password field holds a value too long to hide, so no snapshot was taken.";

/** Reuse one CDP session per out-of-process frame across snapshots. */
const frameSessions = new WeakMap<Frame, Promise<CDPSession>>();

/** Returns undefined on failure or frame timeout. */
const answered = <A>(promise: Promise<A>, limitMs = FRAME_ANSWER_MS) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), limitMs);
  });
  return Promise.race([promise.catch(() => undefined), late]).finally(() => clearTimeout(timer));
};

/**
 * What the page requested before Playwright listened, which CDP does not replay: its resource
 * timings minus the `recorded` requests. A request under way at that moment appears once it ends.
 */
export const earlierRequests = async (
  page: Page,
  recorded: ReadonlyArray<PreviewAutomationNetworkEntry>,
): Promise<ReadonlyArray<PreviewAutomationNetworkEntry> | undefined> => {
  const timings = await answered(
    page.evaluate(RESOURCE_TIMINGS_SCRIPT) as Promise<
      ReadonlyArray<{ url: string; initiator: string; status: number; endedAt: number }>
    >,
  );
  const messages = timings && (await answered(page.consoleMessages({ filter: "all" })));
  if (!messages) return undefined;
  const withoutHash = (url: string) => url.replace(/#.*/s, "");
  const seen = new Map<string, number>();
  for (const { url } of recorded) seen.set(withoutHash(url), (seen.get(withoutHash(url)) ?? 0) + 1);
  // A timing hides why a request failed and the status of a cross-origin one; Chromium logs both.
  const failures = new Map<string, { status: number | null; errorText?: string }>();
  for (const message of messages) {
    const [, errorText, status] =
      /^Failed to load resource: (?:(net::\w+)|the server responded with a status of (\d+))/.exec(
        message.text(),
      ) ?? [];
    const url = withoutHash(message.location().url);
    if (errorText) failures.set(url, { status: null, errorText });
    else if (status) failures.set(url, { status: Number(status) });
  }
  const earlier: Array<PreviewAutomationNetworkEntry> = [];
  // Newest first, so the recorded requests for a URL stand for its latest timings.
  for (const { url, initiator, status, endedAt } of timings.toReversed()) {
    if (!/^https?:/.test(url)) continue;
    const key = withoutHash(url);
    const count = seen.get(key) ?? 0;
    if (count > 0) {
      seen.set(key, count - 1);
      continue;
    }
    const failure = status === 0 ? failures.get(key) : undefined;
    earlier.push({
      url,
      // A timing does not tell the method of a request a script made.
      method: /^(?:fetch|xmlhttprequest|beacon)$/.test(initiator) ? "unknown" : "GET",
      status: failure?.status ?? (status || null),
      failed: failure?.errorText !== undefined,
      ...(failure?.errorText === undefined ? {} : { errorText: failure.errorText }),
      timestamp: new Date(endedAt).toISOString(),
    });
  }
  return earlier.reverse();
};

/**
 * Isolated worlds prevent spoofing; desktop out-of-process frames use page worlds. A page that is
 * gone fails.
 */
// SCIENT-FORK: Frames come and go on many pages, so one that couldn't be read is named instead of
// failing the read, for the snapshot to check that it shows nothing of it.
const openReaders = async (page: Page, cdp: CDPSession) => {
  const frames = page.frames();
  const owners = new Map<Frame, CDPSession | null | undefined>(
    await Promise.all(
      frames.map(async (frame) => {
        if (frame === page.mainFrame()) return [frame, cdp] as const;
        const session = frameSessions.get(frame) ?? page.context().newCDPSession(frame);
        frameSessions.set(frame, session);
        try {
          return [frame, await session] as const;
        } catch (cause) {
          frameSessions.delete(frame);
          // CdpRelay supports only the page; other refusals fall back to the parent session, failing if the frame is absent.
          const desktop = String(cause).includes("Only this preview tab's page can be attached");
          return [frame, desktop ? null : undefined] as const;
        }
      }),
    ),
  );
  const ownerOf = (frame: Frame): CDPSession | null => {
    const owner = owners.get(frame);
    if (owner !== undefined) return owner;
    const parent = frame.parentFrame();
    return parent ? ownerOf(parent) : null;
  };
  const sessionReader = (frame: Frame, session: CDPSession) => {
    const owned = frames.filter((each) => ownerOf(each) === session);
    const open = async () => {
      const { frameTree } = await session.send("Page.getFrameTree");
      const ids = (node: typeof frameTree): Array<string> => [
        node.frame.id,
        ...(node.childFrames ?? []).flatMap(ids),
      ];
      // SCIENT-FORK:START
      // A frame Playwright knows but this session doesn't would go unread.
      const missing = ids(frameTree).length < owned.length;
      const worlds = await Promise.all(
        ids(frameTree).map((frameId, i) =>
          session.send("Page.createIsolatedWorld", { frameId, worldName: "t3-preview" }).then(
            (world) => world.executionContextId,
            (cause: unknown) => (i === 0 ? Promise.reject(cause) : undefined),
          ),
        ),
      );
      return { worlds, missing };
      // SCIENT-FORK:END
    };
    let contexts: ReturnType<typeof open> | undefined;
    const read = async () => {
      // SCIENT-FORK:START
      const values = (contexts ??= open()).then(
        async ({ worlds, missing }): Promise<FrameValues> => {
          const byFrame = await Promise.all(
            worlds.map(async (contextId, i) => {
              if (contextId === undefined) return undefined;
              try {
                const { result, exceptionDetails } = await session.send("Runtime.evaluate", {
                  contextId,
                  expression: DOTTED_SCRIPT,
                  returnByValue: true,
                });
                if (exceptionDetails) throw pageChanged();
                return result.value as Array<string>;
              } catch (cause) {
                if (i === 0) throw cause;
                return undefined;
              }
            }),
          );
          // Which of its frames went unread can't be told, so none of them counts as read.
          return { byFrame, childrenUnread: missing || byFrame.includes(undefined) };
        },
      );
      // SCIENT-FORK:END
      try {
        return await values;
      } catch (cause) {
        // The frame may have moved to another process; the next snapshot opens a new session.
        if (session !== cdp) {
          frameSessions.delete(frame);
          void session.detach().catch(Function.constVoid);
        }
        throw cause;
      }
    };
    // SCIENT-FORK
    return { frame, frames: owned, read };
  };
  const readers = [
    sessionReader(page.mainFrame(), cdp),
    ...frames.flatMap((frame) => {
      const owner = owners.get(frame);
      if (owner) return owner === cdp ? [] : [sessionReader(frame, owner)];
      // SCIENT-FORK
      const own = async (): Promise<FrameValues> => ({
        byFrame: [(await frame.evaluate(DOTTED_SCRIPT)) as Array<string>],
        childrenUnread: false,
      });
      return ownerOf(frame) === null ? [{ frame, frames: [frame], read: own }] : [];
    }),
  ];
  return {
    // SCIENT-FORK:START
    read: (before?: ReadonlyArray<FrameValues | undefined>) =>
      Promise.all(
        readers.map((reader, i) => {
          if (i === 0) return reader.read();
          return before && !before[i] ? undefined : answered(reader.read());
        }),
      ),
    /** The frames whose hidden values were not read both `before` and `after`. */
    unread: (
      before: ReadonlyArray<FrameValues | undefined>,
      after: ReadonlyArray<FrameValues | undefined>,
    ) => {
      const changed = page.frames().filter((frame) => !frames.includes(frame));
      const silent: Array<Frame> = [];
      for (const [i, reader] of readers.entries()) {
        if (!after[i]) silent.push(...reader.frames);
        else if (after[i].childrenUnread || before[i]?.childrenUnread)
          changed.push(...reader.frames.filter((frame) => frame !== reader.frame));
      }
      return { changed, silent };
    },
    // SCIENT-FORK:END
  };
};

// SCIENT-FORK:START
/** The hidden values of each frame one session reads, `undefined` for a frame that is gone. */
interface FrameValues {
  readonly byFrame: ReadonlyArray<ReadonlyArray<string> | undefined>;
  readonly childrenUnread: boolean;
}

/** Whether a frame read both times held other values the second time. */
const valuesDiffer = (before: FrameValues | undefined, after: FrameValues | undefined) =>
  after?.byFrame.some((values, i) => {
    const earlier = before?.byFrame[i];
    return values && earlier && JSON.stringify(values) !== JSON.stringify(earlier);
  }) === true;

/**
 * Reads an iframe the tree names. It is looked up once and fails the read if the page removed it,
 * since waiting can't bring it back.
 */
const withIframe = async <A>(
  page: Page,
  ref: string,
  use: (iframe: ElementHandle) => Promise<A>,
): Promise<NonNullable<A>> => {
  const used = await answered(
    (async () => {
      const found = await page.locator(`aria-ref=${ref}`).elementHandles();
      try {
        return found[0] && (await use(found[0]));
      } finally {
        for (const each of found) void each.dispose().catch(Function.constVoid);
      }
    })(),
    2_000,
  );
  if (!used) throw pageChanged();
  return used;
};

/** The frames whose content a tree shows. */
const framesShown = async (page: Page, tree: string) => {
  const filled = tree.matchAll(/^\s*- iframe (?:\[active\] )?\[ref=(\S+?)\].*:$/gm);
  return new Set(
    await Promise.all(
      Array.from(filled, ([, ref]) => withIframe(page, ref!, (iframe) => iframe.contentFrame())),
    ),
  );
};

/** Whether a document has content to read, is still waiting for it, or never will have any. */
const DOCUMENT_STATE = `document.querySelector("body,frameset")
  ? "ready" : document.readyState === "complete" ? "none" : "waiting"`;
/** How long the tree waits for a document or a frame that may never come. */
const SLOW_LOAD_MS = 3_000;

/**
 * The page's tree. Playwright waits as long as it is allowed for a page's first content and for
 * each frame, which may never come, so those get a part of the snapshot's time and not all of it.
 * A page with nothing to show yet has an empty tree, and the snapshot says it is loading.
 */
const readTree = async (page: Page, deadline: number, framesWaiting: () => boolean) => {
  const state = () => answered(page.evaluate(DOCUMENT_STATE) as Promise<string>);
  // Leaves time for the second read.
  const left = () => Math.max(1, deadline - Date.now() - 2_000);
  const tree = (timeout: number) => page.ariaSnapshot({ mode: "ai", boxes: true, timeout });
  const now = await state();
  if (now === "none") return "";
  if (now !== "waiting" && !framesWaiting()) return tree(left());
  try {
    return await tree(Math.min(SLOW_LOAD_MS, left()));
  } catch (cause) {
    if (!isTimeout(cause)) throw cause;
    const later = await state();
    if (later === "waiting" || later === "none") return "";
    // The page itself was slow to answer, not what it waits for.
    return tree(left());
  }
};
// SCIENT-FORK:END

/** Short values need word boundaries to avoid masking unrelated text. */
const dottedPattern = (values: ReadonlyArray<string>) => {
  const sources = values
    .flatMap((value) => {
      const json = JSON.stringify(value).slice(1, -1);
      // Playwright writes control characters like JSON does, with \xNN for the unnamed ones.
      const quoted = value.replace(/[\\"\p{Cc}]/gu, (char) =>
        '\\"\b\f\n\r\t'.includes(char)
          ? JSON.stringify(char).slice(1, -1)
          : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
      );
      const forms = [value, json, quoted].flatMap((form) => [form, form.replaceAll("'", "''")]);
      return [...new Set(forms)].map((form) => ({ form, word: value.length < 4 }));
    })
    // Longest first, so a form inside another never leaves the rest showing.
    .toSorted((a, b) => b.form.length - a.form.length)
    .map(({ form, word }) => {
      const literal = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return word ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal;
    });
  if (sources.length === 0) return undefined;
  const pattern = new RegExp(sources.join("|"), "gu");
  try {
    // Force regex compilation for one-byte and two-byte strings now; size errors name every value.
    pattern.test("");
    pattern.test("\u2022");
  } catch {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: VALUE_TOO_LONG,
    });
  }
  return pattern;
};

// Playwright single-quotes keys containing ': ' and leaves /.../ names unquoted. Recognize only its attributes so name text cannot spoof them.
const TREE_LINE =
  /^(\s*- '?[^\s"':]+)( "(?:[^"\\]|\\.)*"| \/(?:.*?\/)?)?((?: \[(?:active|aria-hidden|checked(?:=mixed)?|disabled|expanded|invalid(?:=grammar|=spelling)?|level=\d+|pressed(?:=mixed)?|selected|ref=(?:f\d+)?e\d+|cursor=pointer|box=-?\d+,-?\d+,\d+,\d+)\])*'?)(:.*)?$/;

/** Preserve roles and attributes so refs work; unquoted /.../ names can make matches cross boundaries. */
const maskTree = (tree: string, dotted: RegExp) =>
  tree
    .split("\n")
    .map((line) => {
      const node = TREE_LINE.exec(line);
      const name = node?.[1]?.length ?? 0;
      const attributes = name + (node?.[2]?.length ?? 0);
      const end = attributes + (node?.[3]?.length ?? 0);
      const kept = (from: number, to: number) => to <= name || (from >= attributes && to <= end);
      return line.replace(dotted, (match: string, offset: number) =>
        kept(offset, offset + match.length) ? match : MASKED_VALUE,
      );
    })
    .join("\n");

type FrameElement = {
  readonly offsetWidth: number;
  readonly offsetHeight: number;
  readonly clientLeft: number;
  readonly clientTop: number;
  getBoundingClientRect(): { readonly width: number; readonly height: number };
};

// Serialized into the page's main world, so it must not reference module scope.
const frameContentOffset = (element: unknown) => {
  const iframe = element as FrameElement;
  const style = (
    globalThis as unknown as {
      getComputedStyle: (element: unknown) => {
        readonly paddingLeft: string;
        readonly paddingTop: string;
      };
    }
  ).getComputedStyle(iframe);
  const rect = iframe.getBoundingClientRect();
  const scaleX = rect.width / iframe.offsetWidth || 1;
  const scaleY = rect.height / iframe.offsetHeight || 1;
  return {
    x: (iframe.clientLeft + Number.parseFloat(style.paddingLeft)) * scaleX,
    y: (iframe.clientTop + Number.parseFloat(style.paddingTop)) * scaleY,
    scaleX,
    scaleY,
  };
};

const TREE_BOX = / \[box=(-?\d+),(-?\d+),(\d+),(\d+)\]/;

/** Playwright measures boxes from their own frame's corner; clicks by coordinates use the page's viewport. */
const withViewportBoxes = async (page: Page, tree: string) => {
  if (page.frames().length === 1) return tree;
  const lines = await Promise.all(
    tree.split("\n").map(async (line) => {
      const node = TREE_LINE.exec(line);
      const attributes = node?.[3] ?? "";
      const box = TREE_BOX.exec(attributes)?.slice(1).map(Number);
      if (!node || !box) return { line };
      const ref =
        /^\s*- iframe$/.test(node[1]!) && node[4] === ":" && /\[ref=(\w+)\]/.exec(attributes);
      const content = ref
        ? // SCIENT-FORK
          await withIframe(page, ref[1]!, (iframe) => iframe.evaluate(frameContentOffset))
        : undefined;
      const start = node[1]!.length + (node[2]?.length ?? 0);
      return { line, box, attributes, start, content };
    }),
  );
  const enclosing: Array<{ indent: number; x: number; y: number; scaleX: number; scaleY: number }> =
    [];
  return lines
    .map(({ line, box, attributes, start, content }) => {
      const indent = line.search(/\S/);
      while (enclosing.length > 0 && indent <= enclosing.at(-1)!.indent) enclosing.pop();
      if (!box) return line;
      const frame = enclosing.at(-1) ?? { x: 0, y: 0, scaleX: 1, scaleY: 1 };
      const [left, top, width, height] = box as [number, number, number, number];
      const x = frame.x + left * frame.scaleX;
      const y = frame.y + top * frame.scaleY;
      if (content) {
        enclosing.push({
          indent,
          x: x + content.x * frame.scaleX,
          y: y + content.y * frame.scaleY,
          scaleX: frame.scaleX * content.scaleX,
          scaleY: frame.scaleY * content.scaleY,
        });
      }
      const shifted = [x, y, width * frame.scaleX, height * frame.scaleY].map(Math.round);
      return (
        line.slice(0, start) +
        attributes.replace(TREE_BOX, ` [box=${shifted.join(",")}]`) +
        line.slice(start + attributes.length)
      );
    })
    .join("\n");
};

/** Chromium sizes the capture, so the reported size is read from the PNG header. */
const pngSize = (base64: string) => {
  const header = Buffer.from(base64.slice(0, 32), "base64");
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
};

const jpegSize = (base64: string) => {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8)
    throw new Error("Invalid JPEG screenshot.");
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset++] !== 0xff) throw new Error("Invalid JPEG screenshot.");
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === undefined || marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) break;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 7) break;
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (width && height) return { width, height };
      break;
    }
    offset += length;
  }
  throw new Error("Invalid JPEG screenshot.");
};

const scaledSize = (size: { readonly width: number; readonly height: number }, scale: number) =>
  scale < 1
    ? { width: Math.round(size.width * scale), height: Math.round(size.height * scale) }
    : size;

/**
 * A page's display ratio and CSS viewport, read in an isolated world since page script can
 * reassign `devicePixelRatio`, `innerWidth`, and `innerHeight` in its own, and its page zoom.
 */
const readPageMetrics = async (cdp: CDPSession) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-metrics",
  });
  let { cssVisualViewport } = await cdp.send("Page.getLayoutMetrics");
  // Desktop zoom applies asynchronously; bracket the CSS metrics to reject a torn read.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const zoom = cssVisualViewport.zoom ?? 1;
    const { result } = await cdp.send("Runtime.evaluate", {
      expression: "({ ratio: devicePixelRatio, width: innerWidth, height: innerHeight })",
      contextId: executionContextId,
      returnByValue: true,
    });
    ({ cssVisualViewport } = await cdp.send("Page.getLayoutMetrics"));
    if ((cssVisualViewport.zoom ?? 1) === zoom) {
      const { ratio, width, height } = result.value as {
        readonly ratio: number;
        readonly width: number;
        readonly height: number;
      };
      return { ratio, width, height, zoom };
    }
  }
  throw new Error(
    "The page's zoom kept changing while the snapshot read its size. Try the snapshot again.",
  );
};

/** Runs in the page's own isolated world, as the server has no image library. */
const SHRINK_IMAGE = rawAsset("preview/shrinkImage.raw.js");

const shrinkImage = async (
  cdp: CDPSession,
  encoded: string,
  mimeType: "image/png" | "image/jpeg",
  width: number,
  height: number,
  quality?: number,
) => {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: "t3-preview-screenshot",
  });
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: SHRINK_IMAGE,
    executionContextId,
    arguments: [
      { value: encoded },
      { value: mimeType },
      { value: width },
      { value: height },
      ...(quality === undefined ? [] : [{ value: quality }]),
    ],
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error("The snapshot could not shrink its screenshot.");
  return result.value as string;
};

// Never pass a clip scale: Chromium mirrors the top-left of the page into a `backdrop-filter`
// in any capture it shrinks.
export const captureViewport = async (
  cdp: CDPSession,
  options: {
    readonly format: "png" | "jpeg";
    readonly quality?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
    readonly timeoutMs?: number;
  },
) => {
  const timeoutMs = options.timeoutMs ?? SCREENSHOT_TIMEOUT_MS;
  const deadline = performance.now() + timeoutMs;
  const capture = cdp.send("Page.captureScreenshot", {
    format: options.format,
    ...(options.quality === undefined ? {} : { quality: options.quality }),
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationExecutionError",
            message:
              "The browser is not producing screenshot frames. For a desktop tab, show or restore the Scient window and try again.",
            // SCIENT-FORK: a fixed reason analytics keep.
            detail: { failureClass: "screenshot_no_frames" },
          }),
        ),
      timeoutMs,
    );
  });
  // Hidden native guests can leave CDP captures pending forever. This deadline also
  // releases a viewer's still-capture lock, which an agent snapshot may be waiting for.
  const { data } = await Promise.race([capture, expired]).finally(() => clearTimeout(timer));
  if (
    options.format !== "jpeg" ||
    (options.maxWidth === undefined && options.maxHeight === undefined)
  ) {
    return data;
  }
  let size: { readonly width: number; readonly height: number };
  try {
    size = jpegSize(data);
  } catch {
    return data;
  }
  const maxWidth = options.maxWidth ?? size.width;
  const maxHeight = options.maxHeight ?? size.height;
  if (size.width <= maxWidth && size.height <= maxHeight) {
    return data;
  }
  const shrinkBudgetMs = Math.min(SHRINK_STILL_TIMEOUT_MS, deadline - performance.now());
  if (shrinkBudgetMs <= 0) {
    return data;
  }
  const scale = Math.min(maxWidth / size.width, maxHeight / size.height);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  let shrinkTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const shrunk = shrinkImage(
      cdp,
      data,
      "image/jpeg",
      width,
      height,
      options.quality === undefined
        ? undefined
        : Math.min(1, Math.max(0.01, options.quality / 100)),
    );
    shrunk.catch(Function.constVoid);
    return await Promise.race([
      shrunk,
      new Promise<string>((resolve) => {
        shrinkTimer = setTimeout(() => resolve(data), shrinkBudgetMs);
      }),
    ]);
  } catch {
    return data;
  } finally {
    clearTimeout(shrinkTimer);
  }
};

/**
 * Resolves once the page has drawn `frames` frames and every finite animation has ended. One that
 * the page pauses never ends, so the script stops waiting for it.
 */
const settle = (cdp: CDPSession, frames = 2) =>
  cdp.send("Runtime.evaluate", {
    expression: `(async () => {
      const paint = async (frames) => {
        while (frames-- > 0) await new Promise(requestAnimationFrame);
      };
      await paint(${frames});
      const ended = Promise.allSettled(document.getAnimations()
        .filter(animation => animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity)
        .map(animation => animation.finished));
      await Promise.race([ended, new Promise(resolve => setTimeout(resolve, ${CATCH_UP_LIMIT_MS}))]);
      await paint(2);
    })()`,
    awaitPromise: true,
  });

/**
 * Gives a page that paints again half a second for what it put off: animations, observers, frame
 * callbacks, and what many pages fetch once they are visible. An agent then sees what a page that
 * never stopped shows.
 */
export const catchUp = (page: Page, cdp: CDPSession) =>
  answered(
    settle(cdp, CATCH_UP_FRAMES).catch(async () => {
      // The page reloaded, as Vite's do after a server restart. Playwright hears of that after `cdp`.
      await settle(cdp);
      await page.waitForLoadState();
      await settle(cdp);
    }),
    CATCH_UP_LIMIT_MS,
  );

// Shows the destination of finite transitions, not their initially transparent frame.
export const captureFinalRecordingFrame = (cdp: CDPSession, quality: number) =>
  answered(settle(cdp).then(() => captureViewport(cdp, { format: "jpeg", quality })));

const shrinkPng = (cdp: CDPSession, png: string, scale: number) => {
  const size = pngSize(png);
  return shrinkImage(
    cdp,
    png,
    "image/png",
    Math.round(size.width * scale),
    Math.round(size.height * scale),
  );
};

// SCIENT-FORK:START
export type SnapshotRequest = PreviewAutomationSnapshotInput & {
  /** What the reply holds beside the page, when it comes with an action's own result. */
  readonly otherBytes?: number | undefined;
};
// SCIENT-FORK:END

type SnapshotInput = {
  readonly page: Page;
  readonly cdp: CDPSession;
  /** Headless pages render at the scale the server set; a desktop page at its display's. */
  readonly renderScale: number | "display";
  // SCIENT-FORK: Chrome tabs supply their zoom through display metrics.
  readonly zoomFactor?: number;
  // SCIENT-FORK: performance.now() deadline shared with the queue and handback.
  readonly deadlineMs?: number;
  readonly query?: string | undefined;
  readonly otherBytes?: number | undefined;
  readonly fullScreenshot?: boolean | undefined;
  readonly consoleEntries: ReadonlyArray<PreviewAutomationConsoleEntry>;
  readonly networkEntries: ReadonlyArray<PreviewAutomationNetworkEntry>;
  readonly actionTimeline: PreviewAutomationSnapshot["actionTimeline"];
};

// SCIENT-FORK:START — The CSS size too, so image pixels convert to the page's coordinates.
type Rendering = Pick<SnapshotInput, "page" | "cdp" | "renderScale" | "zoomFactor">;

interface PageRendering {
  readonly renderScale: number;
  /** In device-independent pixels. */
  readonly viewport: { readonly width: number; readonly height: number };
  /** The viewport in CSS pixels, the space input coordinates use. */
  readonly css: { readonly width: number; readonly height: number };
}

/** The scale a page renders at, its viewport in device-independent pixels, and its CSS size. */
const renderingOf = async (input: Rendering): Promise<PageRendering> => {
  if (input.renderScale !== "display") {
    const viewport = input.page.viewportSize() ?? { width: 1280, height: 800 };
    // Emulation scales the CSS viewport and device ratio in opposite directions.
    const zoom = input.zoomFactor ?? 1;
    const css =
      zoom === 1
        ? viewport
        : {
            width: Math.max(1, Math.round(viewport.width / zoom)),
            height: Math.max(1, Math.round(viewport.height / zoom)),
          };
    return { renderScale: input.renderScale, viewport, css };
  }
  // The display ratio a desktop page reports includes its page zoom, and its sizes are CSS pixels.
  const page = await readPageMetrics(input.cdp);
  return {
    renderScale: page.ratio / page.zoom,
    viewport: {
      width: Math.round(page.width * page.zoom),
      height: Math.round(page.height * page.zoom),
    },
    css: { width: page.width, height: page.height },
  };
};

/** The size a snapshot image of this rendering has: its device pixels, capped in width. */
const imageSizeOf = ({ renderScale, viewport }: PageRendering) => {
  const device = {
    width: Math.max(1, Math.round(viewport.width * renderScale)),
    height: Math.max(1, Math.round(viewport.height * renderScale)),
  };
  return scaledSize(device, Math.min(1, MAX_SCREENSHOT_WIDTH / device.width));
};

/**
 * Converts a point given in snapshot image pixels to the page's CSS pixels, which input takes.
 * The image is sized as a snapshot taken now would be.
 */
export const fromScreenshotPixels = async <
  A extends {
    readonly x?: number | undefined;
    readonly y?: number | undefined;
    readonly coordinateSpace?: "page" | "screenshot" | undefined;
  },
>(
  rendering: Rendering,
  input: A,
): Promise<A> => {
  const { coordinateSpace, ...rest } = input;
  if (coordinateSpace !== "screenshot" || input.x === undefined || input.y === undefined)
    return rest as A;
  const page = await renderingOf(rendering);
  const cssPerPixel = page.css.width / imageSizeOf(page).width;
  return { ...rest, x: input.x * cssPerPixel, y: input.y * cssPerPixel } as A;
};

// Leaves the snapshot time to answer with its text when the picture is late.
const PICTURE_MARGIN_MS = 1_000;

type Unavailable = {
  readonly unavailable: { readonly reason: string; readonly failureClass: string };
};
type Picture = { readonly data: string; readonly full?: string | undefined } | Unavailable;

const noFrames = (cause: unknown) =>
  isServerBrowserOperationError(cause) &&
  (cause.detail as { failureClass?: unknown } | undefined)?.failureClass === "screenshot_no_frames";

const pictureLate = () =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: "The browser did not finish the picture in time.",
    detail: { failureClass: "screenshot_no_frames" },
  });

/**
 * Takes the snapshot's picture without ever failing the snapshot: a picture that never comes,
 * or comes too late, is reported as unavailable. A frameless capture is tried once more.
 */
const takePicture = async (
  cdp: CDPSession,
  scale: number,
  deadline: number,
  keepFull: boolean,
): Promise<Picture> => {
  const budget = () => deadline - PICTURE_MARGIN_MS - Date.now();
  let failure: unknown = pictureLate();
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeoutMs = Math.min(SCREENSHOT_TIMEOUT_MS, budget());
    if (timeoutMs <= 0) break;
    try {
      const full = await captureViewport(cdp, { format: "png", timeoutMs });
      if (scale >= 1) return { data: full };
      // A JS dialog or busy page can hold the isolated-world shrink; it settles unread.
      const shrunk = shrinkPng(cdp, full, scale);
      void shrunk.catch(Function.constVoid);
      const late = Promise.withResolvers<undefined>();
      const timer = setTimeout(() => late.resolve(undefined), Math.max(0, budget()));
      const data = await Promise.race([shrunk, late.promise]).finally(() => clearTimeout(timer));
      if (data === undefined) {
        failure = pictureLate();
        break;
      }
      return { data, full: keepFull ? full : undefined };
    } catch (cause) {
      failure = cause;
      if (!noFrames(cause)) break;
    }
  }
  if (noFrames(failure))
    return {
      unavailable: {
        reason: (failure as ServerBrowserOperationError).message,
        failureClass: "screenshot_no_frames",
      },
    };
  const firstLine = (failure instanceof Error ? failure.message : String(failure)).split("\n")[0];
  return {
    unavailable: {
      reason: `The browser could not take the picture: ${firstLine}`,
      failureClass: "screenshot_failed",
    },
  };
};
// SCIENT-FORK:END
type SnapshotParts = "all" | "metadata" | "pixels";

const capture = async (
  input: SnapshotInput,
  deadline: number,
  stages: SnapshotStages,
  parts: SnapshotParts,
) => {
  const metadataOnly = parts === "metadata";
  const { running } = stages;
  const track = async <A>(stage: SnapshotStage, operation: () => Promise<A>) => {
    // SCIENT-FORK: A late answer must not start another stage or publish stale refs.
    if (stages.closed || Date.now() >= deadline) throw snapshotTimedOut(stages);
    running.set(stage, (running.get(stage) ?? 0) + 1);
    try {
      const result = await operation();
      if (stages.closed || Date.now() >= deadline) throw snapshotTimedOut(stages);
      stages.timedOut.delete(stage);
      return result;
    } catch (cause) {
      if (isTimeout(cause)) stages.timedOut.add(stage);
      throw cause;
    } finally {
      const count = (running.get(stage) ?? 1) - 1;
      if (count === 0) running.delete(stage);
      else running.set(stage, count);
    }
  };
  if (parts === "pixels") {
    // Returns no refs, so the ones the agent already holds stay valid.
    const state = refsFor(input.page);
    // SCIENT-FORK
    const { revision } = state;
    const [url, data] = await Promise.all([
      track("page state", () => input.page.evaluate("location.href") as Promise<string>),
      track("screenshot", () => captureViewport(input.cdp, { format: "png" })),
    ]);
    // SCIENT-FORK
    if (state.revision !== revision) throw pageChanged();
    return {
      url: withoutDataPayload(url),
      screenshot: { mimeType: "image/png" as const, data, ...pngSize(data) },
    };
  }
  // SCIENT-FORK
  const rendering = await track("metrics", () => renderingOf(input));
  const { renderScale, viewport } = rendering;
  // A late metrics reply must not begin a capture after viewers have resumed.
  if (Date.now() >= deadline) throw snapshotTimedOut(stages);
  const scale = Math.min(1, MAX_SCREENSHOT_WIDTH / (viewport.width * renderScale));
  const state = refsFor(input.page);
  invalidateRefs(input.page);
  // SCIENT-FORK:START
  const { revision, frameChanges } = state;
  const { read, unread } = await track("frames", () => openReaders(input.page, input.cdp));
  // What each control stands for, so its ref can't act on another item later.
  const [before, waiting] = await Promise.all([
    track("frames", () => read()),
    recordTargets(input.page),
  ]);
  const framesWaiting = () =>
    waiting.some(
      (frame) => frame !== input.page.mainFrame() && input.page.frames().includes(frame),
    );
  // SCIENT-FORK:END
  // Bracket the tree with value reads to detect changes; await tree completion before retrying failed captures.
  // SCIENT-FORK:START — Text never waits on a picture: none is taken unless asked for, and one
  // that fails is reported beside the text. The metrics size a picture not taken.
  const pageState = track(
    "page state",
    () =>
      input.page.evaluate(SNAPSHOT_SCRIPT) as Promise<
        Pick<PreviewAutomationSnapshot, "url" | "title" | "loading" | "visibleText">
      >,
  );
  void pageState.catch(Function.constVoid);
  const picture = metadataOnly
    ? undefined
    : track("screenshot", () =>
        takePicture(input.cdp, scale, deadline, input.fullScreenshot === true),
      );
  // Like pageState, the picture can settle after another stage has ended this pass.
  // The normal await below still propagates its failure to a caller that is waiting.
  void picture?.catch(Function.constVoid);
  // SCIENT-FORK:END
  // SCIENT-FORK: Visible controls, focused records and query matches can be beyond any prefix.
  const tree = await track("accessibility tree", () =>
    readTree(input.page, deadline, framesWaiting),
  );
  const [after, viewportTree] = await Promise.all([
    track("frames", () => read(before)),
    track("frames", () => withViewportBoxes(input.page, tree)),
  ]);
  // SCIENT-FORK:START
  // A value that changed meanwhile may be in the tree under neither reading.
  if (after.some((values, i) => valuesDiffer(before[i], values))) throw pageChanged();
  const dotted = dottedPattern([
    ...new Set(after.flatMap((values) => values?.byFrame.flatMap((each) => each ?? []) ?? [])),
  ]);
  const page = await pageState;
  const taken = await picture;
  const image = taken !== undefined && "data" in taken ? taken : undefined;
  // Unread frames can expose values only if their content appears in the tree, whose refs to a
  // frame that changed are dead.
  const { changed, silent } = unread(before, after);
  if (changed.length + silent.length > 0 || state.frameChanges !== frameChanges) {
    const shown = await track("frames", () => framesShown(input.page, tree));
    const moved = (frame: Frame) => (state.changedFrames.get(frame) ?? 0) > frameChanges;
    if (changed.some((frame) => shown.has(frame)) || [...shown].some(moved)) throw pageChanged();
    if (silent.some((frame) => shown.has(frame))) throw frameUnanswered();
  }
  if (state.revision !== revision) throw pageChanged();
  const { generation } = state;
  // SCIENT-FORK:END
  const mask = (text: string) => (dotted ? text.replace(dotted, MASKED_VALUE) : text);
  // Redacted before the cut, so a payload crossing it can't leave its start showing, and before
  // masking, which could hide the `data:` scheme behind a password value's dots.
  const redacted = withoutTreeDataPayloads(viewportTree);
  // SCIENT-FORK:START — Choose what to show from the whole masked page, not its first characters.
  const wholeTree = (dotted ? maskTree(redacted, dotted) : redacted).replace(
    /\[ref=((?:f\d+)?e\d+)\]/g,
    (_match, nativeRef: string) => {
      const ref = `t3-${generation}-${nativeRef}`;
      state.refs.set(ref, nativeRef);
      return `[ref=${ref}]`;
    },
  );
  const visibleText = mask(page.visibleText);
  // Without a picture, the size it would have; with one, its scale too.
  const size = image === undefined ? imageSizeOf(rendering) : pngSize(image.data);
  const about = {
    ...page,
    url: withoutDataPayload(page.url),
    screenshot: {
      ...size,
      ...(image === undefined ? {} : { cssPerPixel: rendering.css.width / size.width }),
    },
    ...(taken !== undefined && image === undefined
      ? { imageUnavailable: (taken as Unavailable).unavailable }
      : {}),
  };
  // The reply always names the picture's type. An action's result has no page text.
  const screenshot = { mimeType: "image/png" as const, ...about.screenshot };
  const text = input.otherBytes === undefined ? visibleText : "";
  const room = treeBudget({ ...about, screenshot, visibleText: text }, input.otherBytes);
  const focused = input.query
    ? focusSnapshot(wholeTree, visibleText, input.query, room)
    : undefined;
  let accessibilityTree =
    focused?.accessibilityTree ??
    (input.otherBytes === undefined && isCramped(wholeTree, room)
      ? wholeTree.slice(0, MAX_VISIBLE_TEXT_LENGTH)
      : selectSnapshotTree(wholeTree, rendering.css, room));
  if (input.query && focused?.matches === 0) {
    const query = input.query;
    const sections = await track("page state", () =>
      answered(input.page.evaluate(collapsedSections, query)),
    );
    if (state.revision !== revision || state.generation !== generation) throw pageChanged();
    if (sections?.length)
      accessibilityTree += `\n... found in collapsed ${sections.map((name) => JSON.stringify(mask(name).slice(0, 60))).join(", ")}; click to expand ...`;
  }
  // SCIENT-FORK:END
  return {
    ...about, // SCIENT-FORK
    // Mask text before truncating so a value crossing the cut cannot leak its prefix.
    // SCIENT-FORK: A query's text is its matching lines.
    visibleText: focused?.visibleText ?? visibleText.slice(0, MAX_VISIBLE_TEXT_LENGTH),
    accessibilityTree,
    consoleEntries: [...input.consoleEntries],
    networkEntries: [...input.networkEntries],
    actionTimeline: [...input.actionTimeline],
    // SCIENT-FORK:START
    ...(image === undefined ? {} : { screenshot: { ...screenshot, data: image.data } }),
    ...(image?.full === undefined
      ? {}
      : { fullScreenshot: { data: image.full, ...pngSize(image.full) } }),
    // SCIENT-FORK:END
  };
};

// SCIENT-FORK
/** The pause before a page that changed during its last two reads is read again. */
const PAGE_SETTLE_MS = 100;

/** Snapshots begun per page; observers' snapshots aren't queued, so two can overlap. */
const snapshotTurns = new WeakMap<Page, number>();

const runSnapshot = async (input: SnapshotInput, parts: SnapshotParts) => {
  // SCIENT-FORK: The snapshot limit also applies when no request budget was supplied.
  const timeoutMs =
    input.deadlineMs === undefined
      ? SNAPSHOT_TIMEOUT_MS
      : Math.max(
          0,
          Math.min(SNAPSHOT_TIMEOUT_MS, Math.floor(input.deadlineMs - performance.now())),
        );
  const deadline = Date.now() + timeoutMs;
  const stages: SnapshotStages = {
    timeoutMs,
    closed: false,
    running: new Map(),
    timedOut: new Set(),
  };
  if (timeoutMs === 0) throw snapshotTimedOut(stages);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(snapshotTimedOut(stages)), timeoutMs);
  });
  const turn = (snapshotTurns.get(input.page) ?? 0) + 1;
  snapshotTurns.set(input.page, turn);
  // SCIENT-FORK:START
  // Retry only before the deadline and the next snapshot, whose refs a later retry would revoke.
  const mayReadAgain = () =>
    !stages.closed && Date.now() < deadline && snapshotTurns.get(input.page) === turn;
  const captured = (async () => {
    for (let pass = 1; ; pass++) {
      const startedAt = Date.now();
      try {
        return await capture(input, deadline, stages, parts);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "";
        const failure = DOCUMENT_GONE.test(message) ? pageChanged() : cause;
        if (!mayReadAgain()) throw failure;
        // A frame that stopped answering after the tree was taken may no longer
        // appear in a fresh tree. Never return the first, unchecked tree.
        const kind = snapshotFailure(failure);
        if (pass === 1 && kind === "snapshot_frame_unanswered") continue;
        if (kind !== "snapshot_page_changed") throw failure;
        if (pass === 1) continue;
        // Another failure would only repeat. A page that moved on, as through redirects, is read
        // where it stops, if there is time for a pass as long as this one.
        const took = Date.now() - startedAt;
        if (Date.now() + PAGE_SETTLE_MS + took >= deadline) throw failure;
        await new Promise((resolve) => setTimeout(resolve, PAGE_SETTLE_MS));
        if (!mayReadAgain()) throw failure;
      }
    }
  })();
  // A dialog blocks the page until it is answered, which only the caller can do.
  const dialog = Promise.withResolvers<never>();
  const onDialog = () =>
    dialog.reject(
      new BrowserControlInterrupted({
        message:
          "The page opened a dialog while it was read. Read preview_status and use preview_dialog first.",
        reason: "dialogPending",
      }),
    );
  const { onDialog: waiters } = refsFor(input.page);
  waiters.add(onDialog);
  try {
    return await Promise.race([captured, expired, dialog.promise]);
  } catch (cause) {
    throw isTimeout(cause) ? snapshotTimedOut(stages) : cause;
  } finally {
    stages.closed = true;
    clearTimeout(timer);
    waiters.delete(onDialog);
  }
  // SCIENT-FORK:END
};

export const snapshot = (input: SnapshotInput) =>
  runSnapshot(input, "all") as Promise<PreviewAutomationSnapshot>;

export const snapshotMetadata = (input: SnapshotInput) =>
  runSnapshot(input, "metadata") as Promise<PreviewAutomationSnapshotMetadata>;

/** The page's URL and uncapped PNG; costs the same however large the document is. */
export const snapshotPixels = (input: SnapshotInput) =>
  runSnapshot(input, "pixels") as Promise<PreviewAutomationSnapshotPixels>;

// SCIENT-FORK:START — A mistaken target gets an answer, not the whole timeout.
/** How long a click or typing waits for its target when the agent gives no timeout. */
export const TARGET_WAIT_MS = 3_000;
interface TargetWait {
  /** How long to wait for a usable target before refusing. Unset, Playwright waits the timeout. */
  readonly targetWaitMs?: number | undefined;
}
const NEARBY_CONTROLS = rawAsset("preview/nearbyControls.raw.js");
/** Text a page shows while it works on what it was asked. */
export const WORKING_TEXT = /\b(?:loading|searching|checking|saving)(?:…|\.{3})/i;

/**
 * Why an action can't be sent, naming the controls closest to what its target asked for. Nothing
 * for a page still loading, fetching or too busy to answer: it may yet show the target, so the
 * action waits as long as Playwright lets it.
 */
const targetRefusal = async (
  page: Page,
  input: { readonly locator?: string | undefined; readonly selector?: string | undefined },
  problem: keyof typeof TARGET_PROBLEMS,
) => {
  const [nearby, working, dotted] = await Promise.all([
    answered(
      page.evaluate(NEARBY_CONTROLS) as Promise<{
        readonly idle: boolean;
        readonly dialog: boolean;
        readonly controls: ReadonlyArray<{ readonly role: string; readonly name: string }>;
      }>,
    ),
    answered(page.getByText(WORKING_TEXT).filter({ visible: true }).count()),
    answered(page.evaluate(DOTTED_SCRIPT) as Promise<Array<string>>),
  ]);
  if (!nearby?.idle || working !== 0 || !dotted || isFetching(page)) return undefined;
  const words = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const asked = words(input.locator ?? input.selector ?? "");
  const pattern = dottedPattern(dotted);
  const closest = nearby.controls
    // Masked before the cut, so a value crossing it cannot leak its prefix.
    .map(({ role, name }) => ({ role, name: pattern ? name.replace(pattern, MASKED_VALUE) : name }))
    .map((control) => ({
      label: `${control.role} "${control.name.slice(0, 60)}"`,
      shared: words(`${control.role} ${control.name}`).intersection(asked).size,
    }))
    .toSorted((a, b) => b.shared - a.shared)
    .slice(0, 4)
    .map((control) => control.label)
    .join(", ");
  const found = closest
    ? ` ${nearby.dialog ? "The open dialog" : "The page"} has: ${closest}.`
    : "";
  return new ServerBrowserOperationError({
    tag: "PreviewAutomationExecutionError",
    message: `${TARGET_PROBLEMS[problem]}, so no input was sent.${found} Find the target with preview_snapshot and query, or pass timeoutMs to wait longer.`,
    detail: { failureClass: problem },
  });
};

/** Whether an open modal dialog still keeps a person from the target after `waitMs`. Serialized. */
const coveredByDialog = async (node: unknown, waitMs: number) => {
  interface Element {
    readonly isConnected: boolean;
    readonly ownerDocument: { querySelector(selector: string): Element | null };
    readonly assignedSlot: Element | null;
    readonly parentElement: Element | null;
    matches(selector: string): boolean;
    getRootNode(): { readonly host?: Element };
  }
  const target = node as Element;
  // Up through shadow roots, as the page is drawn: a component's dialog can hold its slotted child.
  const inDialog = () => {
    for (
      let at: Element | null = target;
      at;
      at = at.assignedSlot ?? at.parentElement ?? at.getRootNode().host ?? null
    )
      if (at.matches("dialog:modal")) return true;
    return false;
  };
  const covered = () =>
    target.isConnected &&
    target.ownerDocument.querySelector("dialog:modal") !== null &&
    !inDialog();
  const until = performance.now() + waitMs;
  while (covered() && performance.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 50));
  return covered();
};

const TARGET_PROBLEMS = {
  target_covered: "An open dialog covers the target",
  target_hidden: "The target is hidden, perhaps in a closed menu or section",
  target_missing: "No element matches the target",
};

/** Why a person could not use the target within `waitMs`, if they could not. */
const targetProblem = async (
  locator: Locator,
  // Editors take typing in a field too small to see, so typing needs it only attached.
  state: "visible" | "attached",
  waitMs: number,
) => {
  const until = Date.now() + waitMs;
  try {
    await locator.waitFor({ state, timeout: waitMs });
    if (await answered(locator.evaluate(coveredByDialog, until - Date.now()), waitMs + 250))
      return "target_covered";
    return undefined;
  } catch (cause) {
    if (!isTimeout(cause)) throw cause;
    return (await answered(locator.count())) ? "target_hidden" : "target_missing";
  }
};

/** Whether a person could use the target now. */
const isUsable = async (locator: Locator, state: "visible" | "attached") =>
  (state === "visible" ? await locator.isVisible() : (await locator.count()) > 0) &&
  !(await locator.evaluate(coveredByDialog, 0));

/** How long an idle page has to draw what its last answer brought. */
const TARGET_DRAW_MS = 500;
/** Waits for a target a person could use, and refuses the action if an idle page has none. */
const requireTarget = async (
  page: Page,
  locator: Locator,
  input: Parameters<typeof targetRefusal>[1],
  state: "visible" | "attached",
  waitMs: number,
) => {
  const drawMs = Math.min(TARGET_DRAW_MS, waitMs / 2);
  let refusal: ServerBrowserOperationError | undefined;
  for (const partMs of [waitMs - drawMs, drawMs]) {
    const problem = await targetProblem(locator, state, partMs);
    refusal = problem === undefined ? undefined : await targetRefusal(page, input, problem);
    if (!refusal) return;
  }
  // The target may have come while the refusal was put together.
  if ((await answered(isUsable(locator, state))) === false) throw refusal;
};

const isTargetChanged = Schema.is(TargetChanged);
const CHANGES = {
  label: (now: string) => `The target now reads ${now}`,
  item: (now: string) => `The target now stands for another item (${now})`,
  within: (now: string) => `The target now belongs to ${now}`,
  selected: (now: string) => `${now} is now selected`,
  heading: (now: string) => `The page now shows ${now}`,
  history: () => "The page changed while the action was waiting",
};
const CHANGED_INPUT = {
  none: (action: string) =>
    `so the ${action} was not sent. Choose again from the page as it is now.`,
  stopped: (action: string) =>
    `so the ${action} was stopped as it arrived. Check that the page did not act on it before choosing again.`,
  part: (action: string) =>
    `after part of the ${action} was sent, so the rest was stopped. Check the outcome before continuing.`,
};
/** Holds an action's target to what it stood for when the agent chose it. */
const holdTarget = async (
  page: Page,
  locator: Locator,
  selector: string | undefined,
  at?: "press" | "hover" | "drop",
  time?: CheckTime,
) => {
  const byRef = isRef(selector);
  const held = await HeldTarget.hold(page, locator, byRef, at, time);
  if (byRef && held.missing) await requireRefShown(locator);
  return held;
};
/** Says how the target changed, when that is why `run` was stopped, and what was sent. */
const refusingChanges = async <A>(page: Page, action: string, run: () => Promise<A>) => {
  try {
    return await run();
  } catch (cause) {
    if (!isTargetChanged(cause)) throw cause;
    const dotted = await Promise.all(
      page
        .frames()
        .map((frame) => answered(frame.evaluate(DOTTED_SCRIPT) as Promise<Array<string>>)),
    );
    const pattern = dottedPattern(dotted.flatMap((values) => values ?? []));
    // Masked before the cut, so a value crossing it cannot leak its prefix.
    const shown = (text: string) =>
      JSON.stringify((pattern ? text.replace(pattern, MASKED_VALUE) : text).slice(0, 80));
    const { what, now } = cause.change;
    const reason = dotted.includes(undefined) ? "The target changed" : CHANGES[what](shown(now));
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `${reason}, ${CHANGED_INPUT[cause.input](action)}`,
      detail: { targetChanged: true, failureClass: "target_changed" },
    });
  }
};

const isDownloadLink = (node: unknown) =>
  (node as { closest(selector: string): unknown }).closest("a[download], area[download]") !== null;
/** False when the page cannot say, so this check never fails a click. */
const onDownloadLink = async (locator: Locator) =>
  (await answered((async () => locator.evaluate(isDownloadLink))())) === true;
// SCIENT-FORK:END

/** Return when a dialog opens; waiting for the action to finish would block until dialog resolution. */
/** Ends the wait when a dialog opens; `work` itself stays blocked until the dialog is answered. */
export const orDialog = async <A, B>(
  page: Page,
  work: Promise<A>,
  onDialog: () => B,
): Promise<A | B> => {
  const { promise: opened, resolve } = Promise.withResolvers<void>();
  const listener = () => resolve();
  page.once("dialog", listener);
  try {
    return await Promise.race([work, opened.then(onDialog)]);
  } finally {
    page.off("dialog", listener);
  }
};

const interruptedPresses = new WeakMap<Page, Promise<void>>();

/** A press a dialog interrupted holds its modifiers until the page resumes; later input would inherit them. */
const interruptedPressReleased = async (page: Page, remaining: () => number) => {
  const released = interruptedPresses.get(page);
  if (released === undefined) return;
  await orDialog(page, pageAnswer(released, remaining()), () => {
    throw new BrowserControlInterrupted({
      message: "A browser dialog is pending. Read preview_status and use preview_dialog first.",
      reason: "dialogPending",
    });
  });
  interruptedPresses.delete(page);
};

export const click = async (
  page: Page,
  // SCIENT-FORK
  input: PreviewAutomationClickInput & TargetWait,
  pointer?: PointerReporter,
  // SCIENT-FORK: Check ownership after locating the target and drawing the pointer.
  assertCurrent: () => void = Function.constVoid,
  // SCIENT-FORK: A click may still be waiting for an overlay to move when the caller stops.
  caller?: AbortSignal,
  // SCIENT-FORK: Whether the click was on a link that saves a file, and whether the page it leads to
  // had yet to answer when the time ran out.
): Promise<{ readonly downloadLink: boolean; readonly pending: boolean }> => {
  // One deadline across steps keeps the reply inside the broker's grace; Playwright reads 0 as none.
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  const locator = targetLocator(page, input);
  try {
    // SCIENT-FORK: Pass through the action's original generation.
    return await refusingChanges(page, "click", () =>
      clickTarget(page, locator, input, remaining, pointer, assertCurrent, caller),
    );
  } catch (cause) {
    throw locator === null ? cause : await namedTargetTimeout("click", locator, cause);
  }
};

// SCIENT-FORK:START — Playwright waits for the page a click leads to, which can outlast the action.
// Its log then ends after the click went out, and a click reported as failed would be sent twice.
/** Said beside the result of a click whose page has not answered yet. */
export const CLICK_PENDING =
  "The click was sent, and the page it leads to has not loaded yet. Do not click again. Wait for it with preview_wait_for or preview_snapshot.";
const logLines = (cause: Error) =>
  NodeUtil.stripVTControlCharacters(cause.message)
    .split("\n")
    // Repeated steps are folded into one, which starts with their count.
    .map((line) => line.trim().replace(/^(?:- *)?(?:\d+ × *)?/, ""));
// SCIENT-FORK:END

// A count after the timeout cannot establish dispatch. A click can time out waiting for navigation.
const namedTargetTimeout = async (action: "click" | "hover", locator: Locator, cause: unknown) => {
  if (!(cause instanceof Error && cause.name === "TimeoutError")) return cause;
  // The host's reply must still beat the broker's short grace after the operation timeout.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const matches = await Promise.race([
    locator.count().catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), TARGET_COUNT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  // SCIENT-FORK:START
  const log = logLines(cause);
  const unsent = log.includes("Call log:") && !log.includes("performing click action");
  const warning =
    action !== "click"
      ? ""
      : unsent
        ? "No click was sent. "
        : "Click dispatch is unknown. Check the page before retrying. ";
  // SCIENT-FORK:END
  const reason =
    matches === undefined
      ? "The number of matches after the timeout is unknown."
      : matches === 0
        ? "No elements matched after the timeout. Take a fresh snapshot and use its locator."
        : `After the timeout, ${matches} element${matches === 1 ? "" : "s"} matched.`;
  const message = withActionabilityReason(warning + reason, cause);
  // SCIENT-FORK:START
  const steps = timeoutSteps(cause);
  return new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message,
    detail: { reason: message, ...(steps.length === 0 ? {} : { steps }) },
    cause,
  });
  // SCIENT-FORK:END
};

const clickTarget = async (
  page: Page,
  locator: Locator | null,
  // SCIENT-FORK
  input: PreviewAutomationClickInput & TargetWait,
  timeout: () => number,
  pointer: PointerReporter | undefined,
  // SCIENT-FORK:START
  assertCurrent: () => void,
  caller?: AbortSignal,
  // SCIENT-FORK:END
) => {
  // SCIENT-FORK:START
  const held = locator && (await holdTarget(page, locator, input.locator ?? input.selector));
  if (locator !== null && input.targetWaitMs !== undefined)
    await requireTarget(page, locator, input, "visible", Math.min(input.targetWaitMs, timeout()));
  // SCIENT-FORK:END
  await pointAt(pointer, "click", page, locator, input, timeout);
  // SCIENT-FORK
  const downloadLink = locator !== null && (await onDownloadLink(locator));
  // SCIENT-FORK: Stop before dispatch when control changed during the pointer move.
  assertCurrent();
  // SCIENT-FORK
  let pending = false;
  const options = { button: input.button ?? "left", clickCount: input.clickCount ?? 1 } as const;
  const clicked =
    held === null
      ? page.mouse.click(input.x ?? 0, input.y ?? 0, options)
      : // SCIENT-FORK:START — The element chosen, or one that stands for the same.
        held.act(timeout, async (element, guard) => {
          // Most waits are for the control to be enabled: a change by then is refused before any
          // input. The click reports a control that never is, so it keeps some time.
          await element
            .waitForElementState("enabled", { timeout: Math.max(1, timeout() - 250) })
            .catch((cause: Error) => {
              if (cause.name !== "TimeoutError") throw cause;
            });
          await guard.check();
          assertCurrent();
          // Revalidate after the enabled-state wait. The page guard checks again at input.
          if (isRef(input.locator ?? input.selector)) targetLocator(page, input);
          caller?.throwIfAborted();
          return element
            .click({ ...options, timeout: timeout(), ...(caller ? { signal: caller } : {}) })
            .catch((cause: unknown) => {
              pending = isTimeout(cause) && logLines(cause as Error).includes("click action done");
              if (!pending) throw cause;
            });
        });
  // SCIENT-FORK:END
  await orDialog(page, clicked, Function.constVoid);
  // SCIENT-FORK
  return { downloadLink, pending };
};

type FocusCandidate = EventTarget & {
  readonly tagName: string;
  readonly type?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly isContentEditable?: boolean;
  readonly parentElement?: FocusCandidate | null;
  readonly shadowRoot?: { readonly activeElement: FocusCandidate | null } | null;
  readonly focus?: () => void;
  readonly ownerDocument?: {
    readonly defaultView?: {
      getSelection?: () => {
        readonly rangeCount: number;
        readonly anchorNode: unknown;
        removeAllRanges: () => void;
        addRange: (range: unknown) => void;
      } | null;
    } | null;
    createRange?: () => {
      selectNodeContents: (node: unknown) => void;
      collapse: (toStart: boolean) => void;
    };
  } | null;
  closest(selector: string): { readonly control?: FocusCandidate | null } | null;
  getRootNode(): { readonly activeElement?: FocusCandidate | null };
  contains(other: FocusCandidate): boolean;
};

// Serialized into the page's main world, so it must not reference module scope.
const textTarget = (target: FocusCandidate | null, fill = false) => {
  const editingHost = (node: FocusCandidate): FocusCandidate => {
    let host = node;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    return host;
  };
  // Resolve labels before fill, whose input event can move focus to another field.
  if (target && fill) {
    if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      return target;
    return target.closest("label")?.control ?? target;
  }
  let element =
    target ??
    (globalThis as unknown as { document: { activeElement: FocusCandidate | null } }).document
      .activeElement;
  if (target === null) {
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    // focusedTextTarget looks inside frames; an editable frame would pass as contentEditable here.
    if (element && ["IFRAME", "FRAME", "FENCEDFRAME", "OBJECT", "EMBED"].includes(element.tagName))
      return null;
  }
  if (element == null) return null;
  // Require an enabled, focused text target to avoid losing input or sending it to the previous field.
  const nonText = [
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ];
  const textControl =
    element.tagName === "TEXTAREA" ||
    (element.tagName === "INPUT" && !nonText.includes(element.type ?? "text"));
  if (!(textControl || element.isContentEditable)) return null;
  const host = textControl ? element : editingHost(element);
  if (host.disabled || host.readOnly) return null;
  host.focus?.();
  const active = host.getRootNode().activeElement;
  if (active == null || !(active === host || host.contains(active))) return null;
  if (textControl) return active;
  const caretScope = target ?? host;
  const doc = host.ownerDocument;
  const selection = doc?.defaultView?.getSelection?.();
  if (
    selection &&
    doc?.createRange &&
    (selection.rangeCount === 0 ||
      !(selection.anchorNode && caretScope.contains(selection.anchorNode as FocusCandidate)))
  ) {
    const range = doc.createRange();
    range.selectNodeContents(caretScope);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return active;
};

type FrameFocus = { activeElement: { focus?: () => void } | null };
type FrameSelection = {
  readonly rangeCount: number;
  getRangeAt: (index: number) => { cloneRange: () => unknown };
  removeAllRanges: () => void;
  addRange: (range: unknown) => void;
} | null;

// Focusing an element inside a cross-origin OOPIF in a hidden desktop tab does not always move
// the parent document's activeElement onto the <iframe>; focusing the frame chain top-down keeps
// main-frame focus aligned so CDP key routing reaches the child frame. Focusing an <iframe> resets
// the element focused inside it, so a frame already focused is left alone and the rest restored.
const focusFrameChain = async (page: Page, frame: Frame, remaining: () => number) => {
  const chain: Array<Frame> = [];
  for (let current: Frame | null = frame; current && current !== page.mainFrame();) {
    chain.push(current);
    current = current.parentFrame();
  }
  chain.reverse();
  await using saved = await pageAnswer(
    frame.evaluateHandle(() => {
      const scope = globalThis as unknown as {
        document: FrameFocus;
        getSelection: () => FrameSelection;
      };
      const selection = scope.getSelection();
      return {
        element: scope.document.activeElement,
        range: selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null,
      };
    }),
    remaining(),
  );
  let moved = false;
  for (const child of chain) {
    await using frameElement = await pageAnswer(child.frameElement(), remaining());
    const focused = await pageAnswer(
      frameElement.evaluate((element) => {
        const target = element as unknown as {
          focus?: () => void;
          ownerDocument: FrameFocus;
        };
        if (target.ownerDocument.activeElement === target) return false;
        target.focus?.();
        return true;
      }),
      remaining(),
    );
    moved ||= focused;
  }
  if (!moved) return;
  await pageAnswer(
    saved.evaluate(({ element, range }) => {
      element?.focus?.();
      const selection = (
        globalThis as unknown as { getSelection: () => FrameSelection }
      ).getSelection();
      if (range === null || selection === null) return;
      selection.removeAllRanges();
      selection.addRange(range);
    }),
    remaining(),
  );
};

// A frame still loading has no context to answer from, and one that does not answer at once is
// not where the agent is typing; it must not hold the key back for the whole deadline.
const FRAME_FOCUS_PROBE_MS = 500;

const activeTagName = (frame: Frame, remaining: () => number) =>
  pageAnswer(
    frame.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { readonly tagName: string } | null };
          }
        ).document.activeElement?.tagName ?? null,
    ),
    Math.min(remaining(), FRAME_FOCUS_PROBE_MS),
  ).catch(() => null);

const holdsFocus = (tagName: string | null) =>
  tagName !== null && tagName !== "BODY" && tagName !== "HTML";

// In a hidden desktop tab, a routed click into a cross-origin OOPIF can focus its editor without
// moving the parent's activeElement onto the <iframe>, so ask the frames. Chromium resets a frame's
// activeElement to <body> when the frame loses focus.
const focusedChildFrame = async (page: Page, remaining: () => number) => {
  const children = page
    .frames()
    .filter((frame) => frame !== page.mainFrame() && !frame.isDetached());
  const tags = await Promise.all(children.map((frame) => activeTagName(frame, remaining)));
  const focused = children.filter((_, index) => holdsFocus(tags[index] ?? null));
  // The focused frame's ancestors report its <iframe> as their activeElement.
  return focused.find((frame) => !focused.some((other) => other.parentFrame() === frame)) ?? null;
};

const focusedTextTarget = async (page: Page, remaining: () => number) => {
  const main = await pageAnswer(page.evaluateHandle(textTarget, null), remaining());
  if (main.asElement() || page.frames().length === 1) return main;
  await main.dispose().catch(Function.constVoid);
  const frame = await focusedChildFrame(page, remaining);
  if (frame === null) return null;
  await focusFrameChain(page, frame, remaining);
  return await pageAnswer(frame.evaluateHandle(textTarget, null), remaining());
};

// Playwright's own timeout covers finding the element, not a page that stops answering the evaluation.
// SCIENT-FORK: The agent clipboard bounds its page calls the same way.
export const pageAnswer = async <A>(answer: Promise<A>, timeout: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationTimeoutError",
            message: `The page did not answer within ${timeout}ms. Check the field before retrying.`,
            detail: { timeoutMs: timeout },
          }),
        ),
      timeout,
    );
  });
  return await Promise.race([answer, expired]).finally(() => clearTimeout(timer));
};

// Chromium can redirect a key between keydown and beforeinput. On blur, block
// that edit in the page and notify the sender without polling across processes.
const guardTyping = (target: FocusCandidate | null, timeout: number) => {
  // fill selects the requested subtree, but the editing host receives focus.
  let field = target;
  if (field?.isContentEditable && field.tagName !== "INPUT" && field.tagName !== "TEXTAREA") {
    while (field.parentElement?.isContentEditable) field = field.parentElement;
  }
  const events = new AbortController();
  const signal = AbortSignal.any([events.signal, AbortSignal.timeout(timeout)]);
  const lost = Promise.withResolvers<void>();
  const view = globalThis as unknown as EventTarget;
  let blocked = false;
  let blurred = false;
  const editable = () => !blurred && field != null && !field.disabled && !field.readOnly;
  const preventRedirect = (event: Event) => {
    if (!event.isTrusted || editable()) return;
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
    lost.resolve();
  };
  const options = { capture: true, signal };
  // Only watch for edits once fill has focused the target. Other inputs may
  // still be in use while Playwright waits for the field to become actionable.
  const arm = () => {
    view.addEventListener("keydown", preventRedirect, options);
    // A keydown that removes the field drops its character without a beforeinput.
    view.addEventListener("keypress", preventRedirect, options);
    view.addEventListener("beforeinput", preventRedirect, options);
    field?.addEventListener(
      "blur",
      () => {
        blurred = true;
        lost.resolve();
      },
      { ...options, once: true },
    );
  };
  const focused = () => field != null && field.getRootNode().activeElement === field;
  if (focused()) arm();
  else field?.addEventListener("focus", arm, { ...options, once: true });
  signal.addEventListener("abort", () => lost.resolve(), { once: true });
  return {
    lost: lost.promise,
    ready: () => !blocked && !signal.aborted && editable() && focused(),
    stop: () => {
      events.abort();
      return blocked;
    },
  };
};

// SCIENT-FORK:START — Recheck after every asynchronous step that precedes another edit.
export const type = (
  page: Page,
  input: PreviewAutomationTypeInput & TargetWait,
  assertCurrent: () => void = Function.constVoid,
) => refusingChanges(page, "text", () => typeInTarget(page, input, assertCurrent));

const typeInTarget = async (
  page: Page,
  input: PreviewAutomationTypeInput & TargetWait,
  assertCurrent: () => void,
) => {
  // SCIENT-FORK:END
  // One deadline across steps keeps the reply inside the broker's grace; Playwright reads 0 as none.
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  const locator = targetLocator(page, input);
  // SCIENT-FORK
  const held = locator && (await holdTarget(page, locator, input.locator ?? input.selector));
  // SCIENT-FORK
  if (locator !== null && input.targetWaitMs !== undefined)
    await requireTarget(
      page,
      locator,
      input,
      "attached",
      Math.min(input.targetWaitMs, remaining()),
    );
  const timeout = remaining();
  await using field =
    locator === null
      ? // A `*:focus` locator needs Playwright's utility world, which some desktop tabs never get.
        await focusedTextTarget(page, remaining)
      : await pageAnswer(locator.evaluateHandle(textTarget, input.clear, { timeout }), timeout);
  const element = field?.asElement() ?? null;
  if (!field || !element) {
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: "The target is not an enabled text field, so no text was typed.",
    });
  }
  if (locator !== null) {
    const ownerFrame = await pageAnswer(element.ownerFrame(), remaining());
    if (ownerFrame && ownerFrame !== page.mainFrame()) {
      await focusFrameChain(page, ownerFrame, remaining);
      if (!input.clear) {
        await pageAnswer(element.focus(), remaining());
      }
    }
  }

  // SCIENT-FORK
  await using kept = await held?.guard(element, remaining());

  if (input.clear && locator !== null) {
    // Pickers and sliders take a value such as 2026-01-31 only from fill, and some reject an empty one.
    const valueOnly = await pageAnswer(
      field.evaluate(
        (el) =>
          el?.tagName === "INPUT" &&
          ["color", "date", "datetime-local", "month", "range", "time", "week"].includes(
            el.type ?? "",
          ),
      ),
      remaining(),
    );
    if (valueOnly) {
      // SCIENT-FORK:START — Playwright sets the value itself, which the guard can't see coming.
      await element.waitForElementState("visible", { timeout: remaining() });
      await element.waitForElementState("editable", { timeout: remaining() });
      await kept?.check();
      assertCurrent();
      // SCIENT-FORK:END
      await element.fill(input.text, { timeout: remaining() });
      return;
    }
  }

  const guardTimeout = remaining();
  await using guard = await pageAnswer(
    field.evaluateHandle(guardTyping, guardTimeout),
    guardTimeout,
  );
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
  };
  void guard.evaluate((g) => g.lost).then(interrupt, interrupt);
  let sent = 0;
  const progress = () =>
    `Sent ${sent} of ${input.text.length} UTF-16 code units. Check the field before retrying.`;
  const lostFocus = () =>
    new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: `The target lost focus. ${progress()}`,
      // SCIENT-FORK
      detail: { failureClass: "focus_lost" },
    });
  const checkDeadline = () => {
    if (Date.now() >= deadline) {
      throw new ServerBrowserOperationError({
        tag: "PreviewAutomationTimeoutError",
        message: progress(),
        detail: { timeoutMs, reason: progress() },
      });
    }
  };
  const requireFocus = async () => {
    checkDeadline();
    const ready = await pageAnswer(
      guard.evaluate((g) => g.ready()),
      remaining(),
    );
    if (!ready) throw lostFocus();
    // SCIENT-FORK
    assertCurrent();
  };

  const stop = () => guard.evaluate((g) => g.stop());
  try {
    if (input.clear && locator !== null) {
      // SCIENT-FORK:START — fill("") deletes in whatever holds the focus, which behind a dialog is
      // another field, so check first that the target can take it.
      await element.waitForElementState("editable", { timeout: remaining() });
      assertCurrent();
      await element.selectText({ timeout: remaining() });
      await requireFocus();
      // SCIENT-FORK:END
      await element.fill("", { timeout: remaining() });
    } else if (input.clear) {
      await requireFocus();
      await page.keyboard.press("ControlOrMeta+A");
      await requireFocus();
      await page.keyboard.press("Delete");
    }

    // A single keyboard.type call cannot be cancelled when focus leaves the frame.
    for (const [key] of input.text.matchAll(/[\r\n]+|./gsu)) {
      // A document cannot intercept events routed to a different frame.
      if (sent === 0 || page.frames().length > 1) await requireFocus();
      else checkDeadline();
      if (interrupted) throw lostFocus();
      // SCIENT-FORK: Stop before the next key when a person intervenes while typing.
      assertCurrent();
      if (key[0] === "\r" || key[0] === "\n") await page.keyboard.insertText(key);
      else await page.keyboard.type(key);
      sent += key.length;
    }
  } catch (cause) {
    // Preserve the original error even if the deadline passed or the page navigated.
    await pageAnswer(stop(), 100).catch(() => undefined);
    // SCIENT-FORK
    await kept?.end();
    throw cause;
  }
  // SCIENT-FORK:START — Both guards end, whichever of them speaks.
  const redirected = await pageAnswer(stop(), remaining());
  await kept?.end();
  if (redirected) throw lostFocus();
  // SCIENT-FORK:END
};

export const hover = async (
  page: Page,
  input: PreviewAutomationHoverInput,
  pointer?: PointerReporter,
  // SCIENT-FORK
  assertCurrent: () => void = Function.constVoid,
) => {
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  const locator = targetLocator(page, input);
  try {
    // SCIENT-FORK
    const held =
      locator && (await holdTarget(page, locator, input.locator ?? input.selector, "hover"));
    await pointAt(pointer, "move", page, locator, input, remaining);
    // SCIENT-FORK
    assertCurrent();
    // SCIENT-FORK
    if (held === null) {
      await page.mouse.move(input.x ?? 0, input.y ?? 0);
      return;
    }
    // SCIENT-FORK:START
    await refusingChanges(page, "hover", () =>
      held.act(remaining, async (element, guard) => {
        await element.waitForElementState("visible", { timeout: remaining() });
        await element.waitForElementState("stable", { timeout: remaining() });
        await guard.check();
        assertCurrent();
        return element.hover({ timeout: remaining() });
      }),
    );
    // SCIENT-FORK:END
  } catch (cause) {
    throw locator === null ? cause : await namedTargetTimeout("hover", locator, cause);
  }
};

// SCIENT-FORK:START
/** Waits until a <select> can take `values`, `waitMs` passed or it left. Serialized. */
const optionsShown = async (
  node: unknown,
  { values, waitMs }: { readonly values: ReadonlyArray<string>; readonly waitMs: number },
) => {
  const element = node as {
    readonly isConnected: boolean;
    matches(selector: string): boolean;
    closest(selector: string): unknown;
    checkVisibility(options: object): boolean;
    getBoundingClientRect(): { readonly width: number; readonly height: number };
    readonly options: ArrayLike<{
      readonly value: string;
      readonly label: string;
      matches(selector: string): boolean;
    }>;
  };
  const until = performance.now() + waitMs;
  const visible = () => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && element.checkVisibility({ visibilityProperty: true });
  };
  // Together: a page may disable or hide it while its options load, or empty it as it enables it.
  const shown = () =>
    visible() &&
    !element.matches(":disabled") &&
    element.closest("[aria-disabled=true]") === null &&
    values.every((value) =>
      Array.from(element.options).some(
        (option) =>
          (option.value === value || option.label.trim() === value.trim()) &&
          !option.matches(":disabled"),
      ),
    );
  while (element.isConnected && !shown() && performance.now() < until)
    await new Promise((resolve) => setTimeout(resolve, 50));
};
// SCIENT-FORK:END

export const select = async (
  page: Page,
  input: PreviewAutomationSelectInput,
  // SCIENT-FORK
  assertCurrent: () => void = Function.constVoid,
): Promise<PreviewAutomationSelectResult> => {
  // SCIENT-FORK:START — Its caller's clock, so its several waits end together in time.
  const deadline = performance.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, Math.floor(deadline - performance.now()));
  // SCIENT-FORK:END
  const locator = targetLocator(page, input)!;
  // SCIENT-FORK
  const held = await holdTarget(page, locator, input.locator ?? input.selector);
  const options = await locator.evaluate(
    (element) =>
      element.tagName === "SELECT"
        ? Array.from(
            (element as unknown as { options: ArrayLike<{ value: string; label: string }> })
              .options,
            ({ value, label }) => ({ value, label }),
          )
        : null,
    undefined,
    { timeout: remaining() },
  );
  if (options === null)
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTargetNotEditableError",
      message: "This element is not a <select>. Click a custom dropdown, then click its option.",
    });
  // A label match passes value and label: options can share a value, and Playwright matches labels
  // whitespace-normalized, so either alone can pick an earlier option.
  const choices = input.values.map((entry) => {
    if (options.some((option) => option.value === entry)) return { value: entry };
    const option =
      options.find((option) => option.label === entry) ??
      options.find((option) => option.label.trim() === entry.trim());
    return option && { value: option.value, label: option.label };
  });
  const resolved = choices.filter((choice) => choice !== undefined);
  // SCIENT-FORK: Do not select if the person acted during option lookup.
  assertCurrent();
  // Playwright takes all strings or all objects, so an option not loaded yet sends resolved ones as values.
  // SCIENT-FORK:START — Playwright sets the choice itself, which no guard sees coming, so its
  // waits are done first and the target is compared just before.
  const wanted =
    resolved.length === choices.length
      ? resolved
      : choices.map((choice, index) => choice?.value ?? input.values[index]!);
  return {
    selected: await refusingChanges(page, "choice", () =>
      held.act(remaining, async (element, guard) => {
        await element.waitForElementState("visible", { timeout: remaining() });
        await pageAnswer(
          // Playwright's own look says which option is missing, so it keeps some time.
          element.evaluate(optionsShown, { values: input.values, waitMs: remaining() - 250 }),
          remaining(),
        );
        await guard.check();
        assertCurrent();
        return element.selectOption(wanted, { timeout: remaining() });
      }),
    ),
  };
  // SCIENT-FORK:END
};

export const drag = async (
  page: Page,
  input: PreviewAutomationDragInput,
  pointer?: PointerReporter,
  // SCIENT-FORK
  assertCurrent: () => void = Function.constVoid,
) => {
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  const source = targetLocator(page, { locator: input.source })!;
  const target = targetLocator(page, { locator: input.target })!;
  // SCIENT-FORK:START
  const time = new CheckTime();
  const held = await Promise.all([
    holdTarget(page, source, input.source, "press", time),
    holdTarget(page, target, input.target, "drop", time),
  ]);
  // SCIENT-FORK:END
  await pointAt(pointer, "move", page, source, {}, remaining);
  // SCIENT-FORK
  await using drop = await refusingChanges(page, "drag", () => held[1].guardNow(remaining()));
  // SCIENT-FORK
  await using press = await refusingChanges(page, "drag", () => held[0].guardNow(remaining()));
  // SCIENT-FORK
  assertCurrent();
  // Observe drag rejection immediately; an unhandled rejection during cursor movement exits the server.
  // Chromium delivers a single move before dragstart; steps give the page mousemoves during the drag.
  const dragFailure = source.dragTo(target, { timeout: remaining(), steps: 5 }).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  if (pointer) {
    const end = await target.boundingBox({ timeout: remaining() }).catch(() => null);
    if (end) await pointer({ x: end.x + end.width / 2, y: end.y + end.height / 2 }, "move");
  }
  const failure = await dragFailure;
  // SCIENT-FORK
  await refusingChanges(page, "drag", async () => {
    await press?.end();
    await drop?.end();
  });
  if (failure) throw failure.error;
};

export const setInputFiles = async (
  page: Page,
  input: PreviewAutomationUploadInput,
  // SCIENT-FORK:START — Chrome sends the files' contents.
  files: Parameters<Locator["setInputFiles"]>[0] = [...input.paths],
  assertCurrent: () => void = Function.constVoid,
  // SCIENT-FORK:END
) => {
  const locator = targetLocator(page, input);
  if (locator === null) return false;
  // SCIENT-FORK:START
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  const held = await holdTarget(page, locator, input.locator ?? input.selector);
  await refusingChanges(page, "upload", () =>
    held.act(remaining, (element) => {
      assertCurrent();
      return element.setInputFiles(files, { timeout: remaining() });
    }),
  );
  // SCIENT-FORK:END
  return true;
};

export const press = async (
  page: Page,
  input: PreviewAutomationPressInput,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) => {
  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  if (page.frames().length > 1 && !holdsFocus(await activeTagName(page.mainFrame(), remaining))) {
    const frame = await focusedChildFrame(page, remaining);
    if (frame !== null) await focusFrameChain(page, frame, remaining);
  }
  if (Date.now() >= deadline) {
    const reason = "The page did not say in time where the focus is, so the key was not pressed.";
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationTimeoutError",
      message: reason,
      detail: { reason },
    });
  }
  const pressed = page.keyboard.press([...(input.modifiers ?? []), input.key].join("+"));
  await orDialog(page, pressed, () => {
    interruptedPresses.set(page, pressed.then(Function.constVoid, Function.constVoid));
  });
};

// SCIENT-FORK:START — Scroll with real wheel input at the target, so canvas apps such as Google
// Sheets, which ignore scrollBy, scroll too. Reports how far the scrollers under it moved.
const SCROLL_SETTLE_POLL_MS = 50;
// A smooth scroll starts within a frame or two; one that hasn't by then is not coming.
const SCROLL_START_MS = 300;
const SCROLL_SETTLE_MAX_MS = 1_500;

type Scrollable = {
  readonly scrollLeft: number;
  readonly scrollTop: number;
  readonly scrollWidth: number;
  readonly scrollHeight: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly parentElement: Scrollable | null;
};

// Serialized into the page's main world, so it must not reference module scope.
const scrollersAt = (point: { readonly x: number; readonly y: number } | null) => {
  // The server compiles without DOM types; this runs in a document.
  const view = globalThis as unknown as {
    readonly innerWidth: number;
    readonly innerHeight: number;
    readonly document: {
      readonly scrollingElement: Scrollable | null;
      elementFromPoint(x: number, y: number): Scrollable | null;
    };
  };
  const at = point ?? { x: view.innerWidth / 2, y: view.innerHeight / 2 };
  const scrolls = (node: Scrollable) =>
    node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth;
  const elements: Array<Scrollable> = [];
  for (let node = view.document.elementFromPoint(at.x, at.y); node; node = node.parentElement) {
    if (scrolls(node)) elements.push(node);
  }
  // The page's own scroller, even when the point is over no element.
  const page = view.document.scrollingElement;
  if (page && scrolls(page) && !elements.includes(page)) elements.push(page);
  return { at, elements };
};

const scrolledBy = (
  before: ReadonlyArray<readonly [number, number]>,
  after: ReadonlyArray<readonly [number, number]>,
) =>
  before.reduce(
    (moved, [left, top], index) => ({
      x: moved.x + (after[index]![0] - left),
      y: moved.y + (after[index]![1] - top),
    }),
    { x: 0, y: 0 },
  );

// SCIENT-FORK: Chrome's locator wait must fit the remaining action budget.
export const scroll = async (
  page: Page,
  input: PreviewAutomationScrollInput,
  timeout?: number,
  pointer?: PointerReporter,
  assertCurrent: () => void = Function.constVoid,
): Promise<PreviewAutomationScrollResult> => {
  const deadline = Date.now() + (timeout ?? DEFAULT_TIMEOUT_MS);
  const remaining = () => Math.max(1, deadline - Date.now());
  await interruptedPressReleased(page, remaining);
  const locator = targetLocator(page, input);
  if (locator !== null && isRef(input.locator ?? input.selector)) await requireRefShown(locator);
  const aimed =
    locator !== null || input.x !== undefined
      ? await targetPoint(page, locator, input, remaining)
      : null;
  await using scrollers = await pageAnswer(page.evaluateHandle(scrollersAt, aimed), remaining());
  const positions = (timeoutMs: number) =>
    pageAnswer(
      scrollers.evaluate(({ elements }) =>
        elements.map((element) => [element.scrollLeft, element.scrollTop] as const),
      ),
      timeoutMs,
    );
  const [at, before] = await Promise.all([
    pageAnswer(
      scrollers.evaluate(({ at }) => at),
      remaining(),
    ),
    positions(remaining()),
  ]);
  await pointer?.(at, "move");
  assertCurrent();
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(input.deltaX ?? 0, input.deltaY ?? 0);
  // A wheel scroll can animate after the input is handled; report where it comes to rest.
  const settleBy = Math.min(deadline, Date.now() + SCROLL_SETTLE_MAX_MS);
  const startBy = Date.now() + SCROLL_START_MS;
  let last = before;
  let started = false;
  try {
    while (before.length > 0 && Date.now() < settleBy) {
      await new Promise((resolve) => setTimeout(resolve, SCROLL_SETTLE_POLL_MS));
      const now = await positions(Math.max(1, settleBy - Date.now()));
      const moving = now.some(([x, y], index) => x !== last[index]![0] || y !== last[index]![1]);
      last = now;
      started ||= moving;
      if (!moving && (started || Date.now() >= startBy)) break;
    }
  } catch {
    // The wheel was sent; a page that navigated or stopped answering reports the last reading.
  }
  const moved = scrolledBy(before, last);
  return moved.x === 0 && moved.y === 0 ? {} : { scrolled: moved };
};
// SCIENT-FORK:END

const UNRESPONSIVE_SCRIPT_PROBE_MS = 1_000;

/**
 * A same-site navigation reuses the renderer, so it never commits while a page script holds it.
 * Call before starting the navigation: Chrome does not deliver a terminate once one is pending.
 */
export const stopUnresponsiveScript = async (
  cdp: CDPSession,
  budgetMs = Infinity,
  // SCIENT-FORK
  assertCurrent: () => void = Function.constVoid,
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answered = cdp.send("Runtime.evaluate", { expression: "0" }).then(
    () => true,
    () => true,
  );
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.min(budgetMs, UNRESPONSIVE_SCRIPT_PROBE_MS));
  });
  const responsive = await Promise.race([answered, expired]).finally(() => clearTimeout(timer));
  // Not awaited: a renderer blocked on something other than script may never acknowledge it.
  // SCIENT-FORK: Stop or a takeover may have arrived while the probe waited.
  if (!responsive) {
    assertCurrent();
    void cdp.send("Runtime.terminateExecution").catch(Function.constVoid);
  }
};

// SCIENT-FORK:START — A script still running at the limit keeps running, and its result is kept.
/** The parts of a CDP `Runtime.evaluate` answer read here. */
interface EvaluateAnswer {
  readonly result: { readonly value?: unknown; readonly description?: string | undefined };
  readonly exceptionDetails?:
    | {
        readonly text: string;
        readonly scriptId?: string | undefined;
        readonly stackTrace?: unknown;
        readonly exception?:
          | { readonly className?: string | undefined; readonly description?: string | undefined }
          | undefined;
      }
    | undefined;
}

/**
 * Scripts still running after the call that started them returned, per tab session, until a
 * call claims the result. The session ends with its tab, and so do its jobs.
 */
const evaluationJobs = new WeakMap<CDPSession, Map<string, Promise<EvaluateAnswer>>>();
const MAX_EVALUATION_JOBS = 16;
// Before the limit, how long a busy page has to answer; one that doesn't is running a script that
// blocks it, which is stopped as before.
const JOB_PROBE_MS = 500;
// A page that is only waiting answers in milliseconds, but not in the one or two a nearly spent
// limit leaves. Less than this would call it busy, and its script stopped and lost.
const JOB_PROBE_MIN_MS = 200;

/** The server browser's broker shows a timeout's `reason`; Chrome's shows its message. */
const evaluationTimeout = (timeoutMs: number, reason: string) =>
  new ServerBrowserOperationError({
    tag: "PreviewAutomationTimeoutError",
    message: `Evaluation timed out after ${timeoutMs}ms. ${reason}`,
    detail: { timeoutMs, reason },
  });

/**
 * Runs a page script, or waits for one still running as `jobId`. At the limit, a script that
 * blocks the page is stopped, so it cannot hold the tab's control queue; one the page is waiting
 * on keeps running and is answered with a job id to wait on. `caller` aborts when nobody waits for
 * the answer, which ends the wait as the limit does.
 */
export const evaluate = async (
  page: Page,
  cdp: CDPSession,
  input: PreviewAutomationEvaluateInput,
  timeoutMs: number,
  // SCIENT-FORK: Recheck the original owner before retrying in console mode.
  assertCurrent: () => void = Function.constVoid,
  caller?: AbortSignal,
) => {
  caller?.throwIfAborted();
  const jobs = evaluationJobs.get(cdp) ?? new Map<string, Promise<EvaluateAnswer>>();
  evaluationJobs.set(cdp, jobs);
  let timedOut = false;
  let evaluation: Promise<EvaluateAnswer>;
  let jobId = input.jobId;
  if (jobId !== undefined) {
    const job = jobs.get(jobId);
    if (job === undefined)
      throw new ServerBrowserOperationError({
        tag: "PreviewAutomationExecutionError",
        message: `No script runs as job ${JSON.stringify(jobId)} in this tab. A job's result is given once, and closing the tab ends its jobs.`,
      });
    evaluation = job;
  } else {
    const expression = input.expression ?? "";
    const params = {
      expression,
      awaitPromise: input.awaitPromise ?? true,
      returnByValue: true,
    };
    // The devtools console's replMode allows top-level await but returns a trailing promise unawaited,
    // so it only retries what the page's parser rejected. A parse error has a scriptId but no stack and
    // ran nothing; a browser-internal rejection has neither.
    const runEvaluation = async (options: typeof params & { replMode?: true }) => {
      const response = await cdp.send("Runtime.evaluate", options);
      // Chromium can return handles for thrown objects even with returnByValue.
      // Release them on arrival, including replies that arrive after the deadline.
      const handles = new Set([
        response.result.objectId,
        response.exceptionDetails?.exception?.objectId,
      ]);
      for (const objectId of handles) {
        if (objectId !== undefined)
          void cdp.send("Runtime.releaseObject", { objectId }).catch(Function.constVoid);
      }
      return response;
    };
    evaluation = runEvaluation(params).then((classic) => {
      const failure = classic.exceptionDetails;
      const unparsed =
        failure?.exception?.className === "SyntaxError" &&
        failure.scriptId !== undefined &&
        failure.stackTrace === undefined;
      if (!unparsed || timedOut || caller?.aborted || !expression.includes("await")) return classic;
      assertCurrent();
      return runEvaluation({ ...params, replMode: true });
    });
    void evaluation.catch(Function.constVoid);
  }
  const settled = evaluation.then(
    () => "settled" as const,
    () => "settled" as const,
  );
  const probeMs = Math.min(JOB_PROBE_MS, Math.max(JOB_PROBE_MIN_MS, Math.floor(timeoutMs / 2)));
  const limit = Promise.withResolvers<"limit">();
  const reachLimit = () => limit.resolve("limit");
  const timer = setTimeout(reachLimit, Math.max(0, timeoutMs - probeMs));
  caller?.addEventListener("abort", reachLimit, { once: true });
  const dialogPending = (): never => {
    timedOut = true;
    throw new BrowserControlInterrupted({
      message: "A browser dialog is pending. Read preview_status and use preview_dialog first.",
      reason: "dialogPending",
    });
  };
  const reached = await orDialog(
    page,
    Promise.race([settled, limit.promise]),
    dialogPending,
  ).finally(() => {
    clearTimeout(timer);
    caller?.removeEventListener("abort", reachLimit);
  });
  if (reached === "limit") {
    const probe = Promise.withResolvers<"blocked">();
    const probeTimer = setTimeout(() => probe.resolve("blocked"), probeMs);
    const answered = cdp.send("Runtime.evaluate", { expression: "0" }).then(
      () => "responsive" as const,
      () => "blocked" as const,
    );
    // The script may still finish while the page answers.
    const state = await orDialog(
      page,
      Promise.race([settled, answered, probe.promise]),
      dialogPending,
    ).finally(() => clearTimeout(probeTimer));
    // A job the page was waiting on may be busy between awaits; only a new script is stopped.
    if (state === "blocked" && jobId === undefined) {
      timedOut = true;
      // Stops a busy script; the call it answers settles unread.
      void cdp.send("Runtime.terminateExecution").catch(Function.constVoid);
      throw evaluationTimeout(
        timeoutMs,
        "The script kept the page busy, so it was stopped. Split the work, or await between parts, so the page can answer.",
      );
    }
    // Nobody hears a cancelled call: its script gets no job, and a job it waited on keeps its result.
    caller?.throwIfAborted();
    if (state !== "settled") {
      if (jobId === undefined) {
        jobId = NodeCrypto.randomUUID().slice(0, 8);
        jobs.set(jobId, evaluation);
        // The oldest unclaimed job gives way, so a tab cannot hold results without bound.
        for (const old of [...jobs.keys()].slice(0, -MAX_EVALUATION_JOBS)) jobs.delete(old);
      }
      throw evaluationTimeout(
        timeoutMs,
        `The script keeps running in the page. Wait for its result with preview_evaluate({jobId: "${jobId}", timeoutMs}) on the same tab.`,
      );
    }
  }
  // Cancellation can race the settled branch too. A cancelled waiter claims nothing.
  caller?.throwIfAborted();
  if (jobId !== undefined) jobs.delete(jobId);
  const result = await evaluation;
  // SCIENT-FORK:END
  if (result.exceptionDetails) {
    const { exception, text } = result.exceptionDetails;
    // A thrown string, boolean or null has a value but no description.
    const thrown = exception && "value" in exception ? `${text} ${exception.value}` : text;
    throw new ServerBrowserOperationError({
      tag: "PreviewAutomationExecutionError",
      message: exception?.description ?? thrown,
      // SCIENT-FORK: the page reported the script's own exception, a fact analytics keep.
      detail: { failureClass: "script_exception" },
    });
  }
  // SCIENT-FORK: any size; the preview_evaluate tool writes a large result to a file.
  return "value" in result.result ? result.result.value : (result.result.description ?? null);
};

const frameHasText = (frame: Frame, text: string) =>
  frame
    .evaluate(`(document.body?.innerText ?? "").includes(${JSON.stringify(text)})`)
    .then((found) => found === true);

// A document can't tell that the <iframe> around it is hidden, and innerText then still returns its text.
const isFrameVisible = async (page: Page, frame: Frame) => {
  for (let current: Frame | null = frame; current && current !== page.mainFrame();) {
    await using element = await current.frameElement();
    if (!(await element.isVisible())) return false;
    current = current.parentFrame();
  }
  return true;
};

// A navigation can destroy a context mid-check; that counts as not yet.
const showsText = async (page: Page, text: string) => {
  if (await frameHasText(page.mainFrame(), text).catch(() => false)) return true;
  const found = await Promise.all(
    page
      .frames()
      .filter((frame) => frame !== page.mainFrame())
      .map((frame) =>
        // A frame that never answers must not keep the other conditions from being checked again.
        answered(
          frameHasText(frame, text).then((has) => has && isFrameVisible(page, frame)),
          FRAME_TEXT_PROBE_MS,
        ),
      ),
  );
  return found.includes(true);
};

export const waitFor = async (
  page: Page,
  input: PreviewAutomationWaitForInput,
  // SCIENT-FORK: Aborts when nobody waits for the answer.
  caller?: AbortSignal,
) => {
  // SCIENT-FORK
  caller?.throwIfAborted();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const locator = targetLocator(page, input);
  const { text, urlIncludes } = input;
  const checks: Array<() => Promise<boolean>> = [];
  if (locator !== null) checks.push(async () => (await locator.count()) > 0);
  if (text !== undefined) {
    checks.push(() => showsText(page, text));
  }
  if (urlIncludes !== undefined) checks.push(async () => page.url().includes(urlIncludes));
  // `count()` and `evaluate()` take no timeout; a stalled check would hold the tab's control queue.
  let timer: ReturnType<typeof setTimeout> | undefined;
  // SCIENT-FORK
  let abandon = Function.constVoid;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ServerBrowserOperationError({
            tag: "PreviewAutomationTimeoutError",
            message: `Waited ${timeoutMs}ms without every condition holding.`,
          }),
        ),
      timeoutMs,
    );
    // SCIENT-FORK:START
    abandon = () => reject(caller?.reason);
    caller?.addEventListener("abort", abandon, { once: true });
    // SCIENT-FORK:END
  });
  try {
    // SCIENT-FORK: A short wait can use its ordinary condition checks. A longer
    // wait can diagnose a missing ref early, within the same cancellation and time limit.
    if (locator && isRef(input.locator ?? input.selector) && timeoutMs > REF_RETURN_MS)
      await Promise.race([requireRefShown(locator), expired]);
    for (;;) {
      const results = await Promise.race([Promise.all(checks.map((check) => check())), expired]);
      if (results.every(Boolean)) return;
      await Promise.race([new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS)), expired]);
    }
  } finally {
    clearTimeout(timer);
    // SCIENT-FORK
    caller?.removeEventListener("abort", abandon);
  }
};

// SCIENT-FORK:START — A navigation already under way may commit before the one asked for.
const withoutHash = (url: string) => url.replace(/#.*/s, "");
const isMainNavigation = (page: Page, request: Request) => {
  try {
    return request.isNavigationRequest() && request.frame() === page.mainFrame();
  } catch {
    // Playwright throws for a request made before its frame exists.
    return false;
  }
};

/**
 * Goes to `url` and returns once it commits. When the page it leaves was already moving on, as in
 * a redirect, that page can commit first. Playwright then calls this navigation interrupted
 * though Chromium goes on with it, so its own commit or failure decides.
 */
export const goTo = async (page: Page, url: string, timeout: number) => {
  const deadline = performance.now() + timeout;
  const wanted = withoutHash(URL.parse(url)?.href ?? url);
  const stop = new AbortController();
  let requested: Request | undefined;
  const outcome = Promise.withResolvers<"committed" | "failed" | "expired">();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onFailed = (request: Request) => {
    if (request !== requested) return;
    outcome.resolve("failed");
    stop.abort();
  };
  const onRequest = (request: Request) => {
    if (!isMainNavigation(page, request)) return;
    const from = request.redirectedFrom?.();
    if (requested) {
      if (from === requested) requested = request;
      return;
    }
    if (from || withoutHash(request.url()) !== wanted) return;
    requested = request;
    // Only the response attached to this commit identifies the document. A matching
    // address alone can be a fragment change, a reload or a different navigation.
    const watch = async () => {
      while (!stop.signal.aborted && performance.now() < deadline) {
        const response = await page.waitForNavigation({
          waitUntil: "commit",
          signal: stop.signal,
          timeout: 0,
          url: (at) =>
            requested !== undefined && withoutHash(at.href) === withoutHash(requested.url()),
        });
        if (response?.request() === requested) {
          outcome.resolve("committed");
          return;
        }
      }
    };
    // Playwright may reject before the matching requestfailed event carries the cause.
    void watch().catch(Function.constVoid);
  };
  page.on("request", onRequest);
  page.on("requestfailed", onFailed);
  try {
    await page.goto(url, { timeout, waitUntil: "commit" });
  } catch (cause) {
    const interrupted =
      cause instanceof Error && cause.message.includes("is interrupted by another navigation");
    if (!interrupted || !requested) throw cause;
    timer = setTimeout(() => outcome.resolve("expired"), Math.max(0, deadline - performance.now()));
    const result = await outcome.promise;
    if (result === "committed") return;
    if (result === "expired")
      throw new DOMException(`page.goto: Timeout ${timeout}ms exceeded.`, "TimeoutError");
    const failure = requested.failure();
    if (failure && !failure.errorText.includes("ERR_ABORTED"))
      throw new Error(`page.goto: ${failure.errorText}`, { cause });
    throw cause;
  } finally {
    clearTimeout(timer);
    stop.abort();
    page.off("request", onRequest);
    page.off("requestfailed", onFailed);
  }
};
// SCIENT-FORK:END

const NET_ERROR_CODES: Readonly<Record<string, number>> = {
  ERR_FAILED: -2,
  ERR_TIMED_OUT: -7,
  ERR_CONNECTION_CLOSED: -100,
  ERR_CONNECTION_RESET: -101,
  ERR_CONNECTION_REFUSED: -102,
  ERR_NAME_NOT_RESOLVED: -105,
  ERR_INTERNET_DISCONNECTED: -106,
  ERR_ADDRESS_UNREACHABLE: -109,
  ERR_CERT_AUTHORITY_INVALID: -202,
  ERR_EMPTY_RESPONSE: -324,
};

export const parseNetError = (errorText: string) => {
  // Names can hold digits, as in ERR_HTTP2_PROTOCOL_ERROR.
  const description = /ERR_[A-Z\d_]+/.exec(errorText)?.[0] ?? errorText;
  return { description, code: NET_ERROR_CODES[description] ?? -2 };
};

/** How long a recorded agent cursor eases toward its target; actions wait for it before dispatching. */
export const RECORDING_CURSOR_GLIDE_MS = 300;

const recordingTemplate = rawAsset("preview/recordingEncoder.raw.js");

export const recordingEncoderScript = (frameRate: BrowserRecordingFrameRate) =>
  recordingTemplate.replace("__options__", () =>
    JSON.stringify({
      frameRate,
      glideMs: RECORDING_CURSOR_GLIDE_MS,
      maxBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    }),
  );
