import { act, render } from "../../../test/render";
import "../../index.css";

import type { EnvironmentId, ScientSourcesOverviewResult, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { I18nProvider } from "~/i18n/I18nProvider";
import { setI18nLanguage, startI18n } from "~/i18n/runtime";
import { ScientSourcesPanel } from "./ScientSourcesPanel";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  organize: vi.fn(),
  addByIdentifier: vi.fn(),
  menu: vi.fn(),
  fullText: vi.fn(async () => ({ hits: [], status: { pending: 0 } })),
}));
vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  readScientSources: mocks.read,
  organizeScientSources: mocks.organize,
  addScientSourcesByIdentifier: mocks.addByIdentifier,
  searchScientSourcesFullText: mocks.fullText,
}));
vi.mock("../../localApi", async (original) => ({
  ...(await original<typeof import("../../localApi")>()),
  readLocalApi: () => ({ contextMenu: { show: mocks.menu } }),
}));
vi.mock("./sourcesCommands", async (original) => ({
  ...(await original<typeof import("./sourcesCommands")>()),
  useCanChangeLibrary: () => true,
  useCanRunSourcesCommand: () => true,
}));
vi.mock("../../state/environments", async (original) => ({
  ...(await original<typeof import("../../state/environments")>()),
  usePrimaryEnvironmentId: () => "environment-1",
  useEnvironment: () => ({ label: "This Mac" }),
}));
vi.mock("../accounts/useAccounts", () => ({
  useAccounts: () => ({ data: null }),
  usePasswordStorePermission: () => true,
  useAccountCommand: () => vi.fn(async () => undefined),
}));
// A university waiting for sign-in puts one more labelled button in the header.
vi.mock("../accounts/University", () => ({
  UniversityCrest: () => <button type="button">Sign in</button>,
  UniversityPicker: () => null,
}));
vi.mock("../accounts/PaperRequests", () => ({ PaperQueueBand: () => null }));
vi.mock("./useManagedBibliography", () => ({ useManagedBibliography: () => ({ status: null }) }));
vi.mock("./useLibraryMoveStatus", () => ({ useLibraryMoveStatus: () => ({ line: null }) }));
vi.mock("./ZoteroSync", () => ({ useZoteroSync: () => ({}), ZoteroRefreshDialog: () => null }));
vi.mock("../../hooks/useLiveRefresh", () => ({ useLiveRefresh: () => undefined }));

type Overview = ScientSourcesOverviewResult;
type SourceRecord = Overview["records"][number];

function source(index: number, pinned: boolean): SourceRecord {
  return {
    sourceId: `source_${index}`,
    revision: 1,
    type: "article",
    // Every fifth title is long, with a word longer than a card is wide.
    title:
      index % 5 === 0
        ? `Electroencephalographically measured outcomes of a long-running multicentre cohort study with repeated follow-up over two decades, part ${index + 1}`
        : `Measured outcomes of a long-running cohort study, part ${index + 1}`,
    creators: [
      { creatorType: "author", givenName: "Ada", familyName: "Lovelace", literalName: null },
    ],
    issuedYear: 2000 + (index % 25),
    identifiers: [],
    containerTitle: "Journal of Measurements and Long Observations",
    url: null,
    externalReferences: [],
    attachments: [],
    importedAt: new Date(Date.UTC(2026, 10, 1) - index * 1_000).toISOString(),
    pinned,
    readingStatus: index % 3 === 0 ? "unread" : "read",
    starred: index % 4 === 0,
  };
}

/** The Library holds `library` sources; the first `project` of them are in the project. */
function overview(project: number, library: number, scope: unknown): Overview {
  const listed = scope === "library" ? "library" : "project";
  const count = listed === "library" ? library : project;
  return {
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    scopes: { listed, project, library },
    records: Array.from({ length: count }, (_, index) => source(index, index < project)),
  };
}

function holding(project: number, library: number) {
  mocks.read
    .mockReset()
    .mockImplementation(async (_environment, _root, scope) => overview(project, library, scope));
}

