import { FilePasswordPrompt } from "./FilePasswordPrompt";
import { useStableCallback } from "~/hooks/useStableCallback";
import { lazyPanel } from "~/lib/lazyPanel";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { useMessages, msg, T, useGT } from "gt-react";
import { useEffectEvent, use, useEffect, useRef, useState } from "react";
import type { MessageResolver } from "~/i18n/messages";
import { FileSurfaceFailure, FileSurfaceLoading, FileSurfaceNotice } from "./fileSurfaceChrome";
import {
  officePreviewDownloadLimit,
  type OfficeFileSource,
  type OfficeWorkerResult,
} from "./officePreviewProtocol";
import { readBoundedDocument } from "./readBoundedDocument";
import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";
import { previewErrorText, previewFailureText } from "./previewFailureMessages";
// SCIENT-FORK:START
import { DocumentIdentityContext } from "~/scient/documentCache/documentIdentity";
import { useShelfPlace } from "~/scient/documentShelf/ScientDocumentShelf";
import { useOfficeReading } from "~/scient/office/useOfficeReading";
import { acquireOfficeDocument, type OfficeDocument } from "~/scient/office/officeDocuments";
import { SheetEditContext } from "~/scient/sheets/sheetEditContext";
// SCIENT-FORK:END

const WordDocument = lazyPanel(() => import("./office/WordDocument"), <FileSurfaceLoading />);
const Spreadsheet = lazyPanel(() => import("./office/Spreadsheet"), <FileSurfaceLoading />);
const Presentation = lazyPanel(() => import("./office/Presentation"), <FileSurfaceLoading />);
// SCIENT-FORK:START — preparation resolves to the bounded bytes, so a kept document can skip it.
function prepareOfficeFile(
  source: Pick<OfficeFileSource, "src" | "sizeBytes" | "allowLargeFile">,
  kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">,
  signal: AbortSignal,
  requestPassword: (incorrect: boolean, unlock: (password: string) => void) => void,
  m: MessageResolver,
  editable: boolean,
) {
  return new Promise<Extract<OfficeWorkerResult, { bytes: ArrayBuffer }>>((resolve, reject) => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      controller.abort();
      worker.terminate();
    };
    const failure = (cause: unknown) => {
      if (controller.signal.aborted) return;
      finish();
      reject(cause);
    };
    const startTimeout = () =>
      setTimeout(
        () =>
          failure(
            Object.assign(
              new Error(m(msg("This document took too long to preview. Open it in another app."))),
              { code: "office-timeout" },
            ),
          ),
        30_000,
      );
    let fileBytes: number | undefined; // SCIENT-FORK
    // A file the reader chose to load anyway gets its timeout once the download finishes.
    let timer = source.allowLargeFile ? undefined : startTimeout();
    const onAbort = () => failure(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    worker.addEventListener("error", () =>
      failure(
        Object.assign(new Error(m(msg("Could not load the Office viewer."))), {
          code: "office-engine",
        }),
      ),
    );
    worker.addEventListener("messageerror", () =>
      failure(
        Object.assign(new Error(m(msg("Could not read the Office viewer response."))), {
          code: "office-engine",
        }),
      ),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (event.data.type === "password") {
        requestPassword(event.data.incorrect, (password) => {
          if (controller.signal.aborted) return;
          timer = startTimeout();
          worker.postMessage({ type: "unlock", password }, []);
        });
      } else if (event.data.type === "error")
        failure(
          Object.assign(new Error(previewFailureText(event.data, m)), { code: event.data.code }),
        );
      else if ("bytes" in event.data) {
        finish();
        resolve({ ...event.data, fileBytes });
      }
    });
    void readBoundedDocument(
      source.src,
      controller.signal,
      source.allowLargeFile ? Infinity : officePreviewDownloadLimit(kind),
      { sizeBytes: source.sizeBytes },
    )
      .then((bytes) => {
        if (!controller.signal.aborted) {
          fileBytes = bytes.byteLength;
          if (timer === undefined) timer = startTimeout();
          worker.postMessage({ type: "open", kind, bytes, editable }, [bytes]);
        }
      })
      .catch(failure);
  });
}
// SCIENT-FORK:END

