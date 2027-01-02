import { lineCaret } from "./lineNavigation";
import { fieldOffset, fieldText } from "./fieldRange";
import type { InkBlock, InkCodeTheme, InkEmbeddedBlock } from "@scientfactory/scientex/display";
import { createNodeRenderer, type MathRenderer, formulaElement } from "./nodes";
import { renderBody } from "./blocks";
import { renderSlideOutline, renderSlideTitle } from "./slides";

// The browser lays out every row with content: prose, formulas and tables.
export function nativeLayout(b: InkBlock) {
  return !!b.tree || structuredLayout(b);
}

// A field index addresses a display run even inside a fraction in a merged
// cell. Text advances cannot estimate the height of these blocks.
export function structuredLayout(b: InkBlock) {
  return (
    !!b.statement ||
    !!b.spacing ||
    !!b.table ||
    !!b.list ||
    !!b.description ||
    !!b.examList ||
    !!b.algorithm ||
    !!b.colorBox ||
    !!b.slide ||
    !!b.slideBlock ||
    !!b.framedBox ||
    !!b.title ||
    !!b.heading ||
    !!b.rich ||
    !!b.figure ||
    !!b.figureLayout ||
    !!b.placeholder ||
    !!b.equationNumber ||
    !!b.alignment ||
    !!b.callout ||
    !!b.columns ||
    !!b.contents ||
    !!b.referenceList ||
    !!b.protectedBlock ||
    b.fields.some((f) => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(f.text))
  );
}