function scrollerOf(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/(auto|scroll)/u.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

/** A failure is a control that is cut off, covered or pushed outside the panel. */
function layoutProblems(panel: HTMLElement): string[] {
  const problems: string[] = [];
  const bounds = panel.getBoundingClientRect();
  const menus = [...document.querySelectorAll<HTMLElement>("[role='menu']")];
  const controls = [
    // An open menu covers the panel on purpose; then only the menu's own items count.
    ...(menus.length > 0
      ? []
      : panel.querySelectorAll<HTMLElement>(
          "button, a[href], input:not([type='file']):not([aria-hidden='true']), [role='button'], [role='tab'], [role='checkbox']",
        )),
    ...menus.flatMap((menu) => [
      ...menu.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']"),
    ]),
  ];
  for (const control of controls) {
    const rect = control.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const name = (control.getAttribute("aria-label") ?? control.textContent ?? "").trim();
    const label = `${control.tagName.toLowerCase()} "${name.slice(0, 40)}"`;
    // A control a scrolling area hides past its edge is reachable by scrolling.
    const scroller = scrollerOf(control)?.getBoundingClientRect();
    if (scroller && (rect.top < scroller.top - 0.5 || rect.bottom > scroller.bottom + 0.5)) {
      continue;
    }
    const box = panel.contains(control)
      ? bounds
      : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    if (
      rect.left < box.left - 0.5 ||
      rect.right > box.right + 0.5 ||
      rect.top < box.top - 0.5 ||
      rect.bottom > box.bottom + 0.5
    ) {
      problems.push(`${label} is outside its container`);
      continue;
    }
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (hit && !control.contains(hit) && !hit.contains(control)) {
      const by = hit.getAttribute("aria-label") ?? hit.textContent?.trim().slice(0, 30) ?? "";
      problems.push(`${label} is covered by ${hit.tagName.toLowerCase()} "${by}"`);
    }
    const ellipsis = [control, ...control.querySelectorAll<HTMLElement>("*")].some(
      (element) => getComputedStyle(element).textOverflow === "ellipsis",
    );
    if (!ellipsis && control.tagName !== "INPUT" && control.scrollWidth > control.clientWidth + 1) {
      problems.push(`${label} cuts off its text`);
    }
    // A text field narrower than about ten letters hides what was typed.
    if (
      control.tagName === "INPUT" &&
      control.getAttribute("type") !== "checkbox" &&
      rect.width < 64
    ) {
      problems.push(`${label} is too narrow to read`);
    }
  }
  // A card's title ends on a whole line, inside the card, and no word runs past its edge.
  for (const title of panel.querySelectorAll<HTMLElement>("[data-card-title]")) {
    const rect = title.getBoundingClientRect();
    const card = title.closest<HTMLElement>("[data-source-card]")!.getBoundingClientRect();
    const authors = title.parentElement?.nextElementSibling?.getBoundingClientRect();
    const name = `card title "${title.textContent?.slice(0, 30)}"`;
    if (authors && rect.bottom > authors.top + 0.5) problems.push(`${name} runs under the authors`);
    if (rect.bottom > card.bottom + 0.5) problems.push(`${name} is cut off by the card`);
    if (title.scrollWidth > title.clientWidth + 1) problems.push(`${name} cuts off a word`);
  }
  return problems;
}

/**
 * Tabs through the first controls in one keyboard command; each one keyboard focus reaches
 * must show it. Each step is read on its own Tab's keyup, after focus has moved.
 */
async function unseenFocus(panel: HTMLElement, steps: number): Promise<string[]> {
  const unseen: string[] = [];
  let observed = 0;
  const read = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    observed += 1;
    const focused = document.activeElement as HTMLElement | null;
    if (!focused || !panel.contains(focused)) return;
    // The ring, outline or field highlight may sit on the control or on the field around it.
    const around = [focused, focused.parentElement, focused.parentElement?.parentElement];
    const shown = around.some((element) => {
      if (!element) return false;
      const style = getComputedStyle(element);
      return (
        style.outlineStyle !== "none" ||
        style.boxShadow !== "none" ||
        (element !== focused && style.backgroundColor !== "rgba(0, 0, 0, 0)")
      );
    });
    if (!shown) {
      unseen.push(focused.getAttribute("aria-label") ?? focused.textContent?.slice(0, 40) ?? "");
    }
  };
  document.addEventListener("keyup", read, true);
  try {
    await userEvent.keyboard("{Tab}".repeat(steps));
  } finally {
    document.removeEventListener("keyup", read, true);
  }
  expect(observed, "every Tab was read").toBe(steps);
  return unseen;
}

function host(width: number, height: number) {
  const container = document.createElement("div");
  container.style.cssText = `width:${width}px;height:${height}px;display:flex;flex-direction:column;overflow:hidden;background:var(--background)`;
  return container;
}

const panel = (
  <I18nProvider>
    <ScientSourcesPanel
      environmentId={"environment-1" as EnvironmentId}
      threadId={"thread-1" as ThreadId}
      projectTitle="Test project"
      root="/project"
      onOpenPdf={() => {}}
    />
  </I18nProvider>
);

