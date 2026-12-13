import type { JSONContent } from "@tiptap/core";
import { describe, expect, it } from "vite-plus/test";
import {
  applyLatexVisualDocumentChange,
  projectLatexVisualDocument,
  serializeLatexVisualBlock,
} from "./latexVisualDocument";
import {
  latexEnvironmentContainer,
  latexEnvironmentContainerDefinitions,
} from "./latexEnvironmentContainers";
import { latexKeyboardLiftChange } from "./latexKeyboardLift";

const document = (body: string, preamble = "") =>
  `\\documentclass{article}\n${preamble}\\begin{document}\n${body}\n\\end{document}\n`;

const containers = (node: JSONContent): JSONContent[] =>
  (node.type === "latexScientific" && node.attrs?.layout?.kind === "environment"
    ? [node]
    : []
  ).concat((node.content ?? []).flatMap(containers));

const raws = (node: JSONContent): string[] =>
  node.type === "latexRawBlock" ? [String(node.attrs?.raw)] : (node.content ?? []).flatMap(raws);

/** Replace `from` by `to` in the first text node containing it. */
function editText(content: JSONContent, from: string, to: string): JSONContent {
  const next = structuredClone(content);
  let done = false;
  const visit = (node: JSONContent) => {
    if (done) return;
    if (node.type === "text" && node.text?.includes(from)) {
      node.text = node.text.replace(from, to);
      done = true;
      return;
    }
    node.content?.forEach(visit);
  };
  visit(next);
  if (!done) throw new Error(`no text ${from}`);
  return next;
}

/** The edit leaves every byte but the replaced word in place. */
function expectNarrow(source: string, from: string, to: string) {
  const projection = projectLatexVisualDocument(source);
  const changed = applyLatexVisualDocumentChange(
    source,
    projection,
    editText(projection.content, from, to),
  );
  expect(changed).not.toBeNull();
  expect(changed!.source).toBe(source.replace(from, to));
  return changed!;
}

