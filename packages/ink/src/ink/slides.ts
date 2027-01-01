import type { InkEmbeddedBlock, InkSlide } from "@scientfactory/scientex/display";
import type { DrawNode } from "./nodes";

// Measurement and rendering must agree before the slide enters the viewport.
// The aspect is the minimum canvas size. Long material still grows the card.
export function slideHeight(slide: InkSlide, width: number) {
  const [w, h] = (slide.aspect ?? "").split("/").map(Number);
  const ratio = w && h && w > 0 && h > 0 ? h / w : 3 / 4;
  return Math.round(width * (Number.isFinite(ratio) ? ratio : 3 / 4));
}

function band(left: string, right: string) {
  const bar = document.createElement("div");
  bar.dir = "ltr";
  bar.setAttribute("aria-hidden", "true");
  bar.style.cssText =
    "display:grid;grid-template-columns:1fr 1fr;background:linear-gradient(to right,#000 50%,#3333b3 50%);color:white;font-size:.57em;line-height:1.18;user-select:none;padding-block:.22em";
  for (const [index, label] of [left, right].entries()) {
    const part = document.createElement("span");
    part.style.cssText =
      "padding-inline:1.3em;min-width:0;white-space:pre;overflow:hidden;text-overflow:ellipsis;text-align:" +
      (index ? "left" : "right");
    part.textContent = label;
    bar.append(part);
  }
  return bar;
}

function frameHeading(s: InkSlide, draw: DrawNode) {
  const header = document.createElement("div");
  header.dataset.inkSlideHeading = "";
  header.style.cssText = "padding:.32em 3.5%;color:var(--ink-slide-accent);line-height:1.18";
  if (s.design?.style === "split")
    header.style.cssText +=
      ";background:linear-gradient(to right,#3333b3,#000);color:white;box-shadow:0 .15em .16em #0006";
  if (s.design?.style === "minimal") {
    header.style.cssText += ";background:#23373b;color:white;padding:.68em 3%;font-weight:600";
    if (s.design.background && s.design.foreground) {
      header.style.backgroundColor = s.design.background;
      header.style.color = s.design.foreground;
    }
  }
  if (s.title) {
    const h = document.createElement("div");
    h.setAttribute("role", "heading");
    h.setAttribute("aria-level", "2");
    h.style.fontSize = s.design?.style === "minimal" ? "1.1em" : "1.32em";
    h.append(draw(s.title));
    header.append(h);
  }
  if (s.subtitle) {
    const sub = document.createElement("div");
    sub.style.fontSize = ".82em";
    sub.append(draw(s.subtitle));
    header.append(sub);
  }
  return header;
}

export function renderSlide(target: HTMLElement, draw: DrawNode, s: InkSlide, width: number) {
  const card = document.createElement("section");
  card.dataset.inkSlide = "1";
  card.setAttribute("aria-label", s.number ? "Slide " + s.number : "Slide");
  const { style, background, foreground, serif, sections, footer } = s.design ?? {};
  const split = style === "split" && !s.plain;
  card.style.cssText =
    "position:relative;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:3px;background:white;margin-block:10px;display:flex;flex-direction:column;text-align:start;line-height:1.21;word-spacing:normal;letter-spacing:normal";
  const height = slideHeight(s, width);
  card.style.minHeight = height + "px";
  if (style) card.dataset.inkSlideStyle = style;
  if (style === "faded") card.style.backgroundImage = "linear-gradient(#cccced,transparent 13%)";
  if (background || style === "minimal") card.style.backgroundColor = background ?? "#fafafa";
  card.style.color = foreground ?? (style === "minimal" ? "#23373b" : "#000");
  if (style === "minimal") {
    card.style.setProperty("--ink-slide-link", "currentColor");
    card.style.lineHeight = "1.3";
  }
  card.style.setProperty(
    "--ink-slide-accent",
    foreground || background || style === "minimal" ? "currentColor" : "#3333b3",
  );
  if (!serif)
    card.style.fontFamily = "var(--scient-latex-sans-font,KaTeX_SansSerif),Arial,sans-serif";
  // Standard 4:3 slides span 12.8 cm, wide slides 16 cm, at 10.95 pt.
  if (!s.poster) card.style.fontSize = width / (height < width * 0.7 ? 41.58 : 33.26) + "px";
  if (split && sections?.length) card.append(band(sections.join("\n"), ""));
  if (s.title || s.subtitle) card.append(frameHeading(s, draw));
  const body = document.createElement("div");
  body.dataset.inkSlideBody = "";
  body.style.cssText =
    "flex:1 0 auto;padding:.58em 7.8125%;display:flex;flex-direction:column;gap:.08em";
  if (style === "minimal") body.style.paddingBlock = ".75em";
  body.style.justifyContent =
    s.align === "t" ? "flex-start" : s.align === "b" ? "flex-end" : "center";
  for (const item of s.items) body.append(draw(item));
  card.append(body);
  if (split && footer?.some(Boolean))
    card.append(band(footer[0].replace(/\s+/gu, " "), footer[1].replace(/\s+/gu, " ")));
  if (!s.plain && s.number !== undefined) {
    const number = document.createElement("span");
    number.dir = "ltr";
    number.style.cssText =
      "position:absolute;inset-inline-end:.75em;font:.58em system-ui,sans-serif;opacity:.65;user-select:none;pointer-events:none";
    number.style.bottom = split ? "2.1em" : ".45em";
    number.textContent = String(s.number);
    card.append(number);
  }
  target.append(card);
}

