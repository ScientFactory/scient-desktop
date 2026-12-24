import { render as _fixtureRender } from "../../../test/render";
import type { ComponentProps, ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatMarkdownClipboardPayload } from "@t3tools/shared/markdownClipboard";
import { messageCopyHtml } from "./messageCopyHtml";

vi.mock("~/state/server", async (original) => {
  const actual = await original<typeof import("~/state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => "render-server-config",
    },
  };
});
vi.mock("@effect/atom-react", async (original) => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    ...(await original()),
    useAtomValue: (atom: unknown) =>
      atom === "render-server-config" ? null : AsyncResult.initial(),
    useAtomRefresh: () => vi.fn(),
  };
});
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  Link: ({ children, className, "aria-label": label }: ComponentProps<"a">) => (
    <a href="#source" className={className} aria-label={label}>
      {children}
    </a>
  ),
}));
vi.mock("~/hooks/useTheme", async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }),
}));
vi.mock("~/hooks/useSettings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/hooks/useSettings")>();
  const settings = actual.getClientSettings();
  return {
    ...actual,
    useClientSettings: (select?: (value: typeof settings) => unknown) =>
      select ? select(settings) : settings,
  };
});

vi.mock("~/state/use-atom-query-runner", async (original) => ({
  ...(await original()),
  useAtomQueryRunner: () => vi.fn(),
}));
vi.mock("~/state/use-atom-command", async (original) => ({
  ...(await original()),
  useAtomCommand: () => vi.fn(),
}));
vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  usePreparedConnection: () => ({ _tag: "None" }),
  useEnvironmentScope: () => false,
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original()),
  readThreadShell: () => null,
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("~/remoteOpen", async (original) => ({
  ...(await original()),
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }),
}));
vi.mock("~/editorPreferences", async (original) => ({
  ...(await original()),
  useOpenInPreferredEditor: () => vi.fn(),
  usePreferredEditor: () => [null, vi.fn()],
}));
vi.mock("~/lib/openPullRequestLink", async (original) => ({
  ...(await original()),
  findProjectOnChangeRequestHost: () => undefined,
  parseChangeRequestUrl: () => null,
  resolvePullRequestPreviewTarget: () => null,
  useOpenChangeRequestLink: () => vi.fn(),
}));

import ChatMarkdown from "~/components/ChatMarkdown";

const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, blockquote, ul, ol, li, table, th, td, pre";

async function _cleanupFixture0(_fixture: _Fixture) {
  window.getSelection()?.removeAllRanges();
}

interface Profile {
  readonly lineBreaks: boolean;
  readonly parseRawHtml: boolean;
}

const ASSISTANT: Profile = { lineBreaks: false, parseRawHtml: true };
const USER: Profile = { lineBreaks: true, parseRawHtml: false };

/**
 * Block tags with their resolved direction, then the left-to-right islands
 * (code, math, links, paths) in order. Heading levels follow chat's display
 * offset, so only "heading" is compared.
 */
function signature(html: string): string[] {
  const container = document.createElement("div");
  container.innerHTML = html;
  const blocks = [...container.querySelectorAll(BLOCK_SELECTOR)].map((block) => {
    const tag = /^H[1-6]$/u.test(block.tagName) ? "heading" : block.tagName.toLowerCase();
    const code = block.tagName === "PRE" ? `:${block.textContent ?? ""}` : "";
    return `${tag}:${block.getAttribute("dir") ?? "-"}${code}`;
  });
  const islands = [...container.querySelectorAll('span[dir="ltr"][style*="unicode-bidi"]')].map(
    (island) => `island:${island.textContent ?? ""}`,
  );
  return [...blocks, ...islands];
}

/** What chat displays, copied whole through the selection route. */
async function chatRender(_fixture: _Fixture, markdown: string, profile: Profile): Promise<string> {
  const host = await _nativeContainer(
    _fixture,
    <ChatMarkdown
      cwd="/workspace"
      text={markdown}
      lineBreaks={profile.lineBreaks}
      parseRawHtml={profile.parseRawHtml}
    />,
  );

  const range = document.createRange();
  range.selectNodeContents(host.querySelector(".chat-markdown")!);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const html = chatMarkdownClipboardPayload(selection)!.html;
  host.remove();
  return html;
}

/** The Copy message button's rendering of the same Markdown, with no row mounted. */
function clipboardRender(markdown: string, profile: Profile): string {
  const anchor = document.body.appendChild(document.createElement("button"));
  const html = messageCopyHtml({ anchor, messageId: "unmounted", markdown, ...profile })!;
  anchor.remove();
  return html;
}

const CASES: ReadonlyArray<readonly [string, string, Profile]> = [
  [
    "text fences with metadata",
    [
      "קובץ טקסט:",
      "",
      "```text dir=ltr",
      "שלום עולם",
      "```",
      "",
      '```text title="notes.txt"',
      "שלום עולם",
      "```",
      "",
      "```text",
      "שלום עולם",
      "```",
    ].join("\n"),
    ASSISTANT,
  ],
  [
    "tables",
    "| שם | תיאור |\n| --- | --- |\n| טיפול | תרופה |\n\nטקסט.\n\n| Term | Value |\n| --- | ---: |\n| Dose | 5 mg |",
    ASSISTANT,
  ],
  ["user raw html stays text", "שלום <b>לא מודגש</b> וסוף.", USER],
];

describe("Copy message rendering parity with chat", () => {
  it.each(CASES)(
    "matches chat's blocks, directions, and islands: %s",
    async (_name, markdown, profile) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

      expect(signature(clipboardRender(markdown, profile))).toEqual(
        signature(await chatRender(_fixture, markdown, profile)),
      );
    },
  );
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;

async function _nativeContainer(_fixture: _Fixture, ui: ReactNode): Promise<HTMLElement> {
  const screen = _fixture.stack.use(await _fixtureRender(ui, { router: false }));
  return screen.container;
}