function renderTitle(
  el: HTMLElement,
  title: NonNullable<InkEmbeddedBlock["title"]>,
  root: boolean,
  noteCount = 0,
  band?: InkBlock["titleBand"],
  artwork?: InkBlock["titleArtworks"],
  parts?: InkBlock["titleParts"],
  renderMath?: MathRenderer,
  typed?: Node,
) {
  el.style.textAlign = "center";
  if (root) {
    el.style.cursor = "default";
    // Keep the title's leading blank line and the author/date skips
    // even when the declarations themselves are empty.
    el.style.paddingBlock = band ? ".8em 1em" : "calc(2em + 1lh) 2em";
    // Title, author and date are separate paragraphs. Resolve their
    // additional paragraph skip at the body size, before scaling lines.
    el.style.display = "grid";
    el.style.gridTemplateColumns = "minmax(0,1fr)";
    el.style.rowGap = band ? "0" : "var(--scient-latex-par-gap,0px)";
  }
  for (const [i, line] of title.entries()) {
    if (i >= title.length - noteCount) break;
    const part = document.createElement("div");
    if (root) part.dataset.inkTitleLine = String(i);
    part.textContent = line;
    const author = i === 1 && band?.authors;
    if (band && i > 0) {
      part.style.marginTop = author ? "2em" : "2.8em";
      part.style.lineHeight = "1.1";
    } else if (root && i > 0) {
      part.style.cssText =
        "font-size:var(--scient-latex-size-large,1.1em);line-height:var(--scient-latex-baseline-large,1.2)";
      if (i > 1) part.style.marginTop = "var(--scient-latex-font-size,.9em)";
    }
    const images = artwork?.filter((entry) => entry.line === i);
    if (
      root &&
      (images?.length || author || line.includes("\n") || (noteCount && line.includes("*")))
    ) {
      let start = 0;
      const columns = line.split("\n\n");
      part.replaceChildren();
      if (columns.length > 1) {
        part.style.cssText +=
          ";display:flex;justify-content:center;align-items:start;flex-wrap:wrap;gap:1em 2em";
      }
      for (const column of columns) {
        const text = document.createElement("div");
        if (author && columns.length > 1) text.style.flex = "1 1 16em";
        text.style.whiteSpace = "pre-line";
        text.style.minWidth = "0";
        text.style.overflowWrap = "anywhere";
        for (const token of column.split(/(\*+)/u)) {
          if (!noteCount || !token.startsWith("*")) text.append(token);
          else {
            const sup = document.createElement("sup");
            sup.textContent = token;
            sup.style.lineHeight = "0";
            text.append(sup);
          }
        }
        if (author) {
          const name = document.createElement("strong");
          const first = text.firstChild;
          if (first instanceof Text) {
            const end = first.data.indexOf("\n");
            if (end !== -1) first.splitText(end);
            text.prepend(name);
            name.append(first);
          }
        }
        // Offsets refer to printed characters, including note markers.
        // Walk text inside strong/sup so names and their links keep their position.
        for (const image of images?.toReversed() ?? []) {
          let offset = image.offset - start;
          if (offset < 0 || offset > column.length) continue;
          const slot = document.createElement("span");
          slot.dataset.inkArtwork = image.id;
          slot.dataset.inkTitleImage = "";
          slot.style.cssText =
            "display:inline-block;vertical-align:baseline;line-height:0;max-width:100%";
          slot.style.marginInlineEnd = image.gapInches + "in";
          const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node instanceof Text && offset > node.length) {
            offset -= node.length;
            node = walker.nextNode();
          }
          if (node instanceof Text) node.splitText(offset).before(slot);
          else text.append(slot);
        }
        start += column.length + 2;
        part.append(text);
      }
    }
    if (i === 0) {
      part.setAttribute("role", "heading");
      part.setAttribute("aria-level", "1");
      part.style.cssText = root
        ? "font-size:var(--scient-latex-size-LARGE,1.58em);line-height:var(--scient-latex-baseline-LARGE,1.2);margin-bottom:calc(1.5 * var(--scient-latex-font-size,.6333em))"
        : "font-size:1.35em;font-weight:bold;margin-bottom:4px";
    }
    if (i === 0 && root) part.style.fontFamily = "var(--ink-title-font,inherit)";
    if (i === 0 && band) {
      part.style.borderBlock = "2px solid currentColor";
      part.style.paddingBlock = ".75em";
      part.style.fontVariantCaps = "small-caps";
      part.style.marginBottom = ".55em";
    }
    const pieces = parts?.[i];
    if (i === 0 && typed) {
      const empty = !typed.textContent?.replace(/\u200b/gu, "").trim();
      part.replaceChildren(typed);
      if (empty) {
        const hint = document.createElement("span");
        hint.textContent = line;
        hint.style.opacity = ".4";
        hint.setAttribute("aria-hidden", "true");
        part.append(hint);
      }
      part.dir = "auto";
      part.style.cursor = "text";
      part.style.minHeight = "1lh";
      part.style.whiteSpace = "pre-wrap";
      part.style.overflowWrap = "anywhere";
    } else if (pieces) {
      part.replaceChildren();
      part.dir = "auto";
      part.style.whiteSpace = "pre-line";
      part.style.overflowWrap = "anywhere";
      for (const piece of pieces) {
        if (piece.kind === "text") {
          part.append(piece.text);
          continue;
        }
        const preview = piece.kind === "math" && renderMath?.(piece.expression);
        const token = preview ? formulaElement(false) : document.createElement("code");
        token.setAttribute("dir", "ltr");
        if (preview) token.append(preview);
        else token.textContent = piece.text;
        part.append(token);
      }
    }
    el.append(part);
    if (i === 0 && band?.label) {
      const label = document.createElement("div");
      label.style.fontVariantCaps = "small-caps";
      label.textContent = band.label;
      el.append(label);
    }
  }
}