describe("generic environment containers", () => {
  it("opens an unknown environment's body as editable content inside a container", () => {
    const source = document("\\begin{exercise}\nProve that $x>0$.\n\nThen stop.\n\\end{exercise}");
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    const [container] = containers(projection.content);
    expect(container?.attrs?.environment).toBe("exercise");
    expect(container?.content?.map((child) => child.type)).toEqual(["paragraph", "paragraph"]);
    expect(serializeLatexVisualBlock(projection.content.content![0]!)).toBe(
      "\\begin{exercise}\nProve that $x>0$.\n\nThen stop.\n\\end{exercise}",
    );
  });

  it("saves unchanged and edits only the changed bytes inside and after the body", () => {
    const source = document(
      "\\begin{explain}[Why it works]{2}% opening note\n  Some words here.\n\n  More words.\n\\end{explain} % closing note\n\nAfter the box.",
    );
    const projection = projectLatexVisualDocument(source);
    const same = applyLatexVisualDocumentChange(
      source,
      projection,
      structuredClone(projection.content),
    );
    expect(same?.source).toBe(source);
    expectNarrow(source, "Some words", "Several words");
    expectNarrow(source, "More words", "Most words");
    expectNarrow(source, "After the box", "After the frame");
  });

  it("keeps CRLF line endings and comments on the wrapper lines", () => {
    const source = document(
      "\\begin{refsection}%keep\r\nA paragraph.\r\n\r\nAnother.\r\n\\end{refsection}%end",
    ).replace(/\n/gu, "\r\n");
    expect(projectLatexVisualDocument(source).rawBlocks).toBe(0);
    expectNarrow(source, "Another", "Yet another");
  });

  it("reads optional arguments on the opening line or starting the next line", () => {
    const own = latexEnvironmentContainer("\\begin{ex}[Title]{arg} Body\\end{ex}")!;
    expect(own.arguments).toBe("[Title]{arg}");
    expect("\\begin{ex}[Title]{arg} Body\\end{ex}".slice(own.from, own.to)).toBe(" Body");
    const next = latexEnvironmentContainer("\\begin{ex}\n  [Mandatory]\n  Body\n\\end{ex}")!;
    expect(next.arguments).toBe("[Mandatory]");
    // A brace group on a later line is body content, never bound to the opening.
    const group = latexEnvironmentContainer("\\begin{ex}\n{\\bf Note.} Body\n\\end{ex}")!;
    expect(group.arguments).toBe("");
    expect(latexEnvironmentContainer("\\begin{ex}[open\n\nBody\\end{ex}")).toBeNull();
  });

  it("nests containers and works with lists on either side", () => {
    const source = document(
      [
        "\\begin{outer}",
        "Outer text.",
        "\\begin{inner}",
        "Inner text.",
        "\\end{inner}",
        "\\begin{itemize}",
        "\\item First \\begin{note}Item note.\\end{note}",
        "\\end{itemize}",
        "\\end{outer}",
      ].join("\n"),
    );
    const projection = projectLatexVisualDocument(source);
    expect(raws(projection.content)).toEqual([]);
    expect(containers(projection.content).map((node) => node.attrs?.environment)).toEqual([
      "outer",
      "inner",
      "note",
    ]);
    expectNarrow(source, "Item note", "Item remark");
    expectNarrow(source, "Inner text", "Inner prose");
    expectNarrow(source, "Outer text", "Outer prose");
  });

  it("keeps an environment inside a list item and a list inside an environment editable", () => {
    const source = document(
      "\\begin{itemize}\n\\item Point.\n\n\\begin{aside}\nAside text.\n\\end{aside}\n\\end{itemize}\n\n\\begin{aside}\n\\begin{enumerate}\n\\item One.\n\\end{enumerate}\n\\end{aside}",
    );
    const projection = projectLatexVisualDocument(source);
    expect(raws(projection.content)).toEqual([]);
    expectNarrow(source, "Aside text", "Aside prose");
    expectNarrow(source, "One.", "Two.");
  });

  it("locks one failing child and keeps the rest of the body editable", () => {
    const source = document("\\begin{exercise}\nGood text.\n\n\\weirdmacro{x}[y]\n\\end{exercise}");
    const projection = projectLatexVisualDocument(source);
    expect(containers(projection.content)).toHaveLength(1);
    expect(raws(projection.content)).toEqual(["\\weirdmacro{x}[y]"]);
    expectNarrow(source, "Good text", "Fine text");
  });

  it("keeps environments that are not plain wrappers as exact source", () => {
    for (const body of [
      "\\begin{mytab}\na & b \\\\\nc & d\n\\end{mytab}",
      "\\begin{dmath}\nx = y^2\n\\end{dmath}",
      "\\begin{myverbatim}\n#include <x>\n\\end{myverbatim}",
      "\\begin{odd}\nunbalanced { group\n\\end{odd}",
      "\\begin{odd}\n\\catcode`\\@=11 text\n\\end{odd}",
      "\\begin{circuitikz}\n\\draw (0,0) -- (1,1);\n\\end{circuitikz}",
    ]) {
      const projection = projectLatexVisualDocument(document(body));
      expect(containers(projection.content), body).toHaveLength(0);
      expect(projection.rawBlocks, body).toBeGreaterThan(0);
    }
    // A frame belongs to the slide reader, never to the generic container.
    const frame = projectLatexVisualDocument(
      document("\\begin{frame}{Title}\nSlide text.\n\\end{frame}"),
    );
    expect(containers(frame.content)).toHaveLength(0);
  });

  it("follows what the preamble shows about a definition", () => {
    const preamble = [
      "\\newenvironment{plainbox}{\\par\\small\\itshape}{\\par}",
      "\\newenvironment{hidebox}{\\comment}{\\endcomment}",
      "\\newenvironment{tabbox}{\\begin{tabular}{ll}}{\\end{tabular}}",
      "\\NewEnviron{collected}{\\BODY}",
      "\\lstnewenvironment{snippet}{}{}",
      "\\excludecomment{solutionx}",
      "\\NewDocumentEnvironment{grab}{+b}{#1}{}",
      "\\NewDocumentEnvironment{note}{o}{\\par}{\\par}",
      "",
    ].join("\n");
    const definitions = latexEnvironmentContainerDefinitions(preamble);
    expect(
      Object.fromEntries([...definitions].map(([name, definition]) => [name, definition.kind])),
    ).toEqual({
      plainbox: "plain",
      hidebox: "opaque",
      tabbox: "opaque",
      collected: "opaque",
      snippet: "opaque",
      solutionx: "elsewhere",
      grab: "opaque",
      note: "plain",
    });
    const opened = (name: string) =>
      containers(
        projectLatexVisualDocument(document(`\\begin{${name}}\nWords.\n\\end{${name}}`, preamble))
          .content,
      ).length;
    expect(opened("plainbox")).toBe(1);
    expect(opened("note")).toBe(1);
    expect(opened("hidebox")).toBe(0);
    expect(opened("solutionx")).toBe(0);
  });

  it("deletes a whole container with its content, including locked children", () => {
    const source = document(
      "Before.\n\n\\begin{exercise}\nText.\n\n\\weirdmacro{x}\n\\end{exercise}\n\nAfter.",
    );
    const projection = projectLatexVisualDocument(source);
    const next = structuredClone(projection.content);
    next.content!.splice(1, 1);
    const changed = applyLatexVisualDocumentChange(source, projection, next);
    expect(changed?.source).toBe(document("Before.\n\nAfter."));
  });

  it("refuses a change that joins two containers across their wrapper lines", () => {
    const source = document(
      "\\begin{exercise}\nFirst body.\n\\end{exercise}\n\n\\begin{exercise}\nSecond body.\n\\end{exercise}",
    );
    const projection = projectLatexVisualDocument(source);
    const next = structuredClone(projection.content);
    const [first, second] = next.content!;
    first!.content = [...first!.content!, ...second!.content!];
    next.content!.splice(1, 1);
    expect(applyLatexVisualDocumentChange(source, projection, next)).toBeNull();
  });

  it("refuses reordering locked pieces or containers", () => {
    const source = document(
      "\\begin{exa}\nOne.\n\\end{exa}\n\n\\begin{exb}\nTwo.\n\\end{exb}\n\n\\weirdmacro{1}\n\n\\othermacro{2}",
    );
    const projection = projectLatexVisualDocument(source);
    const swapped = (left: number, right: number) => {
      const next = structuredClone(projection.content);
      [next.content![left], next.content![right]] = [next.content![right]!, next.content![left]!];
      return applyLatexVisualDocumentChange(source, projection, next);
    };
    expect(swapped(0, 1)).toBeNull();
    expect(swapped(2, 3)).toBeNull();
  });

  it("copies the container with its exact source", () => {
    const block = "\\begin{explain}[x]% note\n  Words.\n\\end{explain}";
    const projection = projectLatexVisualDocument(document(block));
    expect(serializeLatexVisualBlock(projection.content.content![0]!)).toBe(block);
  });

  it("opens a passage in another language with its direction", () => {
    const source = document(
      "\\begin{otherlanguage}{ngerman}\nGuten Tag.\n\\end{otherlanguage}",
      "\\usepackage{polyglossia}\n\\setdefaultlanguage{hebrew}\n\\setotherlanguage{german}\n",
    );
    const projection = projectLatexVisualDocument(source);
    expect(projection.rawBlocks).toBe(0);
    expect(projection.content.content![0]!.attrs?.layout).toMatchObject({
      kind: "direction",
      direction: "ltr",
    });
    expectNarrow(source, "Guten Tag", "Guten Abend");
  });

  it("shows a size environment at its size", () => {
    const projection = projectLatexVisualDocument(
      document("\\begin{small}\nSmall words.\n\\end{small}"),
    );
    expect(containers(projection.content)[0]?.attrs?.layout).toMatchObject({
      kind: "environment",
      size: "small",
    });
  });
});

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

