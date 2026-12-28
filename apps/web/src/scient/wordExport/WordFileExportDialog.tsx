import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import type { MessageResolver } from "~/i18n/messages";

import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { toastManager } from "../../components/ui/toast";
import { saveConversationExport, saveFailureMessage } from "../conversationExport/exportActions";
import { exportWordFile, exportWordLatex, prepareWordFileDiagrams } from "./client";
import { captureWordDiagrams } from "./captureDiagrams";
import { PandocInstallStatus } from "./PandocInstallControl";
import { usePandocTool } from "./usePandocTool";
import { WORD_CITATION_STYLE_STORAGE_KEY, normalizeWordCitationStyle } from "./wordCitationStyle";

function errorMessage(cause: unknown, m: MessageResolver): string {
  return cause instanceof Error && cause.message.length > 0
    ? cause.message
    : m(msg("The file could not be exported to Word."));
}

/**
 * Markdown editor ▸ Export ▸ Word. Exports the saved file straight away when
 * the server has Pandoc; otherwise asks first ("Word export needs Pandoc
 * (N MB). Install now?") and exports once the install finishes.
 */
export function WordFileExportDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly rootRelativePath?: string;
  /** The saved revision the editor shows, or null when it has unsaved edits. */
  readonly savedRevision: () => Promise<string | null>;
  readonly onClose: () => void;
}) {
  const { environmentId, cwd, relativePath, rootRelativePath, savedRevision, onClose } = props;
  const gt = useGT();
  const messages = useMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const runningRef = useRef(false);
  const tool = usePandocTool(environmentId);
  const [storedCitationStyle] = useLocalStorage(
    WORD_CITATION_STYLE_STORAGE_KEY,
    "default",
    Schema.String,
  );
  const citationStyle = normalizeWordCitationStyle(storedCitationStyle);
  const refreshTool = tool.refresh;

  const run = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError(null);
    let operationFailure: { error: unknown } | null = null;
    try {
      completeOperation: {
        try {
          const revision = await savedRevision();
          if (revision === null) {
            setError(gt`Save the file before exporting it to Word.`);
            break completeOperation;
          }
          const result =
            rootRelativePath === undefined
              ? await exportWordFile(environmentId, {
                  cwd,
                  relativePath,
                  revision,
                  diagramCapture: await captureWordDiagrams(
                    await prepareWordFileDiagrams(environmentId, { cwd, relativePath, revision }),
                  ),
                  ...(citationStyle === "default" ? {} : { citationStyle }),
                })
              : await exportWordLatex(environmentId, {
                  cwd,
                  relativePath,
                  rootRelativePath,
                  revision,
                });
          const saved = await saveConversationExport(environmentId, result.file);
          if (saved._tag === "cancelled") break completeOperation;
          if (saved._tag === "failed") {
            setError(saveFailureMessage(saved, messages));
            break completeOperation;
          }
          toastManager.add({
            type: "success",
            title: saved._tag === "saved" ? gt`Word file saved` : gt`Download started`,
            description: saved._tag === "saved" ? saved.path : result.file.fileName,
          });
          if (result.warnings.length > 0) {
            toastManager.add({
              type: "warning",
              title: gt`Exported with notes`,
              description: result.warnings.map((warning) => warning.message).join("\n"),
            });
          }
          onClose();
        } catch (cause) {
          setError(errorMessage(cause, messages));
          // A Pandoc that no longer starts is reported as needing a reinstall.
          refreshTool();
        }
      }
    } catch (error) {
      operationFailure = { error };
    }

    runningRef.current = false;
    setBusy(false);

    if (operationFailure !== null) throw operationFailure.error;
  };
  const installed = tool.status?.installed === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Pandoc export run once the tool reports installed
  useEffect(() => {
    if (!installed || startedRef.current) return;
    startedRef.current = true;
    void run();
  }, [installed, run]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Export to Word</T>
          </DialogTitle>
          <DialogDescription>{rootRelativePath ?? relativePath}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {installed ? (
            <p className="text-muted-foreground text-sm" role="status">
              {busy ? gt`Converting the saved file to Word…` : gt`Ready to export the saved file.`}
            </p>
          ) : (
            <PandocInstallStatus controller={tool} showReady />
          )}
          {error ? (
            <p role="alert" className="mt-3 text-destructive text-sm">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          {installed ? (
            <Button type="button" disabled={busy} onClick={() => void run()}>
              {busy ? gt`Exporting…` : gt({ context: "verb, exports the file" })`Export`}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