function decorateBlock(el: HTMLElement, b: InkEmbeddedBlock, size?: number) {
  if (b.alignment) {
    el.style.textAlign = b.alignment;
  }
  if (b.callout) {
    if (b.callout.kind === "note") {
      if (size === undefined) {
        el.style.cssText =
          "border-inline-start:3px solid #d97706;background:#fffbeb;border-radius:4px;padding:6px 10px;margin-block:6px;font-size:0.88em";
      } else {
        el.style.borderInlineStart = "3px solid #d97706";
        el.style.background = "#fffbeb";
        el.style.borderRadius = "4px";
        el.style.padding = "6px 10px";
        el.style.marginBlock = "6px";
        el.style.fontSize = Math.round(size * 0.88) + "px";
      }
    } else if (
      b.callout.kind === "quote" ||
      b.callout.kind === "quotation" ||
      b.callout.kind === "verse"
    ) {
      el.style.paddingInline = "2.7em";
      el.style.paddingBlock = ".7em";
    }
    if (b.callout.color) el.style.color = b.callout.color;
    if (b.callout.sans) el.style.fontFamily = "var(--scient-latex-sans-font,system-ui,sans-serif)";
    if (size !== undefined && b.callout.scale) el.style.fontSize = size * b.callout.scale + "px";
  }
  if (b.statement) {
    const abstract = b.statement.environment === "abstract";
    if (abstract) {
      el.style.textIndent = "1.5em";
      el.style.padding = "1.22em 2.7em .38em";
      el.style.fontSize =
        "var(--scient-latex-size-small, " +
        (size === undefined ? "0.9em" : size * 0.91 + "px") +
        ")";
      el.style.textAlign = "justify";
    }
    if (!abstract)
      el.style.paddingBlock = b.statement.environment === "proof" ? ".32em .44em" : ".45em";
    if (b.statement.italic) el.style.fontStyle = "italic";
    if (b.statement.label) {
      const label = document.createElement("strong");
      label.style.fontStyle = "normal";
      if (abstract)
        label.style.cssText = "display:block;text-align:center;text-indent:0;margin-bottom:.4em";
      if (b.statement.environment === "proof")
        label.style.cssText = "font-weight:normal;font-style:italic";
      const first = b.tree?.kind === "row" ? b.tree.items[0] : undefined;
      const hasNote = first?.kind === "row" && first.presentation === "note";
      label.textContent =
        b.statement.label +
        (abstract || hasNote || /[.!?]$/u.test(b.statement.label) ? "" : ".") +
        " ";
      el.append(label);
    }
  }
}

