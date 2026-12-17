import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { LatexSelect } from "./LatexSelect";
import {
  Dialog,
  DialogPopup,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogPanel,
} from "~/components/ui/dialog";
import { useFocusOnOpen } from "../writing/menuCommand";
import { withoutComments } from "./latexAuthoringModel";
import { T, useGT } from "gt-react";

export function LatexBibliographyDialog(props: {
  open: boolean;
  source: string;
  onClose: () => void;
  /** In the task that closes the dialog; `outside` when a press elsewhere closed it. */
  onCancel: (outside: boolean) => void;
  onInsert: (source: string) => void;
  onClosed: () => void;
}) {
  const gt = useGT();
  const source = withoutComments(props.source);
  const biblatex = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bbiblatex\b/u.test(
    source,
  );
  const natbib = /\\(?:usepackage|RequirePackage)(?:\[[^\]]*\])?\s*\{[^{}]*\bnatbib\b/u.test(
    source,
  );
  const linked = /\\addbibresource\b/u.test(source);
  const [mode, setMode] = useState("file");
  const [file, setFile] = useState("");
  const [style, setStyle] = useState(natbib ? "plainnat" : "plain");
  const fileKey = file.trim().replace(/\.bib$/iu, "");
  const valid = biblatex
    ? linked
    : mode === "manual" ||
      Boolean(fileKey && !fileKey.startsWith("/") && !/[{}\\%#:\s]/u.test(fileKey));
  // In the opening command's task, so the next keys reach the dialog.
  const [, fieldRef] = useFocusOnOpen<HTMLElement>(props.open);
  // The insertion or the return to the editor happens in the task that closes the dialog.
  const close = (outside: boolean, value?: string) => {
    if (value !== undefined) props.onInsert(value);
    else props.onCancel(outside);
    props.onClose();
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open, details) => {
        if (!open) close(details.reason === "outside-press" || details.reason === "focus-out");
      }}
      onOpenChangeComplete={(open) => {
        if (!open) props.onClosed();
      }}
    >
      <DialogPopup initialFocus={false} finalFocus={false} data-dock-command-scope="latex">
        <DialogHeader>
          <DialogTitle>
            <T>Insert bibliography</T>
          </DialogTitle>
          <DialogDescription>
            {biblatex
              ? gt`Use this document’s existing bibliography resources and style.`
              : gt`Choose an existing .bib file, or create a manual reference list.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!valid) return;
              const value = biblatex
                ? String.raw`\printbibliography`
                : mode === "manual"
                  ? "\\begin{thebibliography}{99}\n\\bibitem{reference1} \n\\end{thebibliography}"
                  : (/\\bibliographystyle\b/u.test(source)
                      ? ""
                      : `\\bibliographystyle{${style}}\n`) + `\\bibliography{${fileKey}}`;
              close(false, value);
            }}
          >
            {!biblatex && (
              <>
                <label>
                  <T>Reference list</T>
                  <LatexSelect
                    value={mode}
                    onValueChange={(value) => setMode(value)}
                    aria-label={gt`Reference list`}
                    options={[
                      { value: "file", label: gt`From a .bib file` },
                      { value: "manual", label: gt`Manual entries` },
                    ]}
                  />
                </label>
                {mode === "file" && (
                  <>
                    <label>
                      <T>File path (relative to the root document)</T>
                      <Input
                        ref={fieldRef}
                        value={file}
                        placeholder="references.bib"
                        onChange={(event) => setFile(event.target.value)}
                      />
                    </label>
                    {!/\\bibliographystyle\b/u.test(source) && (
                      <label>
                        <T context="bibliography style">Style</T>
                        <LatexSelect
                          value={style}
                          onValueChange={(value) => setStyle(value)}
                          aria-label={gt`Bibliography style`}
                          options={[
                            { value: natbib ? "plainnat" : "plain", label: gt`Alphabetical` },
                            { value: natbib ? "unsrtnat" : "unsrt", label: gt`Citation order` },
                            {
                              value: natbib ? "abbrvnat" : "abbrv",
                              label: gt`Abbreviated names`,
                            },
                            ...(!natbib ? [{ value: "alpha", label: gt`Author/year labels` }] : []),
                          ]}
                        />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
            {biblatex && !linked && (
              <p role="status">
                <T>Link a bibliography resource in the document source first.</T>
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                ref={biblatex || mode === "manual" ? fieldRef : undefined}
                type="button"
                variant="outline"
                onClick={() => close(false)}
              >
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={!valid}>
                <T>Insert bibliography</T>
              </Button>
            </div>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