export default function OfficeViewer(
  props: OfficeFileSource & {
    readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
  },
) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const handleLoad = useEffectEvent(() => props.onLoad?.());
  const gt = useGT();
  const [passwordPrompt, setPasswordPrompt] = useState<{
    incorrect: boolean;
    unlock: (password: string) => void;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadTooLarge, setDownloadTooLarge] = useState<PreviewFailure | null>(null);
  // SCIENT-FORK:START — the prepared document, with its engine session, comes from the window's
  // document cache when this file was open recently (scient/office/officeDocuments.ts).
  const [opened, setOpened] = useState<OfficeDocument>();
  const identity = use(DocumentIdentityContext);
  // Only a workbook that may be edited brings the file's own bytes along.
  const sheetEditor = use(SheetEditContext);
  const editable = sheetEditor !== null;
  const cacheKey =
    identity === null ? null : JSON.stringify(["office", props.kind, identity, editable]);
  const failed = useRef(false);
  const lease = useRef<{ release: (options?: { discard?: boolean }) => void } | null>(null);
  const shelfPlace = useShelfPlace();
  // SCIENT-FORK:END
  const [details, setDetails] = useState("");
  // SCIENT-FORK: the viewer left out pages past its limit.
  const [limited, setLimited] = useState(false);
  const showLimited = useStableCallback(() => setLimited(true));
  // SCIENT-FORK:START — how opening the file went, for usage reports.
  const reading = useOfficeReading(editable ? null : props.kind);
  const { start, waits, failed: readingFailed, left } = reading;
  const wasKept = useRef(false);
  const showDetails = useStableCallback((text: string) => {
    setDetails(text);
    const prepared = opened?.prepared;
    // Unlocked with a password, a workbook is only shown.
    if (sheetEditor && prepared && !prepared.originalOfficeBytes)
      sheetEditor.onFailed?.({ code: "protected" });
    reading.ready({
      bytes: prepared && (prepared.originalOfficeBytes ?? prepared.bytes),
      fileBytes: prepared?.fileBytes,
      kept: wasKept.current,
      limited: limited || prepared?.truncated === true,
    });
  });
  // SCIENT-FORK:END
  const onPassword = useEffectEvent(() => sheetEditor?.onPassword?.()); // SCIENT-FORK
  const fail = useStableCallback((cause: unknown) => {
    // SCIENT-FORK: a failed document goes at once, its engine with it, and is not kept.
    failed.current = true;
    readingFailed(cause);
    sheetEditor?.onFailed?.(cause);
    lease.current?.release({ discard: true });
    setError(previewErrorText(cause, m(msg("Could not render this Office document.")), m));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Open XML fetch, preparation worker, and timeout for this source and release them on cleanup.
  useEffect(() => {
    // SCIENT-FORK:START
    let current = true;
    // An unlocked file is available only to the viewer that received the password.
    let protectedFile = false;
    failed.current = false;
    start();
    const acquired = acquireOfficeDocument(cacheKey, (signal) =>
      prepareOfficeFile(
        {
          src: props.src,
          ...(props.sizeBytes === undefined ? {} : { sizeBytes: props.sizeBytes }),
          allowLargeFile: props.allowLargeFile,
        },
        props.kind,
        signal,
        (incorrect, unlock) => {
          protectedFile = true;
          if (!current) return;
          waits();
          onPassword();
          handleLoad();
          setPasswordPrompt({ incorrect, unlock });
        },
        readMessages(),
        editable,
      ),
    );
    lease.current = acquired;
    wasKept.current = acquired.kept;
    let unkeep: (() => void) | null = null;
    acquired.value.then(
      (document) => {
        if (!current) return;
        handleLoad();
        setOpened(document);
        // Hidden but kept (documentShelf), unless it failed: its drawn pages count as kept.
        unkeep =
          (protectedFile ? undefined : shelfPlace)?.keep({
            hide: (evict, viewBytes) => !failed.current && acquired.park(evict, viewBytes),
            show: acquired.unpark,
          }) ?? null;
      },
      (cause: unknown) => {
        if (!current) return;
        setDownloadTooLarge(previewDownloadFailure(cause));
        fail(cause);
      },
    );
    return () => {
      current = false;
      left();
      unkeep?.();
      // Nor does a workbook open for editing outlive its editor, which goes on from its draft.
      acquired.release({ discard: failed.current || protectedFile || editable });
      if (lease.current === acquired) lease.current = null;
    };
    // SCIENT-FORK:END
  }, [
    props.src,
    props.kind,
    props.sizeBytes,
    props.allowLargeFile,
    cacheKey,
    fail,
    shelfPlace,
    editable,
    start, // SCIENT-FORK
    waits, // SCIENT-FORK
    left, // SCIENT-FORK
  ]);
  if (error && downloadTooLarge)
    return (
      <FileSurfaceFailure
        title={gt`No preview for this file`}
        description={error}
        downloadSize={{ src: props.src, sizeBytes: downloadTooLarge.sizeBytes }}
        onLoadAnyway={props.allowLargeFile ? undefined : props.onLoadAnyway}
      />
    );
  if (error)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">
          <T>No preview for this file</T>
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {gt`${{ error }} Save it or open it in another app.`}
        </p>
      </div>
    );
  if (passwordPrompt !== null)
    return (
      <FilePasswordPrompt
        incorrect={passwordPrompt.incorrect}
        onSubmit={(password) => {
          setPasswordPrompt(null);
          passwordPrompt.unlock(password);
        }}
      />
    );
  if (!opened) return <FileSurfaceLoading />;
  const prepared = opened.prepared; // SCIENT-FORK
  // SCIENT-FORK:START — Word and PowerPoint keep their engine session with the document.
  const viewer =
    props.kind === "docx" ? (
      <WordDocument
        bytes={prepared.bytes}
        session={opened.session}
        onDetails={showDetails}
        onError={fail}
        // A stable callback, as the viewer's effect depends on it.
        onLimited={showLimited}
      />
    ) : (
      <Presentation
        original={prepared.originalOfficeBytes}
        bytes={prepared.bytes}
        session={opened.session}
        onDetails={showDetails}
        onError={fail}
      />
    );
  // SCIENT-FORK:END
  const limitedNotice =
    prepared.truncated || limited ? (
      <FileSurfaceNotice>
        <T>Preview limited. Save it or open it in another app to read the full document.</T>
      </FileSurfaceNotice>
    ) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* SCIENT-FORK:START — no details row; the page count stays announced for assistive tech. */}
      {details ? (
        <span className="sr-only" aria-live="polite">
          {details}
        </span>
      ) : null}
      {/* SCIENT-FORK:END */}
      {prepared.view ? null : limitedNotice} {/* SCIENT-FORK: a workbook says it itself. */}
      {prepared.view ? (
        <Spreadsheet
          bytes={prepared.bytes}
          original={prepared.originalOfficeBytes} // SCIENT-FORK
          limited={limitedNotice} // SCIENT-FORK
          view={prepared.view}
          onDetails={showDetails}
          onError={fail}
        />
      ) : (
        viewer
      )}
    </div>
  );
}
