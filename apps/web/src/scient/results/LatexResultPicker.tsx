import type { LatexEditorSourceSnapshot, SourceInsertion } from "@scientfactory/scientex";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";

import { computeEnvironment } from "~/state/compute";
import { useAtomCommand } from "~/state/use-atom-command";
import { latexDefinitionSites } from "../latex/latexCommandSignatures";
import { latexPackageInventory } from "../latex/latexPackages";
import { latexPreambleRequestsInput } from "../latex/latexProjectContext";
import { RESULTS_PLACED_EVENT } from "./LatexResultsStatus";
import { ResultPicker, type ResultChoice } from "./ResultPicker";
import { resultErrorMessage } from "./resultState";

/**
 * Insert ▸ Result for a LaTeX paper. Scient writes plain files under `results/<script>/` beside the
 * root document; the paper gets a macro, or a `table`/`figure` environment that includes them.
 */
export function LatexResultPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** The root document, whose folder LaTeX resolves paths from. */
  readonly rootPath: string;
  /** Both the source the user wrote and the declarations we could read from its inputs. */
  readonly read: () => LatexEditorSourceSnapshot;
  readonly canEditPreamble: boolean;
  /** Reads the placed files into the editor before an insertion includes them. */
  readonly prepareFiles: (paths: ReadonlyArray<string>) => Promise<boolean>;
  /** Whether the caret is still where the picker was opened from. */
  readonly caretKept: (display: boolean) => boolean;
  /** Adds the result and the preamble lines it needs together; false changes neither. */
  readonly insert: (result: SourceInsertion) => boolean;
  readonly onClose: (outside?: boolean) => void;
}) {
  const canPlace = useAtomValue(
    computeEnvironment.resultsPlaceLatex.permissionAtom(props.environmentId),
  );
  const place = useAtomCommand(computeEnvironment.resultsPlaceLatex, { reportFailure: false });
  const gt = useGT();
  // LaTeX's braces would read as ICU placeholders, so the commands go in as values.
  const preambleRefused = (line: string) =>
    gt`The preamble could not be changed. Add ${{ line }} before ${{ beginDocument: String.raw`\begin{document}` }}, then try again.`;
  // A picker closed while its result was being placed must not edit the document afterwards.
  const open = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the picker closed on unmount so a pending placement does not edit the document
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const pick = async (choice: ResultChoice): Promise<string | null> => {
    if (!canPlace) return gt`You don't have permission to add files to this project.`;
    const moved = gt`The document changed while the picker was open. Place the cursor and try again.`;
    if (!props.caretKept(choice.kind !== "value")) return moved;
    const result = await place({
      environmentId: props.environmentId,
      input: {
        cwd: props.cwd,
        documentPath: props.rootPath,
        setup: props.read().setupSource.slice(0, 512 * 1024),
        revision: choice.script.latest.revision,
        output: choice.kind === "value" ? choice.value.output : choice.output,
        pointer: choice.kind === "value" ? choice.value.pointer : null,
      },
    });
    if (result._tag !== "Success")
      return resultErrorMessage(result, gt`The result could not be placed in the project.`);
    const placed = result.value;
    window.dispatchEvent(new Event(RESULTS_PLACED_EVENT));
    if (!(await props.prepareFiles(placed.files)))
      return gt`The placed files could not be read yet. Try again in a moment.`;
    if (!open.current) return null;
    if (!props.caretKept(placed.insert.kind === "block")) return moved;
    const { setupSource: setup, rootSource, source } = props.read();
    const { loaded, preamble: declarations } = latexPackageInventory(setup);
    const packages = placed.packages.filter((name) => !loaded.has(name));
    let preamble = placed.preambleInput ?? undefined;
    if (placed.macro) {
      // Tables from the same script share its header. Require the value's
      // definition in the preamble, and check again after the async work.
      const { name, includedMarker } = placed.macro;
      const sites = latexDefinitionSites(declarations).filter((site) => site.name === name);
      if (sites.length) {
        if (sites.length !== 1 || !setup.slice(0, sites[0]!.index).includes(includedMarker))
          return gt`This paper already defines ${{ command: "\\" + name }}. Rename or remove that definition, then insert again.`;
        preamble = undefined;
      } else if (
        preamble &&
        (latexPreambleRequestsInput(rootSource ?? source, preamble) ||
          latexPreambleRequestsInput(setup, preamble))
      ) {
        return gt`The placed files could not be read yet. Try again in a moment.`;
      }
    }
    if (!props.canEditPreamble && (packages.length > 0 || preamble !== undefined))
      return preambleRefused(
        [...packages.map((name) => `\\usepackage{${name}}`), preamble].filter(Boolean).join(" "),
      );
    if (placed.insert.kind === "block") {
      if (props.insert({ source: placed.insert.source, display: true, packages, preamble }))
        return null;
      return gt`This spot cannot take a block. Place the cursor between paragraphs, then try again.`;
    }
    if (
      placed.macro &&
      props.insert({ name: placed.macro.name, display: false, packages, preamble })
    )
      return null;
    return gt`Place the cursor in ordinary text to insert this item.`;
  };

  return (
    <ResultPicker
      focusSearchOnOpen
      environmentId={props.environmentId}
      cwd={props.cwd}
      figures={(output) => !/\.svg$/iu.test(output)}
      tables={() => true}
      onPick={pick}
      onClose={(outside) => {
        if (!open.current) return;
        open.current = false;
        props.onClose(outside);
      }}
    />
  );
}
