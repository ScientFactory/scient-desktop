// The PDF reader's own badges (update notice, text recognition badge, dragged page count) sit at
// the end of the line: top right left to right, top left right to left. The pages do not mirror.
import "../../index.css";
import "./scientPdfReader.css";

import { expect, it } from "vite-plus/test";

const BADGES = [
  "scient-pdf-update-notice",
  "scient-pdf-ocr-badge",
  "scient-pdf-page-drag-count",
] as const;

it.each(["ltr", "rtl"] as const)("puts the reader's badges at the end of the line (%s)", (dir) => {
  document.documentElement.dir = dir;
  using _direction = { [Symbol.dispose]: () => document.documentElement.removeAttribute("dir") };
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:400px;height:200px";
  document.body.append(host);
  using _host = { [Symbol.dispose]: () => host.remove() };
  const box = host.getBoundingClientRect();
  for (const name of BADGES) {
    const badge = document.createElement("div");
    badge.className = name;
    badge.textContent = "1";
    host.append(badge);
    const rect = badge.getBoundingClientRect();
    const middle = rect.left + rect.width / 2 - box.left;
    expect(middle > box.width / 2, name).toBe(dir === "ltr");
  }
});

it.each(["ltr", "rtl"] as const)(
  "puts the text recognition badge at the end of a page's top line (%s)",
  (dir) => {
    // The PDF library lays every page out left to right; the badge sits inside the page.
    const reader = document.createElement("div");
    reader.className = "scient-pdf-reader";
    reader.dir = dir;
    reader.innerHTML = `<div class="page" style="position:relative;direction:ltr;width:400px;height:200px"><div class="scient-pdf-ocr-badge">1</div></div>`;
    document.body.append(reader);
    using _reader = { [Symbol.dispose]: () => reader.remove() };
    const page = reader.querySelector(".page")!.getBoundingClientRect();
    const badge = reader.querySelector(".scient-pdf-ocr-badge")!.getBoundingClientRect();
    expect(badge.left + badge.width / 2 - page.left > page.width / 2).toBe(dir === "ltr");
  },
);
