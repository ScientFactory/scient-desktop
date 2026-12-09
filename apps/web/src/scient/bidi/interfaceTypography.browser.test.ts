import "../../index.css";

import { expect, it } from "vite-plus/test";

/** Renders a widely tracked label under the given interface language until disposed. */
function label(lang: string) {
  document.documentElement.lang = lang;
  const node = document.createElement("span");
  node.className = "tracking-wide";
  node.textContent = "הגדרות";
  document.body.append(node);
  return {
    node,
    [Symbol.dispose]() {
      node.remove();
      document.documentElement.lang = "en";
    },
  };
}

// Hebrew letters read as joined shapes; added letter spacing pulls words apart.
it("drops added letter spacing in a Hebrew interface only", () => {
  {
    using english = label("en");
    expect(getComputedStyle(english.node).letterSpacing).not.toBe("normal");
  }
  using hebrew = label("he");
  expect(getComputedStyle(hebrew.node).letterSpacing).toBe("normal");
});
