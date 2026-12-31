import {
  A,
  P,
  R,
  child,
  main,
  parse,
  put,
  read,
  required,
  SlideRefused,
  shape,
  tree,
  type Parts,
} from "./package";

const types = "[Content_Types].xml";
const relNS = "http://schemas.openxmlformats.org/package/2006/relationships";
const rels = (name: string) => name.replace(/([^/]+)$/, "_rels/$1.rels");
const kind = (el: Element) => el.getAttribute("Type")?.split("/").at(-1);
const elements = (doc: XMLDocument) => Array.from(doc.documentElement.children);
const target = (source: string, rel: Element) => {
  const value = required(rel.getAttribute("Target"));
  if (rel.getAttribute("TargetMode") === "External" || value.includes("\\"))
    throw new SlideRefused("linked-objects", "External part");
  return decodeURIComponent(new URL(value, "https://package.invalid/" + source).pathname.slice(1));
};
function nextName(parts: Parts, stem: string, ext: string) {
  let n = 1;
  while (parts.has(stem + n + ext) || parts.has(rels(stem + n + ext))) n++;
  return stem + n + ext;
}
function relate(doc: XMLDocument, type: string, to: string) {
  const used = new Set(elements(doc).map((r) => r.getAttribute("Id")));
  let i = 1;
  while (used.has("rId" + i)) i++;
  const rel = doc.createElementNS(relNS, "Relationship");
  rel.setAttribute("Id", "rId" + i);
  rel.setAttribute("Type", R + "/" + type);
  rel.setAttribute("Target", to);
  doc.documentElement.append(rel);
  return "rId" + i;
}
function override(doc: XMLDocument, name: string, type: string) {
  const el = doc.createElementNS(doc.documentElement.namespaceURI, "Override");
  el.setAttribute("PartName", "/" + name);
  el.setAttribute("ContentType", type);
  doc.documentElement.append(el);
}
function emptyRels() {
  return parse(`<Relationships xmlns="${relNS}"/>`);
}
function indexOfSlides(parts: Parts) {
  const doc = read(parts, main),
    relationships = read(parts, rels(main));
  const list = required(child(doc.documentElement, P, "sldIdLst"));
  const slides = Array.from(list.children).map((el) => {
    const id = required(el.getAttributeNS(R, "id"));
    const rel = required(
      elements(relationships).find((r) => r.getAttribute("Id") === id && kind(r) === "slide"),
    );
    const part = target(main, rel);
    if (!/^ppt\/slides\/[^/]+\.xml$/.test(part) || !parts.has(part))
      throw new Error("Unknown slide");
    return { el, rel, part };
  });
  if (new Set(slides.map((s) => s.part)).size !== slides.length) throw new Error("Ambiguous slide");
  return { doc, relationships, list, slides };
}
export function slideOrder(parts: Parts) {
  return indexOfSlides(parts).slides.map((s) => s.part);
}
function blank() {
  return parse(`<p:sld xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:cSld><p:spTree>
 <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
 <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
 </p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
}
function ensureUnreferenced(parts: Parts, part: string, except: Set<string>) {
  for (const [name] of parts) {
    if (!name.endsWith(".rels") || except.has(name)) continue;
    const owner = name.replace(/(^|\/)_rels\//, "$1").slice(0, -5);
    if (
      elements(read(parts, name)).some(
        (r) => r.getAttribute("TargetMode") !== "External" && target(owner, r) === part,
      )
    )
      throw new SlideRefused("linked-objects", "Other slides link here");
  }
}
export type SlideAction = "add" | "duplicate" | "delete" | "earlier" | "later";
export function editSlides(parts: Parts, index: number, part: string, action: SlideAction) {
  const next = new Map(parts);
  const { doc, relationships, list, slides } = indexOfSlides(parts);
  const item = required(slides[index]);
  if (
    item.part !== part ||
    doc.getElementsByTagNameNS("*", "sectionLst").length ||
    doc.getElementsByTagNameNS(P, "custShowLst").length
  )
    throw new SlideRefused("sections", "Sections and custom shows are unsupported");
  if (action === "earlier" || action === "later") {
    const at = index + (action === "earlier" ? -1 : 1);
    const other = required(slides[at]);
    if (at > index) other.el.after(item.el);
    else other.el.before(item.el);
    put(next, main, doc);
    return { parts: next, index: at };
  }
  const content = read(parts, types);
  const links = read(parts, rels(part));
  const layout = required(elements(links).find((r) => kind(r) === "slideLayout"));
  const notes = elements(links).find((r) => kind(r) === "notesSlide");
  const note = notes ? target(part, notes) : undefined;
  if (note && !/^ppt\/notesSlides\/[^/]+\.xml$/.test(note))
    throw new SlideRefused("linked-objects", "Unsupported notes");
  if (
    action !== "add" &&
    elements(links).some(
      (r) => !["slideLayout", "notesSlide", "image", "hyperlink", "slide"].includes(kind(r) ?? ""),
    )
  )
    throw new SlideRefused("linked-objects", "Cannot safely copy or remove linked objects");
  if (action === "delete") {
    if (slides.length <= 1) throw new SlideRefused("last-slide", "Last slide");
    ensureUnreferenced(parts, part, new Set([rels(main), ...(note ? [rels(note)] : [])]));
    if (note) ensureUnreferenced(parts, note, new Set([rels(part)]));
    item.el.remove();
    item.rel.remove();
    for (const path of [part, note]) {
      if (!path) continue;
      next.delete(path);
      next.delete(rels(path));
      elements(content)
        .find((el) => el.getAttribute("PartName") === "/" + path)
        ?.remove();
    }
  } else {
    if (slides.length >= 500) throw new SlideRefused("too-many", "Too many slides");
    const name = nextName(parts, "ppt/slides/slide", ".xml");
    const file = name.slice(4);
    const newSlide = action === "add" ? blank() : read(parts, part);
    const newLinks = action === "add" ? emptyRels() : links;
    if (action === "add") relate(newLinks, "slideLayout", required(layout.getAttribute("Target")));
    else {
      for (const node of Array.from(newSlide.getElementsByTagNameNS("*", "creationId")))
        node.remove();
      if (notes && note) {
        const notesName = nextName(parts, "ppt/notesSlides/notesSlide", ".xml");
        const back = read(parts, rels(note));
        const link = required(elements(back).find((r) => kind(r) === "slide"));
        if (target(note, link) !== part) throw new Error("Broken notes link");
        link.setAttribute("Target", "../" + file);
        notes.setAttribute("Target", "../" + notesName.slice(4));
        next.set(notesName, required(parts.get(note)));
        put(next, rels(notesName), back);
        override(
          content,
          notesName,
          "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml",
        );
      }
    }
    put(next, name, newSlide);
    put(next, rels(name), newLinks);
    override(
      content,
      name,
      "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
    );
    const id = doc.createElementNS(P, "p:sldId");
    const value = Math.max(255, ...slides.map((s) => Number(s.el.getAttribute("id")))) + 1;
    if (!Number.isSafeInteger(value) || value >= 2147483648) throw new Error("Slide ID limit");
    id.setAttribute("id", String(value));
    id.setAttributeNS(R, "r:id", relate(relationships, "slide", file));
    list.insertBefore(id, item.el.nextSibling);
  }
  put(next, main, doc);
  put(next, rels(main), relationships);
  put(next, types, content);
  return {
    parts: next,
    index: action === "delete" ? Math.min(index, slides.length - 2) : index + 1,
  };
}

export type Rect = { x: number; y: number; width: number; height: number };
function transform(rect: Rect) {
  return `<a:xfrm xmlns:a="${A}"><a:off x="${Math.round(rect.x)}" y="${Math.round(rect.y)}"/><a:ext cx="${Math.round(rect.width)}" cy="${Math.round(rect.height)}"/></a:xfrm>`;
}
export function moveObject(parts: Parts, part: string, id: number, rect: Rect) {
  const next = new Map(parts),
    doc = read(parts, part);
  const sp = required(child(shape(doc, id), P, "spPr"));
  const xf = child(sp, A, "xfrm");
  const geometry = parse(transform(rect)).documentElement;
  if (!xf) sp.prepend(geometry);
  else {
    for (const el of Array.from(geometry.children)) {
      const old = required(child(xf, A, el.localName));
      for (const attr of Array.from(el.attributes)) old.setAttribute(attr.name, attr.value);
    }
  }
  put(next, part, doc);
  return next;
}
export type Picture = { ext: "png" | "jpeg"; bytes: Uint8Array; aspect: number };
export function addObject(parts: Parts, part: string, rect: Rect, picture?: Picture) {
  const doc = read(parts, part),
    next = new Map(parts);
  const id =
    Math.max(
      1,
      ...Array.from(doc.getElementsByTagNameNS(P, "cNvPr"), (el) => Number(el.getAttribute("id"))),
    ) + 1;
  if (!Number.isSafeInteger(id) || id > 4294967295) throw new Error("Shape ID limit");
  const ns = `xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"`;
  const geometry = transform(rect) + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  let xml: string;
  if (picture) {
    const name = nextName(parts, "ppt/media/image", "." + picture.ext);
    const content = read(parts, types),
      links = read(parts, rels(part));
    const link = relate(links, "image", "../" + name.slice(4));
    override(content, name, "image/" + picture.ext);
    put(next, types, content);
    put(next, rels(part), links);
    next.set(name, picture.bytes);
    xml = `<p:pic ${ns}><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${link}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${geometry}</p:spPr></p:pic>`;
  } else {
    xml = `<p:sp ${ns}><p:nvSpPr><p:cNvPr id="${id}" name="Text box ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${geometry}<a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:pPr algn="l"/><a:r><a:rPr sz="2400"/><a:t></a:t></a:r></a:p></p:txBody></p:sp>`;
  }
  const container = tree(doc);
  container.insertBefore(parse(xml).documentElement, child(container, P, "extLst") ?? null);
  put(next, part, doc);
  return { parts: next, id };
}