const WORDS = {
  en: {
    myLibrary: "My Library",
    moreSource: "More source actions",
    moreLibrary: "More Library actions",
    importSources: "Import sources",
    addByIdentifier: "Add by identifier",
    identifiers: "Identifiers to add",
    add: "Add",
    emptyProject: "No sources in this project",
    chooseFromLibrary: "Choose from Library",
    noMatches: "No matching sources were found.",
  },
  de: {
    myLibrary: "Meine Bibliothek",
    moreSource: "Weitere Quellenaktionen",
    moreLibrary: "Weitere Bibliotheksaktionen",
    importSources: "Quellen importieren",
    addByIdentifier: "Per Kennung hinzufügen",
    identifiers: "Hinzuzufügende Kennungen",
    add: "Hinzufügen",
    emptyProject: "Keine Quellen in diesem Projekt",
    chooseFromLibrary: "Aus der Bibliothek wählen",
    noMatches: "Keine passenden Quellen gefunden.",
  },
} as const;

// The narrowest Library sits beside the file tree; a short window leaves it little height.
const SIZES = [
  { name: "narrow", width: 256, height: 480 },
  { name: "normal", width: 420, height: 800 },
  { name: "full", width: 1200, height: 800 },
] as const;

// German's longer labels clip at the narrow and normal widths; at full width they have room.
describe.each(["en", "de"] as const)("Library panel layout (%s)", (language) => {
  const sizes = SIZES.filter((size) => language === "en" || size.name !== "full");
  const words = WORDS[language];
  const open = async (size: (typeof SIZES)[number] = SIZES[0]) => {
    startI18n();
    await setI18nLanguage(language);
    await page.viewport(1280, size.height);
    const screen = await render(panel, {
      router: false,
      container: host(size.width, size.height),
    });
    const check = (name: string) => {
      const problems = layoutProblems(screen.container);
      expect(problems, [name, ...problems].join("\n")).toEqual([]);
    };
    const checkSizes = async (atSize: (size: (typeof SIZES)[number]) => Promise<void>) => {
      for (const next of [size, ...sizes.filter((other) => other !== size)]) {
        if (next !== size) {
          Object.assign(screen.container.style, {
            width: `${next.width}px`,
            height: `${next.height}px`,
          });
          await page.viewport(1280, next.height);
        }
        await atSize(next);
        await vi.waitFor(() => {
          expect(screen.container.clientWidth).toBe(next.width);
          expect(screen.container.clientHeight).toBe(next.height);
          check(next.name);
        });
      }
    };
    return {
      screen,
      check,
      checkSizes,
      [Symbol.asyncDispose]: async () => {
        await screen[Symbol.asyncDispose]();
        localStorage.clear();
        await act(() => setI18nLanguage("en"));
      },
    };
  };

  it.each(sizes)("cold-open loading at $name width", async (size) => {
    mocks.read.mockReset().mockReturnValue(new Promise(() => {}));
    await using opened = await open(size);
    const { screen, check } = opened;
    await expect.element(screen.getByRole("heading")).toBeVisible();
    check(size.name);
  });

  it("failed load", async () => {
    mocks.read.mockReset().mockRejectedValue(new Error("The Library folder could not be read."));
    await using opened = await open();
    const { screen, checkSizes } = opened;
    await checkSizes(() =>
      expect.element(screen.getByText("The Library folder could not be read.")).toBeVisible(),
    );
  });

  it("empty Library", async () => {
    holding(0, 0);
    await using opened = await open();
    const { screen, checkSizes } = opened;
    await checkSizes(() =>
      expect.element(screen.getByRole("heading", { name: words.emptyProject })).toBeVisible(),
    );
  });

  it("empty project with a populated Library", async () => {
    holding(0, 12);
    await using opened = await open();
    const { screen, checkSizes } = opened;
    await checkSizes(async () => {
      await expect.element(screen.getByRole("heading", { name: words.emptyProject })).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: words.chooseFromLibrary }))
        .toBeVisible();
    });
  });

  it("no filter matches", async () => {
    holding(12, 12);
    await using opened = await open();
    const { screen, checkSizes } = opened;
    const search = screen.getByRole("searchbox");
    await search.fill("no such paper anywhere");
    await checkSizes(() => expect.element(screen.getByText(words.noMatches)).toBeVisible());
  });

  it.each(["list", "cards"] as const)("populated %s layout and keyboard focus", async (view) => {
    holding(40, 40);
    await using opened = await open(view === "list" ? sizes.at(-1) : SIZES[0]);
    const { screen, checkSizes } = opened;
    await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
    const toggle = screen.getByRole("button", { name: /^Show as|^Als /u });
    if (
      (view === "cards") ===
      /cards|Karten/u.test(toggle.element().getAttribute("aria-label") ?? "")
    ) {
      await toggle.click();
    }
    await expect
      .poll(() => screen.container.querySelector("[data-source-card]") !== null)
      .toBe(view === "cards");
    await checkSizes(async (size) => {
      await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
      await vi.waitFor(() => {
        const cards = [...screen.container.querySelectorAll("[data-source-card]")];
        if (view === "cards") {
          const firstTop = cards[0]?.getBoundingClientRect().top;
          const firstRow = cards.filter((card) => card.getBoundingClientRect().top === firstTop);
          expect(firstRow.length, size.name).toBe({ narrow: 1, normal: 2, full: 6 }[size.name]);
        } else {
          expect(cards).toHaveLength(0);
        }
      });
      if (language === "en" && size.name === "normal") {
        expect(await unseenFocus(screen.container, 14)).toEqual([]);
      }
    });
  });

  it("selection with the bulk bar, All Library", async () => {
    holding(0, 12);
    mocks.menu.mockReset().mockResolvedValue("select");
    await using opened = await open();
    const { screen, checkSizes } = opened;
    await screen.getByRole("button", { name: words.myLibrary, exact: true }).click();
    await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
    await screen.getByRole("button", { name: words.moreSource }).nth(4).click();
    await checkSizes(() => expect.element(screen.getByText(/^1 /u)).toBeVisible());
  });

  it.each(sizes)("open Library menu at $name width", async (size) => {
    holding(3, 3);
    await using opened = await open(size);
    const { screen, check } = opened;
    await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
    await screen.getByRole("button", { name: words.moreLibrary }).click();
    await expect.element(page.getByRole("menu")).toBeVisible();
    check(size.name);
    await userEvent.keyboard("{Escape}");
  });

  it("import result and Activity", async () => {
    holding(3, 3);
    mocks.addByIdentifier.mockReset().mockResolvedValue({
      results: [
        {
          input: "10.1000/abc.123",
          identifier: { scheme: "doi", value: "10.1000/abc.123" },
          outcome: "imported",
          sourceId: "source_new",
          title: "Measured outcomes",
          verification: "verified",
          message: null,
        },
      ],
    });
    await using opened = await open();
    const { screen, checkSizes } = opened;
    await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
    await screen.getByRole("button", { name: words.importSources }).click();
    await page.getByRole("menuitem", { name: words.addByIdentifier }).click();
    await page.getByRole("textbox", { name: words.identifiers }).fill("10.1000/abc.123");
    await page.getByRole("button", { name: words.add, exact: true }).click();
    await checkSizes(() => expect.element(screen.getByRole("status").first()).toBeVisible());
  });
});