/** The change from the projected body to `content`, or null when Visual refuses it. */
function changeBody(source: string, edit: (content: JSONContent[]) => JSONContent[]) {
  const projection = projectLatexVisualDocument(source);
  const content = structuredClone(projection.content.content!);
  return applyLatexVisualDocumentChange(source, projection, {
    type: "doc",
    content: edit(content),
  });
}

describe("protected wrappers and pieces", () => {
  const exercise = document(
    "Before.\n\n\\begin{exercise}[Hard]\nFirst line.\n\\end{exercise}\n\nAfter.",
  );

  it("refuses a selection that crosses one edge of a container", () => {
    // From after "Bef" through "First": deleting, typing or pasting at the join.
    for (const joined of ["Bef line.", "BefX line.", "BefHello line."])
      expect(
        changeBody(exercise, ([, , after]) => [paragraph(joined), after!]),
        joined,
      ).toBeNull();
    // From after "First" through "Aft": the text after the box is pulled inside.
    expect(
      changeBody(exercise, ([before, box]) => [
        before!,
        { ...box!, content: [paragraph("Firster.")] },
      ]),
    ).toBeNull();
    // The same crossings inside a list item.
    const listed = document(
      "\\begin{itemize}\n\\item Before.\n\n\\begin{exercise}\nFirst line.\n\\end{exercise}\n\nAfter.\n\\end{itemize}",
    );
    const item = (content: JSONContent[]) => (nodes: JSONContent[]) => {
      const list = nodes[0]!;
      return [{ ...list, content: [{ ...list.content![0]!, content }] }];
    };
    expect(changeBody(listed, item([paragraph("Bef line."), paragraph("After.")]))).toBeNull();
    // Deleting the whole box is still one edit, and its wrapper goes with its body.
    expect(changeBody(exercise, ([before, , after]) => [before!, after!])?.source).toBe(
      document("Before.\n\nAfter."),
    );
  });

  it("refuses a selection that crosses the edge of a layout, quote, centred group or slide", () => {
    for (const [preamble, box] of [
      ["\\usepackage{multicol}\n", "\\begin{multicols}{2}\nFirst line.\n\\end{multicols}"],
      ["", "\\begin{center}\nFirst line.\n\\end{center}"],
      ["", "\\begin{quote}\nFirst line.\n\\end{quote}"],
    ] as const) {
      const source = document(`Before.\n\n${box}\n\nAfter.`, preamble);
      expect(
        changeBody(source, ([, , after]) => [paragraph("Bef line."), after!]),
        box,
      ).toBeNull();
      expect(
        changeBody(source, ([before, inside]) => [
          before!,
          { ...inside!, content: [paragraph("Firster.")] },
        ]),
        box,
      ).toBeNull();
      // Whole blocks still go, and move in or out of the box.
      expect(changeBody(source, ([before, , after]) => [before!, after!])?.source, box).toBe(
        document("Before.\n\nAfter.", preamble),
      );
      expect(
        changeBody(source, ([before, inside, after]) => [
          { ...inside!, content: [before!, ...inside!.content!] },
          after!,
        ]),
        box,
      ).not.toBeNull();
    }
    // Lifting the quote's paragraph out is Backspace's lift, written as Paragraph writes it.
    const quoted = document("Before.\n\n\\begin{quote}\nFirst line.\n\\end{quote}");
    const projection = projectLatexVisualDocument(quoted);
    const [before, quote] = projection.content.content!;
    expect(
      latexKeyboardLiftChange(
        { projection, setup: quoted },
        { type: "doc", content: [before!, ...quote!.content!] },
      )?.source,
    ).toBe(document("Before.\n\nFirst line."));
    const frames = (body: string) =>
      `\\documentclass{beamer}\n\\begin{document}\n${body}\n\\end{document}\n`;
    const slides = frames(
      "\\begin{frame}\nBefore.\n\\end{frame}\n\n\\begin{frame}\nFirst line.\n\\end{frame}",
    );
    expect(
      changeBody(slides, ([first]) => [{ ...first!, content: [paragraph("Bef line.")] }]),
    ).toBeNull();
    expect(changeBody(slides, ([, second]) => [second!])?.source).toBe(
      frames("\\begin{frame}\nFirst line.\n\\end{frame}"),
    );
  });

  it("refuses removing or crossing spacing and declaration groups inside a container", () => {
    const spaced = document(
      "\\begin{exercise}[Hard]\nFirst line.\n\n\\vspace{1ex}\n\nSecond.\n\\end{exercise}",
    );
    expect(
      changeBody(spaced, ([box]) => [{ ...box!, content: [paragraph("Firstond.")] }]),
    ).toBeNull();
    const skipped = document("\\begin{widget}\nPlain.\n\n\\medskip\n\nNext.\n\\end{widget}");
    expect(
      changeBody(skipped, ([box]) => [
        { ...box!, content: [box!.content![0]!, box!.content![2]!] },
      ]),
    ).toBeNull();
    for (const declaration of ["\\centering", "\\footnotesize"]) {
      const grouped = document(
        `\\begin{widget}\nFirst.\n\n${declaration}\n\nSecond.\n\\end{widget}`,
      );
      expect(
        changeBody(grouped, ([box]) => {
          expect(box!.content![1]!.attrs?.layout?.kind).toBe("contentGroup");
          return [{ ...box!, content: [paragraph("First."), paragraph("Second.")] }];
        }),
        declaration,
      ).toBeNull();
    }
  });

  it("refuses reordering, repeating or crossing a switch", () => {
    const reversed = document(
      "\\setlength{\\parindent}{0pt}\n\n\\begin{widget}\nB.\n\\end{widget}",
    );
    expect(changeBody(reversed, ([piece, box]) => [box!, piece!])).toBeNull();
    const middle = document("A.\n\n\\setlength{\\parindent}{0pt}\n\nB.");
    expect(changeBody(middle, ([a, piece, b]) => [a!, piece!, piece!, b!])).toBeNull();
    expect(changeBody(middle, ([a, piece, b]) => [a!, piece!, b!, piece!])).toBeNull();
    const aligned = document("First.\n\n\\raggedright\n\nSecond.");
    expect(changeBody(aligned, ([first, piece, second]) => [first!, second!, piece!])).toBeNull();
    // Editing on either side of the switch is still a narrow edit.
    expectNarrow(aligned, "Second.", "Second line.");
  });

  it("deletes a nested container whole even when it holds locked source", () => {
    for (const inner of ["B.\n\n\\foo{bar}", "B."]) {
      const source = document(
        `\\begin{widget}\nA.\n\n\\begin{widget}\n${inner}\n\\end{widget}\n\\end{widget}`,
      );
      expect(
        changeBody(source, ([box]) => [{ ...box!, content: [box!.content![0]!] }])?.source,
        inner,
      ).toBe(document("\\begin{widget}\nA.\n\\end{widget}"));
    }
  });
});