function prepareEmbedded(target: HTMLElement, blk: InkEmbeddedBlock, protectedContent: string) {
  if (blk.spacing) {
    target.style.height = blk.spacing + "em";
    target.setAttribute("aria-hidden", "true");
    return;
  }
  if (blk.title) {
    renderTitle(target, blk.title, false);
    return;
  }
  if (blk.contents) {
    target.style.cssText =
      "border:1px solid #e2e8f0;border-radius:6px;padding:8px 12px;margin-block:4px";
    const h = document.createElement("div");
    h.style.cssText = "font-weight:bold;margin-bottom:4px";
    h.textContent = blk.contents.heading;
    target.append(h);
    for (const item of blk.contents.items) {
      const line = document.createElement("div");
      line.style.cssText =
        "padding-inline-start:" + Math.max(0, item.level - 1) * 16 + "px;font-size:0.9em";
      line.textContent = [item.number, item.label].filter(Boolean).join("  ");
      target.append(line);
    }
    return;
  }
  if (blk.protectedBlock) {
    target.style.cssText =
      "border:1px dashed #cbd5e1;border-radius:5px;padding:5px 10px;display:flex;align-items:center;justify-content:space-between;gap:8px;margin-block:4px";
    const lbl = document.createElement("span");
    lbl.style.cssText =
      "font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#475569";
    lbl.textContent = blk.protectedBlock.label;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.inkChip = "1";
    btn.textContent = protectedContent;
    btn.style.cssText =
      "font-family:system-ui,-apple-system,sans-serif;font-size:12px;padding:2px 7px;border:1px solid #cbd5e1;border-radius:4px;background:#f8fafc;color:#1e293b;cursor:pointer";
    target.append(lbl, btn);
    return;
  }

  decorateBlock(target, blk);
  return true;
}
export function semanticRow(
  b: InkBlock,
  width: number,
  protectedContent: string,
  size = 21,
  highlightListing?: (element: HTMLElement, theme: InkCodeTheme) => void,
  renderMath?: MathRenderer,
) {
  const el = document.createElement("div");
  el.dir = "auto";
  el.style.cssText =
    "font-family:var(--scient-latex-font-family,'KaTeX_Main','Cambria','Times New Roman',serif);line-height:var(--scient-latex-line-height,1.28);text-align:var(--scient-latex-text-align,justify);white-space:pre-wrap;overflow-wrap:anywhere;padding:.14em 0;box-sizing:border-box;cursor:text;width:" +
    width +
    "px";
  el.style.fontSize = size + "px";
  if (width < size * 28) el.style.textAlign = "start";
  else if ((!b.display && !b.alignment && !b.callout) || b.statement) {
    // Let the browser choose a better penultimate break for a stranded
    // final word. Its language dictionary adds discretionary hyphens to
    // prose without inserting characters into the editable source.
    el.style.textWrapStyle = "pretty";
    el.style.hyphens = "auto";
    el.style.setProperty("hyphenate-limit-chars", "6 3 3");
    el.style.wordSpacing = "var(--ink-word-spacing,normal)";
    el.style.letterSpacing = "var(--ink-letter-spacing,normal)";
  }
  if (!b.display && !b.callout && !b.statement) {
    // Display equations supply their own vertical glue. Paragraph
    // spacing only belongs at a genuine paragraph break.
    el.style.paddingBlockStart = "var(--ink-prose-padding,.14em)";
    el.style.paddingBlockEnd = b.paragraphBreak
      ? "var(--scient-latex-par-gap,.14em)"
      : "var(--ink-prose-padding,.14em)";
  }
  if (b.spacing) {
    el.style.height = b.spacing + "em";
    el.style.padding = "0";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
  if (b.contents) {
    el.style.cursor = "default";
    el.style.border = "1px solid #e2e8f0";
    el.style.borderRadius = "6px";
    el.style.padding = "10px 14px";
    el.style.marginBlock = "8px";
    const heading = document.createElement("div");
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "2");
    heading.style.cssText = "font-weight:bold;font-size:1.15em;margin-bottom:6px";
    heading.textContent = b.contents.heading;
    el.append(heading);
    if (!b.contents.items.length) {
      const empty = document.createElement("div");
      empty.style.cssText =
        "font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#64748b";
      empty.textContent = "Generated from document headings";
      el.append(empty);
    } else {
      for (const item of b.contents.items) {
        const line = document.createElement("div");
        line.style.cssText =
          "padding-inline-start:" +
          Math.max(0, item.level - 1) * 18 +
          "px;font-size:0.92em;line-height:1.45";
        line.textContent = [item.number, item.label].filter(Boolean).join("  ");
        el.append(line);
      }
    }
    return el;
  }
  if (b.referenceList) {
    el.style.cursor = "default";
    el.style.paddingBlock = "1.3em .3em";
    const heading = document.createElement("div");
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "2");
    heading.style.cssText =
      "font-weight:bold;font-size:var(--scient-latex-section-size,1.32em);margin-bottom:.85em";
    heading.textContent = b.referenceList.heading;
    el.append(heading);
    const entries = b.referenceList.entries;
    if (!entries) {
      el.append(b.referenceList.detail);
      return el;
    }
    el.dataset.inkBibliography = "";
    for (const entry of entries) {
      const item = document.createElement("div");
      item.dataset.inkBibliographyKey = entry.key;
      item.style.cssText = "display:flex;align-items:baseline;gap:.5em;padding-block-end:.45em";
      const label = document.createElement("span");
      label.textContent = "[" + entry.label + "]";
      label.style.flex = "none";
      const body = document.createElement("span");
      body.textContent = entry.body;
      if (entry.emphasis) {
        const emphasis = document.createElement("em");
        emphasis.textContent = entry.emphasis;
        body.append(emphasis);
      }
      if (entry.tail) body.append(entry.tail);
      if (entry.authorYear) {
        item.style.display = "block";
        item.style.paddingInlineStart = "1em";
        item.style.textIndent = "-1em";
        item.append(body);
      } else item.append(label, body);
      el.append(item);
    }
    return el;
  }
  if (b.protectedBlock) {
    el.dataset.inkObject = "protected";
    el.style.cursor = "default";
    el.style.border = "1px dashed #cbd5e1";
    el.style.borderRadius = "6px";
    el.style.padding = "8px 12px";
    el.style.display = "flex";
    el.style.alignItems = "center";
    el.style.justifyContent = "space-between";
    el.style.gap = "8px";
    const label = document.createElement("span");
    label.style.cssText =
      "font-family:system-ui,-apple-system,sans-serif;font-size:12px;color:#475569";
    label.textContent = b.protectedBlock.label;
    if (b.equationNumber) {
      const number = document.createElement("bdi");
      number.dir = "ltr";
      number.textContent = b.equationNumber;
      label.style.overflowWrap = "anywhere";
      label.append(" ", number);
    }
    const preview = b.protectedBlock.formula && renderMath?.(b.protectedBlock.formula);
    if (preview) {
      const math = formulaElement(true);
      math.append(preview);
      label.replaceChildren(math);
      label.style.cssText = "min-width:0;overflow:auto";
      label.setAttribute("aria-label", b.protectedBlock.formula!);
    }
    const actions = document.createElement("span");
    actions.style.cssText = "display:inline-flex;align-items:center;gap:6px";
    const inspectBtn = document.createElement("button");
    inspectBtn.type = "button";
    inspectBtn.dataset.inkInspect = "1";
    inspectBtn.textContent = "Edit here";
    inspectBtn.style.cssText =
      "font-family:system-ui,-apple-system,sans-serif;font-size:12px;padding:3px 8px;border:1px solid #cbd5e1;border-radius:4px;background:#ffffff;color:#1e293b;cursor:pointer";
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = protectedContent;
    button.style.cssText =
      "font-family:system-ui,-apple-system,sans-serif;font-size:12px;padding:3px 8px;border:1px solid #cbd5e1;border-radius:4px;background:#f8fafc;color:#1e293b;cursor:pointer";
    actions.append(inspectBtn, button);
    el.append(label, actions);
    return el;
  }

  decorateBlock(el, b, size);
  if (b.title) {
    renderTitle(
      el,
      b.title,
      true,
      b.titleNoteCount,
      b.titleBand,
      b.titleArtworks,
      b.titleParts,
      renderMath,
      b.fields.length && b.tree
        ? createNodeRenderer(b, protectedContent, () => {}, renderMath)(b.tree)
        : undefined,
    );
    if (b.titleNoteCount) {
      const aside = noteArea(el);
      for (const line of b.title.slice(-b.titleNoteCount)) {
        const part = document.createElement("div");
        part.style.textIndent = "1.4em";
        part.textContent = line;
        aside.append(part);
      }
    }
    return el;
  }
  if (b.heading) {
    el.setAttribute("role", "heading");
    el.setAttribute("aria-level", String(Math.max(1, b.heading.level)));
    const chapter = b.heading.level === 0;
    const section = b.heading.level === 1;
    if (b.heading.level <= 2) el.style.fontFamily = "var(--ink-heading-font,inherit)";
    const key = section ? "section" : b.heading.level === 2 ? "subsection" : "subsubsection";
    const fallback = size * (section ? 1.32 : b.heading.level === 2 ? 1.1 : 1);
    el.style.fontSize = chapter
      ? size * 2.07 + "px"
      : "var(--scient-latex-" + key + "-size," + fallback + "px)";
    el.style.fontWeight = "bold";
    el.style.textAlign = "start";
    el.style.lineHeight = b.heading.startsPage ? "1.07" : "1.18";
    const before = (level: number) =>
      level === 0
        ? "2em"
        : level === 1
          ? "var(--scient-latex-section-before, calc(3.5 * var(--scient-latex-normal-ex, .325em)))"
          : "calc(3.25 * var(--scient-latex-normal-ex, .39em))";
    const after = chapter ? "1.6em" : section ? "var(--scient-latex-section-after,.56em)" : ".59em";
    el.style.paddingBlockStart = b.heading.startsPage ? "0" : before(b.heading.level);
    // Consecutive headings share the larger skip. The next heading owns
    // its leading space so pagination can still remove it at a page top.
    el.style.paddingBlockEnd = b.heading.nextLevel
      ? `max(0px, calc(${after} - ${before(b.heading.nextLevel)}))`
      : after;
    if (b.heading.number) {
      const number = document.createElement("span");
      number.textContent = b.heading.number;
      number.style.marginInlineEnd = ".8em";
      el.append(number, " ");
    }
  } else if (
    b.display &&
    !b.list &&
    !b.description &&
    !b.examList &&
    !b.algorithm &&
    !b.colorBox &&
    !b.slide &&
    !b.slideBlock &&
    !b.framedBox &&
    !b.statement &&
    !b.callout &&
    !b.alignment &&
    !b.columns &&
    !b.figureLayout
  ) {
    el.style.textAlign = "center";
    el.style.paddingBlock = b.table ? ".54em" : ".2em";
    if (
      b.tree?.kind === "row" &&
      b.tree.items[0]?.kind === "row" &&
      b.tree.items[0].presentation === "display"
    )
      el.style.paddingBlock = "0";
  }
  if (b.noIndent && b.rich && !b.callout && b.tree?.kind === "row" && b.tree.items.length === 1) {
    if (!b.alignment) el.style.textAlign = "start";
    el.style.paddingBlock = "0";
    el.style.lineHeight = "1.02";
  }
  if (b.figure) {
    el.dataset.inkObject = "figure";
    const frame = document.createElement("div");
    frame.dataset.inkFigure = "";
    frame.style.cssText =
      "height:var(--ink-figure-height,240px);max-height:240px;display:flex;align-items:center;justify-content:center;overflow:hidden";
    el.append(frame);
    // The label is generated by the same counter used for references.
    // Keep it outside the caption field so edits only address its source.
    if (b.figurePrefix) {
      frame.style.marginBlockEnd = ".65em";
      el.append(b.figurePrefix);
    }
  }

  const draw = createNodeRenderer(
    b,
    protectedContent,
    (target, block) => {
      if (b.slide && block.slideTitleRoles) return renderSlideTitle(target, block, b.slide);
      if (b.slide && block.contents?.items.length)
        return renderSlideOutline(target, block.contents);
      if (b.slide && block.slideScale) target.style.fontSize = block.slideScale + "em";
      // Column order follows the slide. An English algorithm in the second
      // column of an RTL frame must not reverse the grid itself.
      if (b.slide && block.columns) target.removeAttribute("dir");
      if (prepareEmbedded(target, block, protectedContent)) appendBody(target, block, false);
    },
    renderMath,
  );
  function appendBody(target: HTMLElement, block: InkEmbeddedBlock, root: boolean) {
    if (block.statement?.environment === "abstract" && block.tree) {
      // A block-level heading consumes CSS text-indent. Start the abstract
      // body in its own paragraph so the first line receives the indent.
      const paragraph = document.createElement("div");
      paragraph.append(draw(block.tree));
      target.append(paragraph);
    } else renderBody(size, target, block, draw, width, protectedContent, root);
    if (
      block.statement?.label &&
      block.statement.environment !== "abstract" &&
      !block.statement.end
    ) {
      // A theorem opening directly with a list shares its heading line with
      // the first marker. Let wrapped lines return to the list's own indent.
      let body = block.tree;
      while (body?.kind === "row" && !body.presentation && body.items.length === 1)
        body = body.items[0]!;
      if (
        body?.kind === "row" &&
        (body.presentation === "list" || body.presentation === "orderedList")
      ) {
        const label = target.querySelector<HTMLElement>(":scope > strong");
        const list = target.querySelector<HTMLElement>("ol,ul");
        const first = list?.firstElementChild;
        if (label && list && first instanceof HTMLElement) {
          label.style.cssFloat = "inline-start";
          label.style.marginInlineEnd = ".75em";
          list.style.marginBlock = "0";
          first.style.listStylePosition = "inside";
        }
      }
    }
    if (block.listing?.theme?.language) highlightListing?.(target, block.listing.theme);
    if (block.statement?.end) {
      const end = document.createElement("span");
      end.style.cssText = "float:inline-end;margin-inline-start:.6em";
      end.textContent = "\u25a1";
      target.append(end);
    }
  }
  appendBody(el, b, true);
  // HTML dir=auto looks through MathML. Isolate inline formulas before
  // measuring so a leading symbol cannot set the direction of the prose.
  if (b.paragraph || b.richParagraph)
    for (const formula of el.querySelectorAll("math[data-ink-inline]")) {
      const wrapper = document.createElement("span");
      wrapper.dir = "ltr";
      formula.replaceWith(wrapper);
      wrapper.append(formula);
    }
  if (b.statement?.environment === "proof") el.dataset.inkProof = "";
  if (b.display && !b.equationNumber && el.firstElementChild?.localName === "math") {
    // Halfway between TeX's short and full skips. The choice depends on where
    // the line above ends, which is unknown here.
    el.style.paddingBlock = ".5em";
    el.style.setProperty("--ink-align-padding", ".24em");
    el.dataset.inkScrollable = "";
    el.style.overflowX = "auto";
    el.style.scrollbarWidth = "none";
  }
  // Move the same field elements so editing and hit testing also work in notes.
  const notes = el.querySelectorAll<HTMLElement>("[data-ink-footnote]");
  if (notes.length) {
    // Chromium counts a trailing positioned sibling when deciding which
    // inline line is last. End the paragraph before the out-of-flow notes
    // so a short final line isn't stretched across the whole text column.
    // Keep notes last in field order and directly attached to the row.
    const body = document.createElement("div");
    while (el.firstChild) body.append(el.firstChild);
    el.append(body);
    const aside = noteArea(el);
    notes.forEach((note, index) => {
      const marker = document.createElement("sup");
      marker.textContent = String(index + (b.noteStart ?? 1));
      marker.style.cssText = "font-size:.68em;line-height:0";
      note.replaceWith(marker);
      note.prepend(marker.cloneNode(true), " ");
      note.style.display = "block";
      note.style.textIndent = "1.4em";
      aside.append(note);
    });
  }
  return el;
}