describe("Library panel large-list reachability", () => {
  it.each(["list", "cards"] as const)(
    "20,000 sources as %s reaches the actual last source",
    async (view) => {
      holding(20_000, 20_000);
      startI18n();
      await setI18nLanguage("en");
      await page.viewport(1280, 800);
      await using screen = await render(panel, {
        router: false,
        container: host(480, 800),
      });
      await expect.element(screen.getByText(/part 1$/u).first()).toBeVisible();
      const toggle = screen.getByRole("button", { name: /^Show as/u });
      if ((view === "cards") === /cards/u.test(toggle.element().getAttribute("aria-label") ?? "")) {
        await toggle.click();
      }
      await expect
        .poll(() => screen.container.querySelector("[data-source-card]") !== null)
        .toBe(view === "cards");
      const first = screen
        .getByText(/part 1$/u)
        .first()
        .element() as HTMLElement;
      const scroller = scrollerOf(first)!;
      await vi.waitFor(() => {
        scroller.scrollTop = scroller.scrollHeight;
        expect(scroller.scrollTop + scroller.clientHeight).toBeGreaterThanOrEqual(
          scroller.scrollHeight - 1,
        );
        const bounds = scroller.getBoundingClientRect();
        const last = [...scroller.querySelectorAll<HTMLElement>("button")].find((button) =>
          button.textContent?.includes("part 20000"),
        );
        expect(last).toBeDefined();
        const rect = last!.getBoundingClientRect();
        expect(rect.bottom).toBeLessThanOrEqual(bounds.bottom + 0.5);
        const hit = document.elementFromPoint(rect.left + 8, rect.top + rect.height / 2);
        expect(last!.contains(hit)).toBe(true);
      });
      localStorage.clear();
    },
  );
});
