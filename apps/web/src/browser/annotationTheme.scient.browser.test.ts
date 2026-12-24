import { expect, it } from "vite-plus/test";
import { readPreviewAnnotationTheme } from "./annotationTheme";

it("sends the radius in px so the guest page's root font size cannot rescale it", () => {
  const root = document.documentElement;
  const previous = root.getAttribute("style");
  try {
    root.style.fontSize = "16px";
    root.style.setProperty("--radius", "0.5rem");
    expect(readPreviewAnnotationTheme().radius).toBe("8px");
    root.style.setProperty("--radius", "12px");
    expect(readPreviewAnnotationTheme().radius).toBe("12px");
  } finally {
    if (previous === null) root.removeAttribute("style");
    else root.setAttribute("style", previous);
  }
});