describe("deleting a whole container", () => {
  const remove = (body: string) =>
    changeBody(document(body), (nodes) =>
      nodes.filter((node) => node.attrs?.layout?.kind !== "environment"),
    )?.source;

  it("keeps the wrapper comments on lines of their own", () => {
    expect(
      remove("Before.\n\n\\begin{widget}   [Hard] %open\nA.\n\nB.\n\\end{widget}%close\n\nAfter."),
    ).toBe(document("Before.\n\n%open\n%close\n\nAfter."));
    expect(remove("Before.\n\n\\begin{widget} %open\nA.\n\\end{widget} %close")).toBe(
      document("Before.\n\n%open\n%close\n"),
    );
    expect(remove("Before.\n\n\\begin{widget}\nA.\n\\end{widget}\n\nAfter.")).toBe(
      document("Before.\n\nAfter."),
    );
  });
});

describe("environment definitions", () => {
  const opened = (preamble: string, body: string) =>
    projectLatexVisualDocument(document(body, `${preamble}\n`));

  it("binds exactly the arguments the definition declares", () => {
    const cases: [string, string, string][] = [
      ["\\newenvironment{widget}[1]{}{}", "{Key}\nBody.", "{Key}"],
      ["\\newenvironment{widget}[2][D]{}{}", "[Opt]{Key}\nBody.", "[Opt]{Key}"],
      ["\\newenvironment{widget}[1][D]{}{}", "%before\n[Key]\nBody.", "[Key]"],
      ["\\NewDocumentEnvironment{widget}{O{x}m}{}{}", "{Key}\nBody.", "{Key}"],
    ];
    for (const [preamble, inner, label] of cases) {
      const source = document(`\\begin{widget}\n${inner}\n\\end{widget}`, `${preamble}\n`);
      const projection = projectLatexVisualDocument(source);
      const [box] = containers(projection.content);
      expect(box?.attrs?.layout?.label, preamble).toBe(label);
      // The argument is not editable text: changing Key finds nothing to change.
      expect(() => editText(projection.content, "Key", "New"), preamble).toThrow();
      expectNarrow(source, "Body.", "Text.");
    }
    // With no arguments declared, a group on the next line is body text.
    const plain = opened("\\newenvironment{widget}{}{}", "\\begin{widget}{Key}\nA.\n\\end{widget}");
    expect(containers(plain.content)[0]?.attrs?.layout?.label).toBe("");
    expectNarrow(
      document("\\begin{widget}{Key}\nA.\n\\end{widget}", "\\newenvironment{widget}{}{}\n"),
      "Key",
      "New",
    );
  });

  it("keeps an opening TeX might read differently as source", () => {
    for (const [preamble, body] of [
      ["\\newenvironment{widget}[1]{}{}", "x Body."],
      ["\\newenvironment{widget}[1]{}{}", "\n\n{Key} Body."],
      ["\\NewDocumentEnvironment{widget}{o}{}{}", " [Key] Body."],
    ])
      expect(
        containers(opened(preamble!, `\\begin{widget}${body}\n\\end{widget}`).content),
        `${preamble} ${body}`,
      ).toHaveLength(0);
  });

  it("reads each declaration's name and what its body does", () => {
    const keep = (preamble: string, body = "\\begin{widget}{Arg}\nKey.\n\\end{widget}") =>
      containers(opened(preamble, body).content).length;
    expect(keep("\\NewDocumentEnvironment{widget}{mb}{}{}")).toBe(0);
    expect(keep("\\NewDocumentEnvironment{widget}{m +b}{}{}")).toBe(0);
    expect(keep("\\newtcblisting[auto counter]{widget}{listing only}")).toBe(0);
    expect(keep("\\Newassociation{widget}{Output}{answers}")).toBe(0);
    expect(
      keep("\\newenvironment{widget}{\\obeylines}{}", "\\begin{widget}\nKey\nBody.\n\\end{widget}"),
    ).toBe(0);
    expect(
      keep("\\newenvironment{widget}{\\let\\par\\relax}{}", "\\begin{widget}\nKey.\n\\end{widget}"),
    ).toBe(0);
    expect(keep("\\newtcolorbox[auto counter]{widget}[1]{title=#1}")).toBe(1);
  });

  it("classifies a wrapper by an environment defined after it", () => {
    const preamble = [
      "\\newenvironment{widget}{\\begin{otherbox}}{\\end{otherbox}}",
      "\\newenvironment{otherbox}{\\begin{tabular}{c}}{\\end{tabular}}",
      "\\newenvironment{plainer}{\\begin{plainest}}{\\end{plainest}}",
      "\\newenvironment{plainest}{\\small}{}",
      "\\newenvironment{loop}{\\begin{loop}}{\\end{loop}}",
    ].join("\n");
    const kinds = Object.fromEntries(
      [...latexEnvironmentContainerDefinitions(preamble)].map(([name, item]) => [name, item.kind]),
    );
    expect(kinds).toEqual({
      widget: "opaque",
      otherbox: "opaque",
      plainer: "plain",
      plainest: "plain",
      loop: "opaque",
    });
  });
});

