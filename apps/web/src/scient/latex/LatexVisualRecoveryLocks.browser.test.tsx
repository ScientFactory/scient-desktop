import { render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useState, type ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({ readScientSources: vi.fn() }));

vi.mock("~/scient/presentation/ScientTooltip", () => ({
  ScientTooltip: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("~/assets/assetUrls", () => import("./latexAssetUrls.testkit"));
vi.mock("../sources/client", () => ({ readScientSources: mocks.readScientSources }));

import { RecoveryOffer } from "./scientTeX/RecoveryOffer";
import { LatexVisualEditor } from "./scientTeX/LatexVisualEditor";
import { stubLatexReadingFonts, useLatexVisualTestOwner } from "./latexVisualTestOwner";
import {
  checkpointVisualDraft,
  clearVisualDraft,
  flushVisualDraft,
} from "./scientTeX/visualDrafts";
import "../../index.css";
import "./scient-latex.css";

const KEY = "browser-recovery-locks";
const environmentId = EnvironmentId.make("latex-recovery-locks");
const document_ = (body: string) => String.raw`\documentclass{article}
\usepackage{todonotes}
\begin{document}
${body}
\end{document}
`;
const SOURCE = document_(String.raw`\newcommand{\zoo}{Z}

Alpha \todo{check this} beta.`);
let latest = SOURCE;

function Harness({ opens = SOURCE }: { opens?: string }) {
  const [source, setSource] = useState(opens);
  const owner = useLatexVisualTestOwner(source);
  return (
    <LatexVisualEditor
      sourceSnapshot={owner.snapshot}
      draftKey={KEY}
      fileRevision="r1"
      source={source}
      disabled={false}
      environmentId={environmentId}
      cwd="/project"
      singleFileDocument
      onEditingChange={() => {}}
      onOpenSource={() => {}}
      onEdit={(request) => {
        const result = owner.edit(request);
        if (result.accepted) {
          latest = result.snapshot.source;
          setSource(result.snapshot.source);
        }
        return result;
      }}
    />
  );
}

// SCIENT-FORK:START
it("requires a new comparison before choosing after an outside revision", async () => {
  await using stack = new AsyncDisposableStack();
  const container = document.body.appendChild(document.createElement("div"));
  // Like the editor footer, the recovery panel opens upwards from this slot.
  container.style.cssText = "position:fixed;inset:auto 0 0";
  stack.defer(() => container.remove());
  const apply = vi.fn(() => true);
  const discard = vi.fn();
  const render = (current: string) => (
    <RecoveryOffer
      recovery={{
        origin: "source",
        source: "draft",
        text: "draft",
        parked: true,
        identity: "draft-a",
        baseRevision: "r0",
      }}
      currentSource={current}
      applicable
      disabled={false}
      onApply={apply}
      onDiscard={discard}
    />
  );
  const screen = stack.use(await _fixtureRender(render("first"), { container, router: false }));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Compare").click();
  await screen.rerender(render("second"));
  await expect.element(button("Use recovered")).toBeDisabled();
  // Both the wide and compact actions must reject the stale comparison.
  const discardButtons = [...container.querySelectorAll("button")].filter(
    (control) => control.textContent === "Discard",
  );
  expect(discardButtons).toHaveLength(2);
  for (const control of discardButtons) expect(control.disabled).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalled();
  await button("Hide").click();
  await button("Compare").click();
  await button("Use recovered").click();
  expect(apply).toHaveBeenCalledExactlyOnceWith("second");
});
// SCIENT-FORK:END

it("never lets recovered work write over a locked piece or a definition", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(stubLatexReadingFonts());
  localStorage.clear();
  clearVisualDraft(KEY);
  mocks.readScientSources.mockReset().mockResolvedValue({
    projectState: "initialized",
    issues: [],
    recordDiagnostics: [],
    activeOperation: null,
    records: [],
  });
  // The review's probe: a draft from an earlier session, before both protected ranges.
  const earlier = document_("Alpha old beta.");
  checkpointVisualDraft(KEY, earlier, "r0");
  expect(flushVisualDraft(KEY)).toBe(true);
  await page.viewport(1400, 900);
  const container = document.createElement("div");
  Object.assign(container.style, { width: "1200px", height: "900px" });
  document.body.append(container);
  stack.defer(() => container.remove());
  stack.defer(() => clearVisualDraft(KEY));
  stack.use(await _fixtureRender(<Harness />, { container, router: false }));
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByRole("button", { name: "Use recovered", exact: true }).click();
  await expect
    .element(page.getByText("This edit is unavailable in Visual. Edit this part in Source."))
    .toBeVisible();
  expect(latest).toBe(SOURCE);
  // The recovered work is still offered for Copy.
  await expect.element(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
});
