import { expect, it } from "vite-plus/test";

import { focusSnapshot, isCramped, selectSnapshotTree, treeBudget } from "./SnapshotFocus.ts";

const screen = { width: 800, height: 800 };

const filler = (count: number) =>
  Array.from({ length: count }, (_, i) => `- text "filler ${i} padding padding"`).join("\n");

it("keeps whole on-screen records and some navigation of a page with more than fits", () => {
  const links = Array.from(
    { length: 20 },
    (_, i) => `  - link "Category ${i}" [ref=e${2000 + i}] [box=0,${i * 10},80,10]`,
  );
  const items = Array.from({ length: 500 }, (_, i) => {
    const y = (i - 250) * 36;
    return `  - listitem [box=100,${y},500,25]:\n    - heading "Study ${i}" [box=100,${y},50,25]\n    - button "Open" [ref=e${i}] [box=400,${y},50,25]`;
  });
  const tree = [
    "- navigation:",
    ...links,
    "- list:",
    ...items,
    '- button "Export" [ref=e999] [box=0,770,100,30]',
  ].join("\n");
  const result = selectSnapshotTree(tree, screen, 5_000);

  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(5_000);
  expect(result).toMatch(/^\.\.\. \d+ tree lines omitted; preview_snapshot with query/);
  expect(result).toContain('heading "Study 250"');
  expect(result).not.toContain('"Study 249"');
  expect(result).toContain('button "Export" [ref=e999]');
  expect(result).toContain('link "Category 0"');
  // A record is shown whole or not at all, so every heading comes with its button.
  expect(result.match(/heading "Study/g)).toHaveLength(result.match(/button "Open"/g)!.length);
});

it("keeps a dialog's controls and the focus ahead of its options, prose and the page", () => {
  const options = Array.from({ length: 300 }, (_, i) => `      - option "Site ${i} padding"`);
  const tree = [
    filler(500),
    '- dialog "Edit":',
    '  - combobox "Site" [active] [ref=e1]:',
    "    - listbox:",
    ...options,
    `  - paragraph: ${"terms ".repeat(2_000)}`,
    "  - generic:",
    '    - button "Save" [ref=e2]',
  ].join("\n");
  for (const result of [
    selectSnapshotTree(tree, screen, 7_000),
    focusSnapshot(tree, "", "filler").accessibilityTree,
  ]) {
    expect(result).toContain('combobox "Site" [active] [ref=e1]');
    expect(result).toContain('button "Save" [ref=e2]');
  }
});

it("leaves a page that fits unchanged, and fills a cut one with what follows the screen", () => {
  const tree = Array.from(
    { length: 300 },
    (_, i) => `- button "Item ${i}" [ref=e${i}] [box=0,${(i - 100) * 40},90,30]`,
  ).join("\n");
  const size = Buffer.byteLength(JSON.stringify(tree));
  expect(selectSnapshotTree(tree, screen, size)).toBe(tree);

  // regression: a cut page stopped at the edge of the screen, with most of the reply unused.
  const shown = [...selectSnapshotTree(tree, screen, size - 1).matchAll(/"Item (\d+)"/g)].map(
    ([, i]) => Number(i),
  );
  expect(shown.length).toBeGreaterThan(150);
  // It starts with those just above the screen, whose text may run onto it.
  expect(shown).toEqual(Array.from(shown, (_, i) => 97 + i));
  // What is off screen never costs more than 10 KB, however much room is left.
  const long = `${tree}\n${filler(2_000)}`;
  expect(selectSnapshotTree(long, screen, 40_000).length).toBeLessThan(10_500);
});

it("shows the controls beside a focused select with more options than fit", () => {
  const result = selectSnapshotTree(
    [
      '- combobox "Institution" [active] [ref=e1] [box=0,10,200,20]:',
      ...Array.from({ length: 900 }, (_, i) => `  - option "Institution ${i}" [box=0,0,0,0]`),
      '- textbox "Name" [ref=e2] [box=0,40,200,20]',
      '- button "Save" [ref=e3] [box=0,70,200,20]',
    ].join("\n"),
    screen,
    17_000,
  );
  expect(result).toContain('textbox "Name"');
  expect(result).toContain('button "Save"');
  expect(result).toContain('option "Institution 99"');
});

// regression: a field holding more than fits was left out, focus and all.
it.each([
  ["focused", "[active] ", "a".repeat(20_000)],
  ["unfocused", "", "a".repeat(20_000)],
  ["just small enough to fit", "[active] ", "a".repeat(15_500)],
  ["focused Chinese", "[active] ", "漢".repeat(5_000)],
])("shortens a %s field's long text, keeping its ref and what is beside it", (_, state, text) => {
  // Quoted whole, as Playwright writes a name holding ": ".
  const label = "Abstract: as it should appear in the programme, without its references";
  const field = `'textbox "${label}" ${state}[ref=e2] [box=0,40,500,300]': `;
  const tree = [
    `- listitem:\n  - ${field}${text}\n  - button "Save" [ref=e3] [box=0,350,50,20]`,
    filler(100),
  ].join("\n");
  const result = selectSnapshotTree(tree, screen, 17_000);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(17_000);
  expect(result).toContain(field + text.slice(0, 1_000));
  expect(result).toContain('button "Save"');
  // A query finds text deep in the field with its ref and button too.
  const found = focusSnapshot(tree.replace(text, `${text} needle ${text}`), "", "needle");
  expect(found.accessibilityTree).toContain(`${field}…`);
  expect(found.accessibilityTree).toContain(" needle ");
  expect(focusSnapshot(tree.replace(text, `${text}結論`), "", "結論").accessibilityTree).toContain(
    "結論",
  );
  expect(found.accessibilityTree).toContain('button "Save"');
});

// regression: a row that fitted a page but not the room left was skipped with its button, and a
// frame's hidden options took the place of the page's own buttons.
it("shows every control on screen, whatever else is too large to come with it", () => {
  const options = Array.from({ length: 600 }, (_, i) => `option "Choice ${i}" [box=0,0,0,0]`);
  const area = (i: number) =>
    `textbox "Notes ${i}" [ref=n${i}] [box=0,50,90,20]: ${"a".repeat(4_600)}`;
  const names = Array.from({ length: 12 }, (_, i) => `button "Go ${i}" [ref=g${i}]`);
  const result = selectSnapshotTree(
    [
      "- iframe [box=0,100,300,100]:",
      '  - combobox "Framed" [ref=f1] [box=0,0,90,20]:',
      '    - option "Chosen" [selected] [box=0,0,0,0]',
      ...options.map((option) => `    - ${option}`),
      "- table:",
      `  - row [box=0,20,800,20]:\n    - ${area(0)}`,
      `  - row [box=0,50,800,20]:\n    - ${area(1)}\n    - ${area(2)}\n    - ${area(3)}`,
      '    - button "Edit" [ref=e9] [box=700,50,50,20]',
      "- navigation:",
      ...names.map((name, i) => `  - ${name} [box=${i * 60},300,50,20]`),
    ].join("\n"),
    screen,
    15_000,
  );
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(15_000);
  for (const shown of [
    "[ref=f1]",
    '"Chosen" [selected]',
    "[ref=n0]",
    "[ref=n3]",
    'button "Edit" [ref=e9]',
    ...names,
  ])
    expect(result).toContain(shown);
});

// regression: menus, options and dense grids lost lines that the start of the page would have shown.
it.each([
  ["English", "Seat", 10_000],
  // Every byte of the reply goes to what a plain cut shows.
  ["Chinese", "删除预约", 5_000],
])("shows all of an %s screen that a plain cut of the page would", (_, word, chars) => {
  const box = (i: number) => `[box=${(i % 10) * 70},${Math.floor(i / 10) * 20},60,18]`;
  const page = [
    '- menu "" [box=0,0,800,20]:',
    // Its box is rounded to the edge of the screen it shows at.
    `  - link "${word} edge" [box=800,0,60,18]`,
    // Cutting these values by a character would take more bytes than it saves.
    ...[0, 1, 2].map((i) => `  - textbox "${i}" ${box(i)}: ${"a".repeat(81)}`),
    ...["menuitemcheckbox", "option", "treeitem", "generic", "cell"].map(
      (role, i) => `  - ${role} "${word} ${role}" ${box(i)}`,
    ),
    "- table [box=0,0,800,9000]:",
    ...Array.from({ length: 390 }, (_, i) => `  - button "${word} ${i}" [ref=e${i}] ${box(i)}`),
    ...Array.from({ length: 90 }, (_, i) => `  - row ${box(i)}: ${word.repeat(20)}`),
    // The dialog's controls get what room the rest leaves.
    "- dialog [box=0,0,800,400]:",
    ...Array.from({ length: 200 }, (_, i) => `  - button "OK ${i}" ${box(i)}`),
    // On screen by the frame's own measure, but the frame is not.
    '- iframe [box=0,9000,500,500]:\n  - button "Framed" [box=0,0,100,20]',
  ].join("\n");
  // Padded so that the cut falls inside a line's box, after its ref.
  const pad = chars - (page.lastIndexOf("[box=", chars - 6) + 6);
  const tree = page.replace('""', `"${"x".repeat(pad)}"`);
  const cut = tree.slice(0, chars);
  const budget = Buffer.byteLength(JSON.stringify(`${cut}…`));
  const result = selectSnapshotTree(tree, screen, budget);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(budget);
  expect(result.split("\n")).toEqual(expect.arrayContaining(cut.split("\n").slice(0, -1)));
  expect(cut).toMatch(/\] \[box=.$/);
  expect(result).toContain(cut.slice(cut.lastIndexOf("\n"), cut.lastIndexOf(" [box=")));
  expect(result).not.toContain("Framed");
});

// regression: a `display: contents` link has an empty box, and was taken to be off screen.
it("shows what may be on screen though its box doesn't say so", () => {
  const seats = Array.from({ length: 200 }, (_, i) => `- button "Seat ${i}" [box=0,40,20,20]`);
  const tree = [
    '- combobox "Site" [box=0,0,80,20]:\n  - option "Chosen" [selected] [box=0,0,0,0]\n  - button "Clear" [box=0,0,0,0]',
    '- combobox "City" [expanded] [box=0,0,80,20]:\n  - option "Open" [box=0,0,0,0]',
    // Its content may be fixed on screen though the menu is not.
    '- navigation [box=0,-900,800,20]:\n  - link "Fixed" [box=0,-900,0,0]:\n    - text: Go',
    // Text can wrap past the bottom of its box.
    '- link "Wrapped" [box=0,-40,80,18]:\n  - /url: /wrapped',
    "- generic [box=0,20,800,20]:",
    ...Array.from({ length: 20 }, (_, i) => `  - link "To ${i}" [box=0,0,0,0]`),
    ...seats,
  ].join("\n");
  const result = selectSnapshotTree(tree, screen, 5_000);
  expect(result.match(/"To /g)).toHaveLength(20);
  expect(result).toContain('"Fixed" [box=0,-900,0,0]:\n    - text: Go');
  expect(result).toContain('link "Wrapped" [box=0,-40,80,18]:\n  - /url: /wrapped');
  expect(result).toContain('button "Clear"');
  expect(result).toContain('option "Open"');
  expect(result).toContain('option "Chosen" [selected]');
});

// regression: with no room left, sizing a plain cut of the tree never ended.
it("says there is more to read when a reply has no room for any of it", () => {
  const page = { url: "https://example.org/", title: "漢".repeat(3_000), visibleText: "" };
  const room = treeBudget(page, 15_000);
  expect(room).toBeLessThan(0);
  expect(selectSnapshotTree(filler(50), screen, room)).toMatch(/^\.{3} 50 tree lines omitted/);
});

// regression: a small tree that a reply holds by giving up page text was cut for that text.
it("knows when a reply gives up page text to hold a tree", () => {
  const page = { url: "https://example.org/", title: "Example", visibleText: "漢".repeat(3_000) };
  const tree = `- text: ${"漢".repeat(1_980)}`;
  expect(isCramped(tree, treeBudget(page))).toBe(false);
  const long = { ...page, url: page.url + "a".repeat(2_000), title: "題".repeat(2_048) };
  expect(isCramped(tree, treeBudget(long))).toBe(true);
});

it("finds one record by its text, never by a ref or position", () => {
  const cards = Array.from(
    { length: 500 },
    (_, i) =>
      `- generic [ref=e${i}] [box=0,${i},9,9]:\n  - heading "Book ${i}."\n  - paragraph: £${i}.10\n  - button "Add"`,
  ).join("\n");
  const { accessibilityTree, visibleText } = focusSnapshot(cards, "Book 332.\n£332.10", "£332.");
  expect(accessibilityTree).toContain('heading "Book 332."');
  expect(accessibilityTree.match(/button "Add"/g)).toHaveLength(1);
  expect(visibleText).toBe("£332.10");
  expect(focusSnapshot(cards, "", "e332").matches).toBe(0);
});

it("brings the value beside a matching label", () => {
  const terms = Array.from(
    { length: 9 },
    (_, i) => `  - term: Field ${i}\n  - definition: Value ${i}`,
  );
  const tree = [
    "- main:",
    "  - paragraph:",
    '    - strong: "Born:"',
    "    - text: December 24, 1973",
    "  - paragraph: Unrelated.",
    "- generic:",
    ...terms,
  ].join("\n");
  const born = focusSnapshot(tree, "", "born").accessibilityTree;
  expect(born).toContain("December 24, 1973");
  const field = focusSnapshot(tree, "", "field 4").accessibilityTree;
  expect(field).toContain("Value 4");
  expect(field).not.toContain("Value 5");
});

it("shows a match whose neighbours are too long to come with it", () => {
  const long = `    - paragraph: ${"長い文".repeat(300)}\n`.repeat(3);
  const { accessibilityTree } = focusSnapshot(
    `- main:\n${filler(20).replace(/^/gm, "  ")}\n  - generic:\n${long}    - button "Approve" [ref=e7]`,
    "",
    "approve",
  );
  expect(accessibilityTree).toContain('button "Approve" [ref=e7]');
});

it("shows what is on screen of an article larger than the budget", () => {
  const sections = Array.from({ length: 400 }, (_, i) => {
    const y = (i - 199) * 100;
    return `  - paragraph [box=0,${y},500,20]: Text ${i}\n  - button "Reply ${i}" [ref=e${i}] [box=0,${y + 30},50,20]`;
  });
  const result = selectSnapshotTree(
    [
      '- listitem [box=0,0,80,10]: "Before"',
      "- article [box=0,-19900,800,40000]:",
      ...sections,
      '- button "After" [ref=e999] [box=0,790,50,10]',
    ].join("\n"),
    screen,
    7_000,
  );
  for (const name of ["Reply 199", "Reply 206", "After"])
    expect(result).toContain(`button "${name}"`);
});

it("brings a heading's section, up to the next heading of its level", () => {
  const { accessibilityTree } = focusSnapshot(
    [
      "- navigation:",
      '  - link "Syntax"',
      "- main:",
      // Quoted whole, as Playwright writes a name holding ": ".
      `  - 'heading "Syntax: headers" [level=2]'`,
      '  - code: "Retry-After: <http-date>"',
      '  - heading "Directives" [level=3]',
      "  - paragraph: A date or a delay.",
      "  - region:",
      "    - paragraph: Seconds only.",
      '    - heading "Examples" [level=2]',
      "    - paragraph: Unrelated.",
    ].join("\n"),
    "",
    "syntax",
  );
  for (const text of ["Retry-After: <http-date>", "A date or a delay.", "Seconds only."])
    expect(accessibilityTree).toContain(text);
  expect(accessibilityTree).not.toContain("Unrelated.");
});

it("brings a matching column's rows, and says when more follow", () => {
  const rows = Array.from({ length: 40 }, (_, i) => `    - row:\n      - cell "Sample ${i}"`);
  const { accessibilityTree } = focusSnapshot(
    [
      "- table:",
      "  - rowgroup:",
      '    - row:\n      - columnheader "Specimen"',
      "  - rowgroup:",
      ...rows,
    ].join("\n"),
    "",
    "specimen",
  );
  expect(accessibilityTree).toContain('cell "Sample 0"');
  expect(accessibilityTree).not.toContain('cell "Sample 39"');
  expect(accessibilityTree).toContain("... more follows;");
});

it("keeps the match and controls of a record too large to show whole", () => {
  const tree = `- article:\n${filler(400).replace(/^/gm, "  ")}\n  - paragraph: needle here\n  - button "Approve" [ref=e7]`;
  const { accessibilityTree } = focusSnapshot(tree, "", "needle");
  expect(accessibilityTree).toContain("needle here");
  expect(accessibilityTree).toContain('button "Approve" [ref=e7]');
  // A matching control comes before the many lines that only mention it.
  expect(
    focusSnapshot(`${tree}\n  - button "Filler" [ref=e8]`, "", "filler").accessibilityTree,
  ).toContain('button "Filler" [ref=e8]');
});