describe("bodies Visual cannot read as text", () => {
  const boxes = (body: string, preamble = "\\newenvironment{widget}{}{}\n") =>
    containers(projectLatexVisualDocument(document(body, preamble)).content);

  it("keeps a body whose end a conditional or an open group could move as source", () => {
    const hidden =
      "Before.\n\n\\begin{widget}\nVisible.\n\n\\ifnum 1=0\n\nHidden.\n\\end{widget}\n\\fi\nRest.\n\\end{widget}\n\nAfter.";
    const projection = projectLatexVisualDocument(
      document(hidden, "\\newenvironment{widget}{}{}\n"),
    );
    expect(containers(projection.content)).toHaveLength(0);
    expect(() => editText(projection.content, "Hidden", "Shown")).toThrow();
    for (const body of [
      "Key.\n\n\\begingroup\nRest.",
      "Key.\n\\endgroup\nRest.",
      "Key.\n\n\\bgroup Rest.",
      "\\ifdefined\\foo Key.\\fi",
      "\\unless\\ifx a b Key.\\fi",
    ])
      expect(boxes(`\\begin{widget}\n${body}\n\\end{widget}`), body).toHaveLength(0);
    // Balanced explicit groups are ordinary content.
    expect(boxes("\\begin{widget}\n\\begingroup Key.\\endgroup\n\\end{widget}")).toHaveLength(1);
  });

  it("keeps a body with row endings as source, whatever wraps it", () => {
    const preamble = [
      "\\newenvironment{widget}{\\begin{otherbox}}{\\end{otherbox}}",
      "\\newenvironment{otherbox}{\\begin{tabular}{c}}{\\end{tabular}}",
      "",
    ].join("\n");
    for (const definitions of ["", preamble])
      for (const body of [
        "Key\\\\\nBody.",
        "Key\\\\[2pt]\nBody.",
        "{Key\\\\ Body.}",
        "Key\\cr Body.",
      ])
        expect(boxes(`\\begin{widget}\n${body}\n\\end{widget}`, definitions), body).toHaveLength(0);
  });

  it("keeps a body that changes how lines are read as source", () => {
    for (const command of ["\\obeylines", "\\obeyspaces", "\\everypar{x}"])
      expect(
        boxes(`\\begin{widget}\n${command}\n\nKey\nBody.\n\\end{widget}`),
        command,
      ).toHaveLength(0);
  });
  it("keeps what follows a line or space change at the top level as source", () => {
    for (const command of ["\\obeylines", "\\obeyspaces", "\\everypar{x}"]) {
      const source = document(`${command}\n\nKey\nBody.`);
      expect(raws(projectLatexVisualDocument(source).content), command).toEqual([
        command,
        "Key\nBody.",
      ]);
    }
  });
});

