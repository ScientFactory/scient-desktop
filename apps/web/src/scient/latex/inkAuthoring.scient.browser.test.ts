import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { createScientexSession } from "@scientfactory/scientex";
import { mountInk } from "@scientfactory/ink";
import "./scient-latex.css";

function author(body: string, declarations = "") {
  const source =
    "\\documentclass{article}\n" +
    declarations +
    "\\begin{document}\n" +
    body +
    "\n\\end{document}";
  const session = createScientexSession(source);
  const host = document.createElement("div");
  host.style.cssText = "height:540px;width:720px";
  document.body.append(host);
  const view = mountInk(host, session.paper, {
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  view.focus();
  return {
    host,
    view,
    paper: session.paper,
    source: session.source,
    initial: source,
    [Symbol.dispose]() {
      view.unmount();
      host.remove();
    },
  };
}

it("typesets editable theorem notes and custom proof headings without adding source punctuation", () => {
  using f = author(
    "\\begin{lemma}[Minimum cost]\nA statement.\n\\end{lemma}\n\n" +
      "\\begin{proof}[Proof of the bound]\nA proof.\n\\end{proof}",
    "\\usepackage{amsthm}\n\\newtheorem{lemma}{Lemma}\n",
  );
  const lemma = f.host.querySelector<HTMLElement>('[data-block="0"]')!;
  const proof = f.host.querySelector<HTMLElement>('[data-block="1"]')!;
  expect(lemma.textContent).toContain("Lemma 1 (Minimum cost). A statement.");
  expect(getComputedStyle(lemma).fontStyle).toBe("italic");
  const note = lemma.querySelector<HTMLElement>("[data-ink-field]")!;
  expect(note.textContent).toBe("Minimum cost");
  expect(getComputedStyle(note).fontStyle).toBe("normal");
  expect(proof.textContent).toContain("Proof of the bound. A proof.");
  expect(getComputedStyle(proof.querySelector("[data-ink-field]")!).fontStyle).toBe("italic");
  expect(f.source()).toBe(f.initial);
});

it("collapses consecutive heading skips and restores them when prose intervenes", async () => {
  using f = author("\\section{Model}\n\n\\subsection{Details}\n\nText.");
  const padding = () =>
    parseFloat(getComputedStyle(f.host.querySelector('[data-block="0"]')!).paddingBlockEnd);
  expect(padding()).toBe(0);
  await userEvent.keyboard("{End}{Enter}Body");
  expect(padding()).toBeGreaterThan(0);
});

it("uses local algorithm type, one number gutter and explicit step indentation", () => {
  using f = author(
    [
      "\\begin{algorithm}[H]",
      "\\caption{Steps}",
      "\\small",
      "\\setlength{\\parskip}{0pt}",
      "\\begin{algorithmic}[1]",
      "\\Statex Input",
      "\\Procedure{Encoder}{}",
      "\\State First",
      "\\State \\hspace{\\algorithmicindent}Second",
      "\\EndProcedure",
      "\\end{algorithmic}",
      "\\end{algorithm}",
    ].join("\n"),
    "\\usepackage{algorithm,algpseudocode}\n",
  );
  const algorithm = f.host.querySelector<HTMLElement>("[data-ink-algorithm]")!;
  const fields = [...algorithm.querySelectorAll<HTMLElement>("[data-ink-field]")];
  const field = (text: string) => fields.find((item) => item.textContent === text)!;
  const size = (text: string) => parseFloat(getComputedStyle(field(text)).fontSize);
  const left = (text: string) => field(text).getBoundingClientRect().left;
  expect(algorithm.textContent).toContain("1:procedure Encoder");
  expect(algorithm.textContent).not.toContain("Encoder()");
  expect(size("First")).toBeLessThan(size("Steps"));
  expect(left("First") - left("Input")).toBeCloseTo(size("First") * 1.5, 0);
  expect(left("Second") - left("First")).toBeCloseTo(size("First") * 1.5, 0);
  expect(f.source()).toBe(f.initial);
});

it.each(["theorem", "lemma", "proposition", "corollary", "proof", "abstract"] as const)(
  "inserts a writable empty %s, including in an existing numbered document",
  async (block) => {
    const declaration =
      block === "proof" || block === "abstract" ? "" : "\\newtheorem{" + block + "}{Statement}\n";
    using f = author("Before\n\nAfter", "\\usepackage{amsthm}\n" + declaration);
    expect(f.view.command({ kind: "insertBlock", block })).toBe(true);
    expect(f.paper.block(1).fields[0]?.text).toBe("");
    if (declaration) expect(f.paper.block(1).statement?.label).toBe("Statement 1");
    await userEvent.keyboard("X");
    expect(f.source()).toBe(
      f.initial.replace("Before", "Before\n\n\\begin{" + block + "}\nX\n\\end{" + block + "}"),
    );
    await userEvent.keyboard("{Backspace}");
    expect(f.paper.block(1).fields[0]?.text).toBe("");
    await userEvent.keyboard("Y");
    expect(createScientexSession(f.source()).paper.block(1).fields[0]?.text).toBe("Y");
  },
);

it("keeps undeclared statements unavailable", () => {
  using f = author("Plain text.");
  expect(f.view.command({ kind: "insertBlock", block: "lemma" })).toBe(false);
  expect(f.source()).toBe(f.initial);
});

it.each([
  "\\section{Results}\\label{sec:results}",
  "\\section[Short]{Results}\n\\label{sec:results}",
  "\\section*{Results}",
])("starts a paragraph after %s without copying heading metadata", async (heading) => {
  using f = author(heading + "\n\nAfter.");
  await userEvent.keyboard("{End}{Enter}Hi");
  expect(f.source()).toBe(f.initial.replace("After.", "Hi\n\nAfter."));
});

it.each(["cite", "ref", "eqref"] as const)(
  "keeps typing after a terminal %s and starts a new paragraph with Enter",
  async (command) => {
    using f = author("Rips and Sabag");
    await userEvent.keyboard("{End} ");
    expect(
      f.view.command(
        command === "cite"
          ? { kind: "insertCitation", key: "paper" }
          : { kind: "insertReference", command, key: "paper" },
      ),
    ).toBe(true);
    await userEvent.keyboard(" study{Enter}Next");
    expect(f.source()).toBe(
      f.initial.replace("Sabag", "Sabag \\" + command + "{paper} study\n\nNext"),
    );
    expect(createScientexSession(f.source()).paper.length).toBe(2);
  },
);

it("places the insertion point before the following line break", async () => {
  using f = author("First\nSecond");
  await userEvent.keyboard("{ArrowRight>5/}");
  expect(f.view.command({ kind: "insertCitation", key: "paper" })).toBe(true);
  await userEvent.keyboard("!");
  expect(f.source()).toBe(f.initial.replace("First", "First\\cite{paper}!"));
});

it.each(["Tab", "ArrowRight"])(
  "moves one matrix cell per %s past alignment padding",
  async (key) => {
    using f = author("Matrix");
    expect(
      f.view.command({
        kind: "insertMatrix",
        environment: "bmatrix",
        rows: 2,
        columns: 2,
        display: true,
      }),
    ).toBe(true);
    await userEvent.keyboard(["1", "2", "3", "4"].join("{" + key + "}"));
    expect(f.source()).toContain("\\begin{bmatrix}{1} & {2} \\\\ {3} & {4}\\end{bmatrix}");
  },
);

it.each([
  ["{Delete}", 0.2],
  ["{Backspace}", 0.8],
  ["{ArrowLeft}{Delete}", 0.8],
] as const)(
  "removes only the selected probability wrapper in a longtable with %s",
  async (key, side) => {
    using f = author(
      "\\begin{longtable}{@{}rcc@{}}\n\\caption{Exact probabilities}\\\\\n\\toprule\n" +
        "$t$ & $\\Prob{X_t=\\station{A}}$ & $\\Prob{X_t=\\station{B}}$\\\\\n" +
        "\\midrule\n0 & 1 & 0\\\\\n\\bottomrule\n\\end{longtable}",
      "\\usepackage{amsmath,amssymb,longtable,booktabs,xcolor}\n" +
        "\\definecolor{ink}{HTML}{18405A}\n" +
        "\\newcommand{\\Prob}[1]{\\mathbb{P}\\!\\left(#1\\right)}\n" +
        "\\newcommand{\\station}[1]{\\textsf{\\textcolor{ink}{#1}}}\n",
    );
    const operators = () => f.host.querySelectorAll("[data-ink-operator-prefix]");
    expect(operators()).toHaveLength(2);
    const first = operators()[0]!;
    expect(first.textContent).toBe("ℙ");
    // The table moves as the math font loads. Resolve the click offset
    // against the final glyph, since the two halves select different fields.
    await document.fonts.ready;
    const box = first.getBoundingClientRect();
    await userEvent.click(first, { position: { x: box.width * side, y: box.height / 2 } });
    await userEvent.keyboard(key);
    const edited = f.initial.replace("\\Prob{X_t=\\station{A}}", "{X_t=\\station{A}}");
    expect(f.source()).toBe(edited);
    expect(operators()).toHaveLength(1);
    expect(f.view.history(false)).toBe(true);
    expect(f.source()).toBe(f.initial);
    expect(operators()).toHaveLength(2);
    expect(f.view.history(true)).toBe(true);
    expect(f.source()).toBe(edited);
  },
);

it("edits a bare argument under an accent without shifting its script", async () => {
  using f = author("\\[\\hat{\\mathbf s}_i\\]");
  await userEvent.keyboard("{End}x");
  expect(f.source()).toContain("\\hat{\\mathbf {sx}}_i");
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("inserts an accent, fills its argument and continues outside it", async () => {
  using f = author("Model");
  await userEvent.keyboard("{End}");
  expect(f.view.apply("inlineMath")).toBe(true);
  await userEvent.keyboard("\\hat x{ArrowRight}+");
  expect(f.source()).toContain("\\hat{x}+");
});

it.each([
  ["$Q\\succeq0$", "${}\\succeq0$", "${R}\\succeq0$"],
  ["$\\Omega\\succeq0$", "$\\Omega\\succeq{}$", "$\\Omega\\succeq{R}$"],
  ["\\[\\frac{1}{2}\\]", "\\[\\frac{}{2}\\]", "\\[\\frac{R}{2}\\]"],
])("keeps the caret when removing the first literal of %s", async (body, empty, filled) => {
  using f = author(body);
  await userEvent.keyboard("{End}{Backspace}");
  expect(f.source()).toBe(f.initial.replace(body, () => empty));
  await userEvent.keyboard("R");
  expect(f.source()).toBe(f.initial.replace(body, () => filled));
  expect(f.view.history(false)).toBe(true);
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("wraps selected prose in a statement and leaves adjacent text intact", async () => {
  using f = author("OneTwoThree", "\\newtheorem{lemma}{Lemma}\n");
  await userEvent.keyboard("{ArrowRight>3/}{Shift>}{ArrowRight>3/}{/Shift}");
  expect(f.view.command({ kind: "insertBlock", block: "lemma" })).toBe(true);
  expect(f.source()).toBe(
    f.initial.replace("OneTwoThree", "One\n\n\\begin{lemma}\nTwo\n\\end{lemma}\n\nThree"),
  );
  expect(f.view.history(false)).toBe(true);
  expect(f.source()).toBe(f.initial);
});

it("keeps the last page visible when the available width differs from the paper metrics", async () => {
  const host = document.createElement("div");
  host.style.cssText = "width:500px;height:480px;overflow:auto";
  const root = document.createElement("div");
  root.style.width = "500px";
  host.append(root);
  document.body.append(host);
  const session = createScientexSession(
    Array.from({ length: 180 }, (_, j) => "A paragraph about navigation " + j + ".").join("\n\n"),
  );
  const view = mountInk(root, session.paper, {
    scrollContainer: host,
    pageMetrics: {
      paperWidth: 610,
      paperHeight: 490,
      marginLeft: 65,
      marginRight: 65,
      marginTop: 60,
      marginBottom: 60,
      gap: 20,
      fontSize: 16,
    },
    writing: "Text",
    formula: "Formula",
    protectedContent: "Protected",
    refused: "Refused",
    unstored: "Unstored",
    editing: () => {},
    hold: () => true,
    toolbar: false,
  });
  try {
    expect(view.pageCount()).toBeGreaterThan(5);
    view.goToPage(view.pageCount());
    await vi.waitFor(() => {
      const bounds = host.getBoundingClientRect();
      const last = root.querySelector('[data-block="179"]')!.getBoundingClientRect();
      expect(last.bottom).toBeGreaterThan(bounds.top);
      expect(last.top).toBeLessThan(bounds.bottom);
    });
  } finally {
    view.unmount();
    host.remove();
  }
});

it("authors a declared statement, formula and proof in a blank paper", async () => {
  using f = author("", "\\usepackage{amsthm}\n\\newtheorem{assumption}{Assumption}\n");
  expect(f.view.command({ kind: "insertStatement", environment: "assumption" })).toBe(true);
  await userEvent.keyboard("Let ");
  expect(f.view.apply("inlineMath")).toBe(true);
  await userEvent.keyboard("x{ArrowRight}.");
  expect(f.view.command({ kind: "insertBlock", block: "proof" })).toBe(true);
  await userEvent.keyboard("Done.");
  const reopened = createScientexSession(f.source());
  expect(reopened.paper.block(0).statement?.label).toBe("Assumption 1");
  expect(reopened.paper.block(1).statement?.environment).toBe("proof");
  expect(f.source()).toContain(
    "\\begin{assumption}\nLet ${x}$.\n\\end{assumption}\n\n\\begin{proof}\nDone.\n\\end{proof}",
  );
});

it.each(["assumption", "proof", "bad}\\\\input{file"])(
  "rejects an undeclared custom statement %s",
  (environment) => {
    using f = author("Before");
    expect(f.view.command({ kind: "insertStatement", environment })).toBe(false);
    expect(f.source()).toBe(f.initial);
  },
);

it("leaves a complete macro expression at its end in a proof", async () => {
  using f = author(
    "\\begin{proof}\nApply\n\\end{proof}",
    "\\newcommand{\\E}{\\mathbb{E}}\n\\newcommand{\\Var}{\\mathrm{Var}}\n",
  );
  await userEvent.keyboard("{End} ");
  expect(f.view.command({ kind: "insertMath", notation: "\\E[x]+\\Var[x]", display: false })).toBe(
    true,
  );
  await userEvent.keyboard("{ArrowRight}.");
  expect(f.source()).toContain("Apply $\\E[x]+\\Var[x]$.");
});
it("tabs over a table formula exit and still reaches it with ArrowRight", async () => {
  using f = author("");
  expect(f.view.command({ kind: "insertTable", rows: 1, columns: 2 })).toBe(true);
  expect(f.view.apply("inlineMath")).toBe(true);
  await userEvent.keyboard("x{Tab}2");
  expect(f.source()).toMatch(/\$\{x\}\$\s*&\s*2/u);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{End}{ArrowRight}.");
  expect(f.source()).toMatch(/\$\{x\}\$\.\s*&\s*2/u);
});

it.each(["frac", "tfrac", "dfrac"])(
  "types on either side of a new %s without leaving inline math",
  async (name) => {
    using f = author("Before after");
    await userEvent.keyboard("{Home}{ArrowRight>7/}");
    expect(f.view.apply("inlineMath")).toBe(true);
    await userEvent.keyboard("\\" + name + " g{ArrowRight}h{ArrowRight}+3");
    const fraction = "{\\" + name + "{g}{h}}";
    expect(f.source()).toContain("$" + fraction + "+3$");
    await userEvent.keyboard("{Home}{ArrowLeft>5/}2");
    expect(f.source()).toContain("$2" + fraction + "+3$");
    expect(f.view.state()).toBe("clean");
  },
);

it("starts a formula command immediately beside existing math without parking the surrounding prose", async () => {
  using f = author("Before $\\frac{g}{h}$the encoder chooses");
  await userEvent.keyboard("{Tab}{Tab}{Tab}j\\tfrac a{ArrowRight}b{ArrowRight}+k");
  expect(f.view.state()).toBe("clean");
  expect(f.source()).toContain("j$\\tfrac{a}{b}+k$the encoder chooses");
});
