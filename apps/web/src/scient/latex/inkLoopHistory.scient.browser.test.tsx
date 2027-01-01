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

it("edits a repeated row through its physical loop and restores it with keyboard history", async () => {
  const loop =
    "\\rownum=0\\loop\\advance\\rownum by 1\nRow \\the\\rownum.\\par\n\\ifnum\\rownum<3\\repeat";
  const initial =
    "\\documentclass{article}\n\\newcount\\rownum\n\\begin{document}\n" +
    loop +
    "\n\\end{document}";
  const owner = createLatexVisualTestOwner(initial);
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "height:640px;width:900px";
  document.body.append(container);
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
            const outcome = owner.edit(request);
            if (outcome.accepted) setCurrent(outcome.snapshot);
            return outcome;
          }}
        />
      </div>
    );
  }
  try {
    await using screen = await render(<Harness />, { container, router: false });
    const root = screen.container;
    const row = () => root.querySelector<HTMLElement>('[data-scient-ink] [data-block="2"]');
    const drawer = () =>
      root.querySelector<HTMLTextAreaElement>("[data-scient-source-drawer] textarea");
    await expect.poll(row, { timeout: 20000 }).toBeTruthy();
    await userEvent.click(row()!);
    await expect.poll(drawer).toBeTruthy();
    const text = drawer()!;
    expect(text.value).toBe(loop);
    const count = text.value.indexOf("<3") + 1;
    text.focus();
    text.setSelectionRange(count, count + 1);
    await userEvent.keyboard("2{Control>}{Enter}{/Control}");
    await expect.poll(drawer).toBeNull();
    const edited = initial.replace("<3", "<2");
    expect(owner.snapshot.source).toBe(edited);
    await expect.poll(row).toBeNull();
    const input = root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea")!;
    input.focus();
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(row).toBeTruthy();
    expect(owner.snapshot.source).toBe(initial);
    await userEvent.keyboard("{Control>}y{/Control}");
    await expect.poll(row).toBeNull();
    expect(owner.snapshot.source).toBe(edited);
    expect(readStoredRecovery(key)).toBeNull();
  } finally {
    clearVisualDraft(key);
    const saved = readStoredRecovery(key);
    if (saved) removeRecovery(key, saved);
    container.remove();
  }
});