function noteArea(el: HTMLElement) {
  const aside = document.createElement("aside");
  aside.dataset.inkNotes = "";
  aside.style.cssText =
    "position:absolute;inset-inline:0;top:100%;padding-top:.75em;font-size:.8em;font-weight:normal;font-style:normal;line-height:1.2;text-align:start;text-indent:0";
  const rule = document.createElement("div");
  rule.style.cssText = "border-top:1px solid currentColor;width:40%;margin-bottom:.25em";
  aside.append(rule);
  el.append(aside);
  return aside;
}

// Choose the top-level atom by horizontal extent before comparing
// distances within it. A click in the gutter at numerator height is
// still in the parent row, as is a click on a digit beside the fraction.
function cellTarget(cell: Element, x: number): Element {
  const row = cell.firstElementChild;
  if (row?.localName !== "mrow" || row.hasAttribute("data-ink-field")) return cell;
  for (const atom of row.children) {
    if (atom.hasAttribute("data-ink-boundary")) continue;
    const box = atom.getBoundingClientRect();
    if (x < box.left) {
      const before = atom.previousElementSibling;
      if (before?.hasAttribute("data-ink-boundary")) return before;
      break;
    }
    if (x <= box.right) {
      if (atom.hasAttribute("data-ink-field") || atom.querySelector("[data-ink-field]"))
        return atom;
      break;
    }
  }
  const last = row.lastElementChild;
  if (last?.hasAttribute("data-ink-boundary") && x >= last.getBoundingClientRect().left)
    return last;
  return cell;
}

