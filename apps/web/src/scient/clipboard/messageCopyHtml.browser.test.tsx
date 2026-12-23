import { render as _fixtureRender, type Screen, act } from "../../../test/render";
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  decodeComposerContextClipboardHtml,
} from "@t3tools/shared/composerContextClipboard";
import { type ReactNode } from "react";

import { describe, expect, it, vi } from "vite-plus/test";

import { MessageCopyButton } from "~/components/chat/MessageCopyButton";
import { messageCopyHtml } from "./messageCopyHtml";

/** Rows the mocked list leaves unmounted, as LegendList does for rows out of view. */
const virtualized = vi.hoisted(() => ({ rowIds: new Set<string>() }));
vi.mock("@legendapp/list/react", () => ({
  useSyncLayout: () => () => {},
  LegendList: (props: {
    data: Array<{ id: string }>;
    keyExtractor: (item: { id: string }) => string;
    renderItem: (args: { item: { id: string } }) => ReactNode;
    ListHeaderComponent?: ReactNode;
    ListFooterComponent?: ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data
        .filter((item) => !virtualized.rowIds.has(props.keyExtractor(item)))
        .map((item) => (
          <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
        ))}
      {props.ListFooterComponent}
    </div>
  ),
}));
vi.mock("@pierre/diffs/react", () => ({ FileDiff: () => null }));
vi.mock("~/components/DiffWorkerPoolProvider", () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("~/components/ui/anchoredCopyToast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/components/ui/anchoredCopyToast")>()),
  showAnchoredCopySuccessToast: () => {},
  showAnchoredCopyErrorToast: () => {},
}));

const CONTEXT_FRAGMENT = JSON.stringify({
  version: 1,
  source: { environmentId: "environment-local", messageId: "m-3" },
  records: [],
});

interface ClipboardWrite {
  readonly text: string;
  readonly html: string | null;
  readonly flavors: ReadonlyArray<string>;
}

async function _setupFixture0(_fixture: _Fixture) {
  _fixture.stack.use(
    vi.spyOn(navigator.clipboard, "write").mockImplementation(async (items) => {
      const item = items[0]!;
      _fixture.writes.push({
        text: await (await item.getType("text/plain")).text(),
        html: item.types.includes("text/html")
          ? await (await item.getType("text/html")).text()
          : null,
        flavors: [...item.types].toSorted(),
      });
    }),
  );
  _fixture.stack.use(
    vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
      _fixture.writeTexts.push(text);
    }),
  );
  _fixture.host = document.createElement("div");
  document.body.append(_ownDOM(_fixture, _fixture.host));
}

async function _cleanupFixture1(_fixture: _Fixture) {
  virtualized.rowIds.clear();
  await act(async () => await _fixture.root0?.unmount());
  _fixture.root0 = null;
  _clearOwnedDOM(_fixture);
  vi.unstubAllGlobals();
}

async function click(_fixture: _Fixture, button: HTMLButtonElement) {
  const previousWrites = _fixture.writes.length + _fixture.writeTexts.length;
  await act(async () => {
    button.click();
  });
  await expect
    .poll(() => _fixture.writes.length + _fixture.writeTexts.length)
    .toBe(previousWrites + 1);
}

function parse(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  return container;
}

