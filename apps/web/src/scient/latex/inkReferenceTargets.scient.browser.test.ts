import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { mountInk, type InkControls } from "@scientfactory/ink";
import { rangeFixture } from "./scientTeXRangeFixture";
import { createInkSession } from "./scientTeX/inkDocument";
import { prepareInkBibliography } from "./scientTeX/inkBibliography";
import { bibliographyPaths } from "./latexAuthoringModel";

function paper(text: string, controls: Partial<InkControls> = {}, declarations = "") {
  const host = document.createElement("div");
  host.style.cssText = "height:340px;width:680px";
  document.body.append(host);
  const f = rangeFixture(text, declarations);
  const session = createInkSession(f.doc, f.read().editorSnapshot, {
    read: f.read,
    write: f.write,
    reveal: () => {},
  });
  const view = mountInk(host, session.paper, {
    toolbar: false,
    hold: () => true,
    editing() {},
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    ...controls,
  });
  return {
    view,
    host,
    session,
    f,
    update(files: string[], bbl?: string) {
      session.setBibliography(prepareInkBibliography(files, bbl));
      view.refreshGeneratedContent();
    },
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

const bib =
  "@article{unused, title={Unused}}\n@article{second, title={The Second Work}}\n@article{first, author={Ada Writer and John Doe}, title={A {PDF} Study}, journal={Example}, month=sep, year={2026}}";

it("resolves local IEEE-style citations relative to the root and follows a specific entry", async () => {
  const open = vi.fn();
  using p = paper(
    "See \\cite{first,second}.\r\n\r\n" + "Body.\r\n\r\n".repeat(45) + "\\bibliography{refs}",
    {
      followCitation: (_citation, _index, event) => (event.ctrlKey ? open : undefined),
    },
  );
  expect(bibliographyPaths(p.f.initial, "nested/paper/main.tex")).toEqual([
    "nested/paper/refs.bib",
  ]);
  p.update([bib]);
  const group = p.host.querySelector<HTMLElement>('[data-ink-citation=""]')!;
  expect(group.textContent).toBe("[1, 2]");
  const second = group.querySelector<HTMLElement>('[data-ink-citation="1"]')!;
  second.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(p.view.scrollTop()).toBe(0);
  second.click();
  expect(p.view.scrollTop()).toBeGreaterThan(350);
  const entries = p.host.querySelectorAll("[data-ink-bibliography-key]");
  expect(entries).toHaveLength(2);
  expect(entries[0]?.textContent).toContain(
    "A. Writer and J. Doe, “A PDF study,” Example, Sep. 2026.",
  );
  expect(entries[1]?.textContent).toContain("second work");
  await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  expect(p.view.scrollTop()).toBe(0);
  expect(p.f.writes).toEqual([]);
});

it("reuses citation order while typing and refreshes it on insertion and undo", async () => {
  using p = paper("See \\cite{first}.\r\n\r\n\\bibliography{refs}");
  p.update([bib]);
  const index = p.session.citations();
  const keys = () =>
    Array.from(
      p.host.querySelectorAll<HTMLElement>("[data-ink-bibliography-key]"),
      (el) => el.dataset.inkBibliographyKey,
    );
  expect(keys()).toEqual(["first"]);
  await userEvent.click(p.host.querySelector<HTMLElement>('[data-ink-field="0"]')!);
  await userEvent.keyboard("{Home}A");
  expect(p.session.current().source).toBe(p.f.initial.replace("See", "ASee"));
  expect(p.session.citations()).toBe(index);
  expect(p.view.command({ kind: "insertCitation", key: "second" })).toBe(true);
  expect(keys()).toEqual(["second", "first"]);
  expect(p.session.paper.history(false)).toBe(true);
  expect(keys()).toEqual(["first"]);
});

it("renumbers later citations when a table cell introduces the first one, including redo", () => {
  using p = paper(
    "\\begin{tabular}{ll}A & B \\\\ C & D\\end{tabular}\r\n\r\nSee \\cite{second}.\r\n\r\n\\bibliography{refs}",
  );
  p.update([bib]);
  const { paper: model } = p.session;
  const labels = () =>
    Array.from(p.host.querySelectorAll('[data-ink-citation=""]'), (el) => el.textContent);
  const check = (inserted: boolean) => {
    const original = p.f.initial;
    expect(p.session.current().source).toBe(
      inserted ? original.replace("A &", "A\\cite{first} &") : original,
    );
    expect(labels()).toEqual(inserted ? ["[1]", "[2]"] : ["[1]"]);
    expect(p.session.citations().map((c) => c.key)).toEqual(
      inserted ? ["first", "second"] : ["second"],
    );
  };
  check(false);
  expect(
    model.command!(model.revision, { block: 0, field: 0, caret: 1 }, 1, {
      kind: "insertCitation",
      key: "first",
    }),
  ).toBeTruthy();
  check(true);
  expect(model.history(false)).toBe(true);
  check(false);
  expect(model.history(true)).toBe(true);
  check(true);
});

it("collects capitalized citations and ignores a literal command and a comment", () => {
  using p = paper(
    "See \\Citet[see][{p. [4]}]{first}.\r\n\r\n" +
      "\\verb|\\cite{second}| % \\cite{unused}\r\n\r\n\\bibliography{refs}",
    {},
    "\\usepackage{natbib}\r\n",
  );
  p.update([bib]);
  expect(p.session.citations().map((c) => c.key)).toEqual(["first"]);
  expect(p.host.querySelector("[data-ink-bibliography-key]")?.textContent).toContain("Writer");
});

it("keeps the latest compiled labels when undo restores prose edited before the bibliography arrived", async () => {
  using p = paper(
    "See \\citep{first}.\r\n\r\n\\bibliography{refs}",
    {},
    "\\usepackage{natbib}\r\n",
  );
  const label = () => p.host.querySelector("[data-ink-citation]")?.textContent;
  const compiled = (year: string) =>
    `\\begin{thebibliography}{1}\n\\bibitem[Writer(${year})]{first}A. Writer.\n\\end{thebibliography}`;
  await userEvent.click(p.host.querySelector<HTMLElement>('[data-ink-field="0"]')!);
  await userEvent.keyboard("{Home}A");
  expect(p.session.current().source).toBe(p.f.initial.replace("See", "ASee"));
  p.update([bib], compiled("2024"));
  expect(label()).toBe("[Writer, 2024]");
  expect(p.session.paper.history(false)).toBe(true);
  expect(p.session.current().source).toBe(p.f.initial);
  expect(label()).toBe("[Writer, 2024]");
  p.update([bib], compiled("2026"));
  expect(p.session.paper.history(true)).toBe(true);
  expect(label()).toBe("[Writer, 2026]");
});

it("uses the current compiled order and rejects compiled output with a different citation set", () => {
  using p = paper("See \\cite{first,second}.\r\n\r\n\\bibliography{refs}");
  const output =
    "\\begin{thebibliography}{2}\n\\bibitem{second}Saved \\emph{formatted journal}.\n\\bibitem{first}First.\n\\end{thebibliography}";
  p.update([bib], output);
  expect(p.host.querySelector("[data-ink-citation]")?.textContent).toBe("[2, 1]");
  expect(p.host.querySelector("em")?.textContent).toBe("formatted journal");
  p.update([bib.replace("Second Work", "Updated Work")], output.replace("second", "other"));
  expect(p.host.querySelector("[data-ink-citation]")?.textContent).toBe("[1, 2]");
  expect(p.host.querySelector('[data-ink-bibliography-key="second"]')?.textContent).toContain(
    "updated work",
  );
  expect(p.session.current().source).toBe(p.f.initial);
});

it("aligns tags to the actual math rows and follows a starred tag", () => {
  using p = paper(
    "See \\ref{last}.\r\n\r\n" +
      "Body.\r\n\r\n".repeat(30) +
      String.raw`\begin{align}a&=b\label{one}\\c&=d\notag\\
       e&=\begin{pmatrix}1\\2\\3\\4\\5\end{pmatrix}\label{two}\\
       f&=g\tag*{End}\label{last}\end{align}` +
      "\r\n\r\n" +
      "After.\r\n\r\n".repeat(30),
    {},
    "\\usepackage{amsmath}\r\n",
  );
  const link = p.host.querySelector<HTMLElement>('[data-ink-equation-target="End"]')!;
  link.click();
  const tag = p.host.querySelector<HTMLElement>('[data-ink-equation="End"]')!;
  const display = tag.parentElement!.closest("[data-ink-equation]")!;
  const lines = display.querySelectorAll("[data-ink-aligned] > mtr");
  const center = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };
  expect(lines).toHaveLength(4);
  for (const [index, text] of [
    [0, "(1)"],
    [2, "(2)"],
    [3, "End"],
  ] as const) {
    const label = display.querySelector(`[data-ink-equation="${text}"]`)!;
    expect(label.textContent).toBe(text);
    expect(Math.abs(center(label) - center(lines[index]!))).toBeLessThan(3);
  }
  const viewport = p.host.getBoundingClientRect();
  expect(center(tag)).toBeGreaterThanOrEqual(viewport.top);
  expect(center(tag)).toBeLessThan(viewport.bottom);
  expect(p.f.writes).toEqual([]);
});

it("places tags in one right gutter when the number of alignment points varies", () => {
  using p = paper(
    String.raw`\begin{align}a&=b&c&=d\\e&=f\\g&=h\end{align}`,
    {},
    "\\usepackage{amsmath}\r\n",
  );
  const display = p.host.querySelector<HTMLElement>("[data-ink-equation]")!;
  const box = display.getBoundingClientRect();
  const tags = [...display.querySelectorAll("[data-ink-equation]")];
  expect(tags.map((tag) => tag.textContent)).toEqual(["(1)", "(2)", "(3)"]);
  for (const tag of tags) {
    const bounds = tag.getBoundingClientRect();
    expect(Math.abs(box.right - bounds.right)).toBeLessThan(4);
  }
  const terms = [...display.querySelectorAll("[data-ink-aligned] > mtr:first-child mi")];
  expect(terms).toHaveLength(4);
  const left = terms[0]!.getBoundingClientRect().left - box.left;
  const right = box.right - terms.at(-1)!.getBoundingClientRect().right;
  expect(Math.abs(left - right)).toBeLessThan(4);
});

it("leaves every term and label reachable on a narrow page", () => {
  using p = paper(
    String.raw`\begin{align}a&=${"a+b+".repeat(44)}c\\d&=e\end{align}`,
    {},
    "\\usepackage{amsmath}\r\n",
  );
  p.host.style.width = "300px";
  const box = p.host.querySelector<HTMLElement>("[data-ink-scrollable]")!;
  const first = box.querySelector("mi")!;
  const display = p.host.querySelector("[data-ink-equation]")!;
  const last = display.querySelector('[data-ink-equation="(2)"]')!;
  expect(first.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    box.getBoundingClientRect().left,
  );
  expect(box.scrollWidth).toBeGreaterThan(box.clientWidth);
  box.scrollLeft = box.scrollWidth;
  expect(last.getBoundingClientRect().right).toBeLessThanOrEqual(
    display.getBoundingClientRect().right + 1,
  );
  expect(p.f.writes).toEqual([]);
});

it("targets separate displays inside one long proof and returns to the citation without writing", async () => {
  using p = paper(
    "See \\eqref{eq:a} and \\eqref{eq:b}.\r\n\r\n" +
      "\\begin{proof}Start. \\begin{equation}a=1\\label{eq:a}\\end{equation}" +
      "Intermediate proof steps. ".repeat(120) +
      "\\begin{equation}b=2\\label{eq:b}\\end{equation} End.\\end{proof}\r\n\r\n" +
      "More text.\r\n\r\n".repeat(30),
  );
  const link = p.host.querySelector<HTMLElement>('[data-ink-equation-target="(2)"]')!;
  link.click();
  const box = p.host
    .querySelector<HTMLElement>('[data-ink-equation="(2)"]')!
    .getBoundingClientRect();
  const frame = p.host.getBoundingClientRect();
  expect(box.top).toBeGreaterThanOrEqual(frame.top);
  expect(box.bottom).toBeLessThan(frame.bottom);
  await userEvent.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  expect(p.view.scrollTop()).toBe(0);
  expect(p.f.writes).toEqual([]);
});

it("uses compiled natbib names and years, preserving keys and numeric overrides", () => {
  const source = "See \\citep{first,second} and \\citet{first}.\r\n\r\n\\bibliography{refs}";
  const output = String.raw`\begin{thebibliography}{2}
\bibitem[Writer and Doe(2026{\natexlab{a}})]{first}A. Writer and J. Doe.\newblock A study. 2026{\natexlab{a}}.
\bibitem[Sample et~al.(2024)Sample, Other and Person]{second}S. Sample.\newblock Another study.\newblock \doi{10.1000/demo}.
\end{thebibliography}`;
  using p = paper(source, {}, "\\usepackage{natbib}\r\n");
  p.update([bib], output);
  const citations = [...p.host.querySelectorAll("[data-ink-citation]:not([role])")];
  expect(citations.map((node) => node.textContent)).toEqual([
    "[Writer and Doe, 2026a, Sample et al., 2024]",
    "Writer and Doe [2026a]",
  ]);
  const list = p.host.querySelector("[data-ink-bibliography]")!;
  expect(list.textContent).toContain("2026a.");
  expect(list.textContent).toContain("doi: 10.1000/demo");
  expect(list.textContent).not.toContain("[Writer");
  expect(p.f.writes).toEqual([]);
  using numeric = paper(source, {}, "\\usepackage[numbers]{natbib}\r\n");
  numeric.update([bib], output);
  expect(numeric.host.querySelector("[data-ink-citation]")?.textContent).toBe("[1, 2]");
});
