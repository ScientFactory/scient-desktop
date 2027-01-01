import "../../index.css";
import "./scient-latex.css";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vitest/browser";
import { randomUUID } from "~/lib/utils";
import { render } from "../../../test/render";
import { createLatexVisualTestOwner } from "./latexVisualTestOwner";
import { LatexVisualEditor } from "./scientTeX/LatexVisualEditor";
import { clearVisualDraft } from "./scientTeX/visualDrafts";
import { readStoredRecovery, removeRecovery } from "./scientTeX/visualRecovery";

it("keeps ordinary prose full width and opens a preview for inline math", async () => {
  const initial =
    "\\documentclass{article}\n\\begin{document}\nThe predicted state is $\\frac{a+b}{c}$ under this policy.\n\n\\begin{tabular}{cc} Time & Probability \\\\ 1 & $p$ \\end{tabular}\n\\end{document}";
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1000, 740);
  const owner = createLatexVisualTestOwner(initial);
  const key = randomUUID();
  const container = document.createElement("div");
  container.style.cssText = "height:640px;width:900px";
  document.body.append(container);
  let revealed: number | undefined;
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
          onOpenSourceAt={(offset) => {
            revealed = offset;
          }}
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
    const drawer = () =>
      root.querySelector<HTMLTextAreaElement>("[data-scient-source-drawer] textarea");
    const open = () => root.querySelector<HTMLButtonElement>('button[aria-label="Edit LaTeX"]');
    const input = () => root.querySelector<HTMLTextAreaElement>("[data-scient-ink] textarea");
    await expect.poll(input, { timeout: 20000 }).toBeTruthy();
    input()!.focus();
    await expect.poll(() => open()?.disabled).toBe(false);
    open()!.click();
    await expect.poll(drawer).toBeTruthy();
    await userEvent.click(open()!);
    await expect.poll(drawer).toBeNull();
    open()!.click();
    await expect.poll(drawer).toBeTruthy();
    const outside = document.createElement("button");
    outside.textContent = "Outside";
    outside.style.cssText = "position:fixed;top:8px;right:8px;z-index:1000;padding:6px";
    document.body.append(outside);
    try {
      await userEvent.click(outside);
      await expect.poll(drawer).toBeNull();
      expect(document.activeElement).toBe(outside);
    } finally {
      outside.remove();
    }
    input()!.focus();
    open()!.click();
    await expect.poll(drawer).toBeTruthy();
    const directory = import.meta.env.VITE_INK_DRAWER_CAPTURE;
    if (directory) {
      for (const dark of [false, true]) {
        document.documentElement.classList.toggle("dark", dark);
        await page.screenshot({
          path: directory + (dark ? "/dark.png" : "/light.png"),
          element: container,
        });
      }
      document.documentElement.classList.remove("dark");
    }
    expect(root.querySelector('[aria-label="Local preview"]')).toBeNull();
    const action = (label: string) =>
      root.querySelector<HTMLButtonElement>(
        '[data-scient-source-drawer] button[aria-label="' + label + '"]',
      );
    action("Show preview")!.click();
    await expect
      .poll(() => root.querySelector('[aria-label="Local preview"]')?.textContent)
      .toContain("predicted");
    await userEvent.keyboard("{Escape}");
    async function selectRun(start: number, end: number) {
      const run = root.querySelector('[contenteditable="true"]');
      expect(run).toBeTruthy();
      expect(document.activeElement).toBe(run);
      document
        .getSelection()!
        .setBaseAndExtent(
          run!.querySelector('[data-ink-field="0"]')!.firstChild!,
          start,
          run!.querySelector('[data-ink-field="0"]')!.firstChild!,
          end,
        );
      await expect
        .poll(() => [input()!.selectionStart, input()!.selectionEnd])
        .toEqual([start, end]);
    }
    await selectRun(8, 8);
    open()!.click();
    await expect.poll(() => drawer()?.selectionStart).toBe(8);
    action("Open in Source")!.click();
    expect(revealed).toBe(initial.indexOf("The predicted") + 8);
    await expect.poll(drawer).toBeNull();
    input()!.focus();
    await selectRun(4, 13);
    open()!.click();
    await expect.poll(() => drawer()?.value).toBe("predicted");
    expect([drawer()!.selectionStart, drawer()!.selectionEnd]).toEqual([0, 9]);
    expect(action("Delete block")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect([input()!.selectionStart, input()!.selectionEnd]).toEqual([4, 13]);
    await selectRun(0, 0);
    await userEvent.keyboard("{Tab}");
    open()!.click();
    await expect.poll(() => drawer()?.value).toBe("\\frac{a+b}{c}");
    await expect.poll(() => root.querySelector('[aria-label="Local preview"] math')).toBeTruthy();
    if (directory) {
      await page.screenshot({ path: directory + "/formula.png", element: container });
      document.documentElement.classList.add("dark");
      await page.screenshot({ path: directory + "/formula-dark.png", element: container });
      document.documentElement.classList.remove("dark");
    }
    action("Hide preview")!.click();
    await expect.poll(() => root.querySelector('[aria-label="Local preview"]')).toBeNull();
    await userEvent.keyboard("{End}+2");
    expect(drawer()?.value).toBe("\\frac{a+b}{c}+2");
    action("Expand source selection")!.click();
    await expect.poll(() => drawer()?.value).toBe("$\\frac{a+b}{c}+2$");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect.poll(drawer).toBeNull();
    expect(owner.snapshot.source).toBe(initial.replace("{c}$", "{c}+2$"));
    expect(document.activeElement).toBe(input());
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(() => owner.snapshot.source).toBe(initial);

    // Enter the mathematical cell directly, without selecting the table.
    const cell = root.querySelector<HTMLElement>("[data-scient-ink] td math");
    expect(cell).toBeTruthy();
    await userEvent.click(cell!);
    open()!.click();
    await expect.poll(() => drawer()?.value).toBe("p");
    expect(action("Delete block")).toBeNull();
    await userEvent.keyboard("{End}+q{Control>}{Enter}{/Control}");
    await expect.poll(() => owner.snapshot.source).toBe(initial.replace("$p$", "$p+q$"));
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect.poll(() => owner.snapshot.source).toBe(initial);
    input()!.focus();
    open()!.click();
    await expect.poll(drawer).toBeTruthy();
    await userEvent.keyboard("{End}unapplied");
    await userEvent.click(open()!);
    await expect.poll(drawer).toBeNull();
    expect(owner.snapshot.source).toBe(initial);
    expect(readStoredRecovery(key)?.text).toContain("unapplied");
  } finally {
    clearVisualDraft(key);
    const saved = readStoredRecovery(key);
    if (saved) removeRecovery(key, saved);
    container.remove();
    await page.viewport(previous.width, previous.height);
  }
});