describe("answers a class may hide", () => {
  it("shows exam's solutions as muted solution boxes when answers do not print", () => {
    for (const environment of [
      "solution",
      "solutionorlines",
      "solutionorbox",
      "solutionordottedlines",
      "solutionorgrid",
    ]) {
      const source = `\\documentclass[noanswers]{exam}\n\\begin{document}\n\\begin{${environment}}[2in]\nSecret.\n\\end{${environment}}\n\\end{document}\n`;
      const [box] = containers(projectLatexVisualDocument(source).content);
      expect(box?.attrs?.layout, environment).toMatchObject({
        solution: true,
        hidden: true,
        label: "[2in]",
      });
    }
  });

  it("keeps other answer-like names and exam's lists without items as source", () => {
    for (const environment of ["TheSolution", "solutionbox", "myanswer", "questions", "choices"]) {
      const source = `\\documentclass[noanswers]{exam}\n\\begin{document}\n\\begin{${environment}}[2in]\nSecret.\n\\end{${environment}}\n\\end{document}\n`;
      const projection = projectLatexVisualDocument(source);
      expect(containers(projection.content), environment).toHaveLength(0);
      expect(() => editText(projection.content, "Secret", "Shown"), environment).toThrow();
    }
  });
});

describe("language passages", () => {
  it("never shows a language passage as a left-to-right box it cannot read", () => {
    for (const body of [
      "\\begin{otherlanguage}[variant=x]{arabic}\nKey\n\\end{otherlanguage}",
      "\\begin{otherlanguage}{klingon}\nKey\n\\end{otherlanguage}",
      "\\begin{arabic}\nKey\n\\end{arabic}",
      "\\begin{RTL}[x]\nKey\n\\end{RTL}",
    ]) {
      const projection = projectLatexVisualDocument(document(body));
      expect(containers(projection.content), body).toHaveLength(0);
      expect(() => editText(projection.content, "Key", "New"), body).toThrow();
    }
    const pashto = projectLatexVisualDocument(
      document("\\begin{otherlanguage}{pashto}\nپښتو\n\\end{otherlanguage}"),
    );
    expect(pashto.content.content![0]!.attrs?.layout).toMatchObject({
      kind: "direction",
      direction: "rtl",
    });
  });
});
