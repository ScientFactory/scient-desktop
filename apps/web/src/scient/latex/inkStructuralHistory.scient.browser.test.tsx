import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { userEvent } from "vitest/browser";
import { randomUUID } from "~/lib/utils";
import { render } from "../../../test/render";
import { createLatexVisualTestOwner } from "./latexVisualTestOwner";
import { LatexVisualEditor } from "./scientTeX/LatexVisualEditor";
import { clearVisualDraft } from "./scientTeX/visualDrafts";
import { readStoredRecovery, removeRecovery } from "./scientTeX/visualRecovery";

const block = "\\begin{customunknown}\nopaque block\n\\end{customunknown}";
const initial = "\\documentclass{article}\n\\begin{document}\n" + block + "\n\\end{document}";

it.each(["apply", "delete"] as const)(
  "keeps keyboard history through drawer %s and a return to an all-protected document",
  async (action) => {
    const owner = createLatexVisualTestOwner(initial);
    const key = randomUUID();
    const container = document.createElement("div");
    container.style.cssText = "height:640px;width:900px";
    document.body.append(container);
    const accepted: string[] = [];
    function Harness() {
      const [current, setCurrent] = useState(owner.snapshot);
      return (
        <div style={{ height: 600 }}>
          <LatexVisualEditor
            draftKey={key}
            fileRevision="r"
            disabled={false}
            source={current.source}
            sourceSnapshot={current}
            onEditingChange={() => {}}
            onOpenSource={() => {}}
            onEdit={(request) => {
              const result = owner.edit(request);
              if (result.accepted) {
                accepted.push(result.snapshot.source);
                setCurrent(result.snapshot);
              }
              return result;
            }}
          />
        </div>
      );
    }
    try {
      await using screen = await render(<Harness />, { container, router: false });
      const root = screen.container;
      const inspect = () => root.querySelector<HTMLButtonElement>('[data-ink-inspect="1"]');
      const drawer = () =>
        root.querySelector<HTMLTextAreaElement>("[data-scient-source-drawer] textarea");
      const click = async (label: string) => {
        const button = () =>
          Array.from(
            root.querySelectorAll<HTMLButtonElement>("[data-scient-source-drawer] button"),
          ).find((b) => b.getAttribute("aria-label") === label);
        await expect.poll(button).toBeTruthy();
        button()!.click();
      };
      await expect.poll(inspect, { timeout: 20000 }).toBeTruthy();
      const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
      inspect()!.click();
      await expect.poll(drawer).toBeTruthy();
      expect(drawer()!.value).toBe(block);
      const replacement = action === "apply" ? "First.\n\nSecond." : "";
      if (action === "apply") {
        await userEvent.clear(drawer()!);
        await userEvent.type(drawer()!, "First.{Enter}{Enter}Second.");
        await click("Apply");
      } else {
        await click("Delete block");
        await click("Confirm deletion");
      }
      const edited = initial.replace(block, replacement);
      await expect.poll(drawer).toBeNull();
      expect(accepted).toEqual([edited]);
      expect(readStoredRecovery(key)).toBeNull();
      expect(input.isConnected).toBe(true);
      input.focus();
      await userEvent.keyboard("{Control>}z{/Control}");
      await expect.poll(inspect).toBeTruthy();
      expect(owner.snapshot.source).toBe(initial);
      // No editable field remains after undo. Redo must still reach Ink.
      await userEvent.keyboard("{Control>}y{/Control}");
      await expect.poll(inspect).toBeNull();
      expect(accepted).toEqual([edited, initial, edited]);
      expect(owner.snapshot.source).toBe(edited);
      expect(input.isConnected).toBe(true);
    } finally {
      clearVisualDraft(key);
      const saved = readStoredRecovery(key);
      if (saved) removeRecovery(key, saved);
      container.remove();
    }
  },
);