export function renderSlideTitle(target: HTMLElement, block: InkEmbeddedBlock, slide: InkSlide) {
  const title = document.createElement("div");
  const minimal = slide.design?.style === "minimal";
  const split = slide.design?.style === "split";
  target.style.textAlign = minimal ? "start" : "center";
  title.style.cssText = "line-height:1.32;color:var(--ink-slide-accent)";
  if (split)
    title.style.cssText +=
      ";background:#3333b3;color:white;border-radius:.32em;padding:.8em .4em;box-shadow:.24em .3em .15em #0005";
  if (minimal) title.style.cssText += ";border-bottom:1px solid #eb811b;padding-block:.7em 1.6em";
  let group: HTMLElement | undefined;
  for (const [i, line] of (block.title ?? []).entries()) {
    const role = block.slideTitleRoles?.[i] ?? "title";
    const part = document.createElement("div");
    part.style.whiteSpace = "pre-line";
    if (role === "title" || role === "subtitle") {
      if (role === "title") {
        part.setAttribute("role", "heading");
        part.setAttribute("aria-level", "1");
        part.style.fontSize = "1.32em";
        if (minimal) {
          part.style.fontWeight = "bold";
          part.style.marginBlockEnd = ".45em";
        }
      }
      // Preserve template order. Only adjacent title components share a band.
      if (!group) {
        group = title.cloneNode(false) as HTMLElement;
        target.append(group);
      }
      group.append(part);
    } else {
      group = undefined;
      part.style.marginBlockStart = role === "author" ? "1.7em" : "1.2em";
      if (role === "institute") part.style.fontSize = ".76em";
      target.append(part);
    }
    if (role === "author") {
      part.style.cssText += ";display:flex;justify-content:center;flex-wrap:wrap;gap:.4em 1.5em";
      for (const person of line.split("\n\n")) {
        const span = document.createElement("span");
        span.textContent = person;
        part.append(span);
      }
    } else part.textContent = line;
  }
  if (block.slideTitleArtwork) {
    const slot = document.createElement("div");
    slot.dataset.inkArtwork = block.slideTitleArtwork;
    slot.dataset.inkSlideGraphic = "";
    slot.dir = "ltr";
    slot.style.cssText =
      "margin:auto;max-height:15em;width:40%;display:grid;place-items:center;overflow:hidden";
    if (minimal) {
      const text = document.createElement("div");
      text.append(...target.childNodes);
      target.style.cssText += ";display:flex;align-items:center";
      text.style.flex = "1 1 0";
      text.style.minWidth = "0";
      target.append(text);
    }
    target.append(slot);
  }
}

export function renderSlideOutline(
  target: HTMLElement,
  contents: NonNullable<InkEmbeddedBlock["contents"]>,
) {
  for (const item of contents.items) {
    const line = document.createElement("div");
    if (item.level === 1) {
      line.style.cssText = "color:var(--ink-slide-accent);margin-block-start:1em";
      const number = document.createElement("span");
      number.style.cssText =
        "display:inline-block;text-align:center;min-width:1.25em;border-radius:1em;font-size:.82em;color:white;background:#3333b3;margin-inline-end:.65em";
      number.textContent = item.number;
      line.append(number);
    } else line.style.cssText = "font-size:.86em;padding-inline-start:" + item.level + "em";
    line.append(item.label);
    target.append(line);
  }
}