// caretRangeFromPoint truncates its coordinates to whole pixels, so just past
// the middle of a space or period it still returns the position before it.
function caretAt(x: number, y: number) {
  if ("caretPositionFromPoint" in document) {
    const position = document.caretPositionFromPoint(x, y);
    return position && { node: position.offsetNode, offset: position.offset };
  }
  const range = (document as Document).caretRangeFromPoint(x, y);
  return range && { node: range.startContainer, offset: range.startOffset };
}

export function nativeHit(el: HTMLElement, x: number, y: number) {
  // Captured drags can leave the viewport. Resolve the innermost cell
  // in the same client coordinates even when hit testing returns null.
  const hit = document.elementFromPoint(x, y);
  // A generated operator has no text offset of its own. Resolve the two
  // sides to the outer row and the start of its argument, respectively.
  let operator = hit?.closest("[data-ink-operator-prefix]");
  // Some MathML hit tests return the enclosing row instead of its token.
  if (!operator && hit instanceof MathMLElement && el.contains(hit)) {
    for (const prefix of hit.querySelectorAll("[data-ink-operator-prefix]")) {
      const box = prefix.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
        operator = prefix;
        break;
      }
    }
  }
  if (operator && el.contains(operator)) {
    const rect = operator.getBoundingClientRect();
    const inside = operator.nextElementSibling?.querySelector("[data-ink-field]");
    if (inside && x >= rect.left + rect.width / 2) {
      return { field: Number(inside.getAttribute("data-ink-field")), caret: 0 };
    }
    const outside = operator.parentElement?.previousElementSibling;
    if (outside?.hasAttribute("data-ink-field")) {
      return {
        field: Number(outside.getAttribute("data-ink-field")),
        caret: fieldText(outside).length,
      };
    }
  }
  let cell = hit?.closest("mtd,td,th");
  if (!hit || !el.contains(hit)) {
    for (const candidate of el.querySelectorAll("mtd,td,th")) {
      const rect = candidate.getBoundingClientRect();
      if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) cell = candidate;
    }
  }
  const scope = cell && el.contains(cell) ? cell : el;
  const target = scope.localName === "mtd" ? cellTarget(scope, x) : scope;
  const fields = target.hasAttribute("data-ink-field")
    ? [target]
    : target.querySelectorAll("[data-ink-field]");
  // In a paragraph indent the next line can be closer in Euclidean
  // distance than the first letter. Prefer a run on the clicked line.
  // So does an inline object such as a citation. A field under the pointer
  // can overlap a nearby fraction, so distance still decides there.
  const inLine =
    hit === el ||
    (!!hit &&
      el.contains(hit) &&
      !hit.closest("[data-ink-field]") &&
      getComputedStyle(hit).display === "inline");
  let onLine = false;
  let best: Element | undefined,
    distance = Infinity;
  for (const f of fields)
    for (const rect of f.getClientRects()) {
      const dx = Math.max(0, rect.left - x, x - rect.right),
        dy = Math.max(0, rect.top - y, y - rect.bottom);
      const d = dx * dx + dy * dy;
      const sameLine = inLine && dy === 0 && f instanceof HTMLSpanElement;
      if (sameLine === onLine ? d < distance : sameLine) {
        onLine = sameLine;
        best = f;
        distance = d;
      }
    }
  if (!best) return null;
  const position = caretAt(x, y);
  const exact = position && best.contains(position.node);
  const field = Number(best.getAttribute("data-ink-field"));
  const box = best.getBoundingClientRect();
  let caret = x > box.left ? best.textContent.length : 0;
  if (exact) {
    const prefix = document.createRange();
    prefix.selectNodeContents(best);
    prefix.setEnd(position.node, position.offset);
    caret = prefix.toString().length;
  } else if (position && best instanceof HTMLSpanElement && el.contains(position.node)) {
    // Beside a formula, citation or adjacent run, use the end of this run
    // that meets it in the text. Left and right depend on the script, and
    // the run's bounding box can cover several lines.
    const run = document.createRange();
    run.selectNodeContents(best);
    caret = run.comparePoint(position.node, position.offset) < 0 ? 0 : best.textContent.length;
  } else if (best instanceof MathMLElement) {
    // The browser can answer with the base of a stack for a point in its label.
    return { field, caret: lineCaret(best, box, x) };
  }
  return { field, caret: fieldOffset(best, caret) };
}
