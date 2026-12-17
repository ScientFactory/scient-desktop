// An input method's composition through DevTools: the browser fires the composition events and
// edits the page as a real input method does, which synthetic events in the page cannot.

import { defineBrowserCommand } from "vite-plus/test/browser-playwright";

/** Composes each of `steps` in turn, then commits `text`, in the focused element. */
export const composeText = defineBrowserCommand<[steps: string[], text: string]>(
  async ({ page }, steps, text) => {
    const session = await page.context().newCDPSession(page);
    try {
      for (const step of steps)
        await session.send("Input.imeSetComposition", {
          text: step,
          selectionStart: step.length,
          selectionEnd: step.length,
        });
      await session.send("Input.insertText", { text });
    } finally {
      await session.detach();
    }
  },
);
