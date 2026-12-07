import contentDirectionCss from "./scient-bidi.css?raw";
import interfaceDirectionCss from "./scient-interface-direction.css?raw";

import { describe, expect, it } from "vite-plus/test";

const HEBREW = "שלום עולם.";

/** Renders `html` under the given interface direction until the returned handle is disposed. */
function mount(html: string, rootDirection: "ltr" | "rtl") {
  document.documentElement.dir = rootDirection;
  const style = document.createElement("style");
  style.textContent = contentDirectionCss + interfaceDirectionCss;
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(style, host);
  return {
    host,
    [Symbol.dispose]() {
      style.remove();
      host.remove();
      document.documentElement.removeAttribute("dir");
    },
  };
}

const direction = (element: Element | null) => getComputedStyle(element!).direction;
const unicodeBidi = (element: Element | null) => getComputedStyle(element!).unicodeBidi;

describe("code direction in the interface", () => {
  it("keeps interface code, keys and preformatted text left to right in a right-to-left interface", () => {
    using mounted = mount(
      `<p>קיצור <kbd>Ctrl</kbd> ונתיב <code>src/main.ts</code></p><pre>npm run dev</pre><div class="cm-editor">x = 1</div>`,
      "rtl",
    );
    for (const selector of ["kbd", "code", "pre", ".cm-editor"]) {
      expect(direction(mounted.host.querySelector(selector))).toBe("ltr");
      expect(unicodeBidi(mounted.host.querySelector(selector))).toBe("isolate");
    }
  });

  it("keeps the direction Scient chose for a conversation's text box", () => {
    using mounted = mount(
      `<div class="chat-markdown" data-scient-content-direction="rtl">
        <div class="chat-markdown-codeblock" dir="rtl" data-language="text"><pre><code>${HEBREW}</code></pre></div>
        <div class="chat-markdown-codeblock" dir="auto" data-language="text"><pre><code>${HEBREW}</code></pre></div>
      </div>`,
      "rtl",
    );
    const [explicitBox, autoBox] = mounted.host.querySelectorAll("pre");
    expect(direction(explicitBox!)).toBe("rtl");
    expect(unicodeBidi(autoBox!)).toBe("plaintext");
  });

  it("leaves a left-to-right interface untouched", () => {
    // Block elements such as `pre` are already isolated by the browser's own style sheet.
    using mounted = mount(`<p>Path <code>src/main.ts</code></p>`, "ltr");
    expect(unicodeBidi(mounted.host.querySelector("code"))).toBe("normal");
  });
});
