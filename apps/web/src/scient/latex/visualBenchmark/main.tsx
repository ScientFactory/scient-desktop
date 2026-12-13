import { useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Editor } from "@tiptap/core";
import { GTProvider } from "gt-react";

import "~/index.css";
import { initializeI18n } from "~/i18n/initializeI18n";
import { DEFAULT_LOCALE } from "~/i18n/locales";
import "../scient-latex.css";
import { LatexVisualEditor } from "../LatexVisualEditor";
import { useLatexVisualTestOwner } from "../latexVisualTestOwner";
import { clearVisualDraft } from "../visualDrafts";
import { pagedLayoutSettled } from "../latexPagedGeometry";
import { latexBenchmarkDocument } from "./latexBenchmarkDocument";

/** Production-build page driven by `scripts/latex-visual-benchmark.ts`. */
function BenchmarkEditor(props: { source: string; draftKey: string }) {
  const [value, setValue] = useState(props.source);
  const owner = useLatexVisualTestOwner(value);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the current value to the imperative benchmark harness
  useLayoutEffect(() => {
    benchmark.published = value;
  }, [value]);
  return (
    <LatexVisualEditor
      draftKey={props.draftKey}
      fileRevision="r1"
      rootRelativePath="main.tex"
      relativePath="main.tex"
      cwd="/synthetic/benchmark"
      source={value}
      sourceSnapshot={owner.snapshot}
      disabled={false}
      onEditingChange={() => {}}
      onOpenSource={() => {}}
      onEdit={(request) => {
        const outcome = owner.edit(request);
        if (outcome.accepted) setValue(outcome.snapshot.source);
        return outcome;
      }}
    />
  );
}

let root: Root | null = null;
let draftKeys: readonly string[] = [];
const benchmark = {
  published: "",
  open(source: string, key: string) {
    benchmark.close();
    draftKeys = [key];
    clearVisualDraft(key);
    benchmark.published = source;
    const host = document.getElementById("root")!;
    root = createRoot(host);
    root.render(
      <GTProvider locale={DEFAULT_LOCALE}>
        <BenchmarkEditor source={source} draftKey={key} />
      </GTProvider>,
    );
  },
  /** Several documents open at once, each in its own pane. */
  openMany(source: string, keys: readonly string[]) {
    benchmark.close();
    draftKeys = keys;
    keys.forEach(clearVisualDraft);
    const host = document.getElementById("root")!;
    root = createRoot(host);
    root.render(
      <GTProvider locale={DEFAULT_LOCALE}>
        {keys.map((key) => (
          <div key={key} style={{ display: "flex", flexDirection: "column", height: 300 }}>
            <BenchmarkEditor source={source} draftKey={key} />
          </div>
        ))}
      </GTProvider>,
    );
  },
  close() {
    root?.unmount();
    root = null;
    draftKeys.forEach(clearVisualDraft);
    draftKeys = [];
  },
  editor(): Editor | null {
    return (
      (document.querySelector(".scient-latex-visual-document") as HTMLElement & { editor?: Editor })
        ?.editor ?? null
    );
  },
  settled() {
    const editor = benchmark.editor();
    return !!editor && pagedLayoutSettled(editor.view);
  },
  synthetic: latexBenchmarkDocument,
};
// The app initializes GT at startup; the editor's strings need the same here.
initializeI18n();
Object.assign(window, { latexBenchmark: benchmark });