describe("messageCopyHtml", () => {
  const ASSISTANT_PROFILE = { lineBreaks: false, parseRawHtml: true } as const;

  function renderedRow(
    _fixture: _Fixture,
    messageId: string,
    body: string,
    dir = "rtl",
  ): HTMLElement {
    const row = document.createElement("div");
    row.setAttribute("data-timeline-row-kind", "message");
    row.setAttribute("data-message-id", messageId);
    row.innerHTML = `<div class="chat-markdown" dir="${dir}" data-scient-content-direction="${dir}">${body}</div>`;
    document.body.append(_ownDOM(_fixture, row));
    return row;
  }

  function detachedAnchor(_fixture: _Fixture): HTMLButtonElement {
    return document.body.appendChild(_ownDOM(_fixture, document.createElement("button")));
  }

  it("renders the message when its row is not mounted", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const html = messageCopyHtml({
      anchor: detachedAnchor(_fixture),
      messageId: "missing",
      markdown: "שלום עולם.",
      ...ASSISTANT_PROFILE,
    });
    expect(parse(html!).querySelector("p")?.getAttribute("style")).toBe(
      "direction:rtl;text-align:right",
    );
  });

  it("keeps every chip, collapsed details body, and diagram source from the Markdown", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const markdown = [
      "ראו את [app.ts](t3-context://mention-1) ואת `notes/plan.md` ואת @src/data.csv.",
      "",
      "<details>",
      "<summary>פרטים נוספים</summary>",
      "",
      "גוף מוסתר של הפרטים.",
      "",
      "</details>",
      "",
      "```mermaid",
      "graph TD; A-->B",
      "```",
      "",
      "```vega-lite",
      '{"mark":"bar"}',
      "```",
    ].join("\n");
    // The mounted row shows chips as buttons and the details collapsed.
    const row = renderedRow(
      _fixture,
      "m-5",
      '<p dir="rtl">ראו <button data-markdown-copy="[app.ts](t3-context://mention-1)"><svg></svg><span>app.ts</span></button></p>' +
        '<div data-markdown-details=""><button data-markdown-details-summary=""><span>פרטים נוספים</span></button></div>',
    );
    const anchor = row.appendChild(document.createElement("button"));
    const html = parse(
      messageCopyHtml({ anchor, messageId: "m-5", markdown, ...ASSISTANT_PROFILE })!,
    );
    const text = html.textContent ?? "";
    expect(text).toContain("app.ts");
    expect(text).toContain("notes/plan.md");
    expect(text).toContain("@src/data.csv");
    expect(html.querySelector("strong")?.textContent).toBe("פרטים נוספים");
    expect(text).toContain("גוף מוסתר של הפרטים.");
    const [mermaid, vega] = [...html.querySelectorAll("pre")];
    expect(mermaid?.textContent).toBe("graph TD; A-->B\n");
    expect(mermaid?.getAttribute("dir")).toBe("ltr");
    expect(vega?.textContent).toBe('{"mark":"bar"}\n');
    // Scient-only destinations do not become broken links.
    expect(html.querySelector("a")).toBeNull();
    expect(html.querySelector("button, svg, details")).toBeNull();
  });

  it("keeps the full TeX of raw-HTML math whose source has nested elements", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const html = parse(
      messageCopyHtml({
        anchor: detachedAnchor(_fixture),
        messageId: "m-6",
        markdown: [
          'שלום <code class="language-math"><span>x</span> + y</code> סוף.',
          "",
          '<pre><code class="language-math"><span>a</span> = b</code></pre>',
        ].join("\n"),
        ...ASSISTANT_PROFILE,
      })!,
    );
    expect(
      [...html.querySelectorAll('span[dir="ltr"]')].map((island) => island.textContent),
    ).toEqual(["$$x + y$$"]);
    expect([...html.querySelectorAll('p[dir="ltr"]')].map((p) => p.textContent)).toEqual([
      "$$\na = b\n$$",
    ]);
  });

  it("keeps the composer context fragment round-tripping through the rich flavour", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const row = renderedRow(_fixture, "m-3", '<p dir="rtl">שלום עם הקשר</p>');
    const buttonHost = row.appendChild(document.createElement("div"));
    _fixture.root0 = _fixture.stack.use(
      await _fixtureRender(null, { container: buttonHost, router: false }),
    );
    await act(
      async () =>
        await _fixture.root0!.rerender(
          <MessageCopyButton
            text="שלום עם הקשר"
            extraFlavors={{ [COMPOSER_CONTEXT_CLIPBOARD_MIME]: CONTEXT_FRAGMENT }}
            resolveHtml={(anchor) =>
              messageCopyHtml({
                anchor,
                messageId: "m-3",
                markdown: "שלום עם הקשר",
                lineBreaks: true,
                parseRawHtml: false,
              })
            }
          />,
        ),
    );
    await click(_fixture, buttonHost.querySelector("button")!);
    expect(_fixture.writes).toHaveLength(1);
    const html = _fixture.writes[0]!.html!;
    expect(_fixture.writes[0]!.flavors).toContain(COMPOSER_CONTEXT_CLIPBOARD_MIME);
    expect(decodeComposerContextClipboardHtml(html)).toEqual(JSON.parse(CONTEXT_FRAGMENT));
    expect(parse(html).querySelector("p")?.getAttribute("dir")).toBe("rtl");
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    writes: [] as ClipboardWrite[],
    writeTexts: [] as string[],
    _ownedDOM: [] as Node[],

    host: undefined! as HTMLElement,
    stack,
    cleanup,
    root0: null as Screen | null,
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

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
