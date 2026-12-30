import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef, useState } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
import { useStableCallback } from "~/hooks/useStableCallback";

import { randomUUID } from "~/lib/utils";
import { useShelfHidden } from "../documentShelf/ScientDocumentShelf";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";
import { OfficeModeButton } from "../office/OfficeModeButton";
import { officeRevision } from "../office/officeRevision";
import { saveOfficeFile } from "../office/saveOfficeFile";
import { SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";
import { SheetEditor } from "./SheetEditor";
import { SheetToolbar } from "./SheetToolbar";
import { useOpenedAddress } from "./useOpenedAddress";

/**
 * A project workbook, open to be edited in the Office preview. Its own saves leave it as it is; a change from
 * elsewhere opens the file again, unless there are edits, which then wait for a decision.
 */
export function ScientSheetSurface(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly resource: AssetResource;
  readonly refreshToken: string;
  readonly reloadKey: string;
  /** Goes to the reader. What is not saved stays here, and is there again on coming back. */
  readonly onRead: () => void;
}) {
  const { environmentId, cwd, relativePath, reloadKey } = props;
  const asset = useAssetUrlState(environmentId, props.resource, props.refreshToken);
  const url = asset._tag === "Success" ? asset.url : undefined;
  const revision = asset._tag === "Success" ? asset.fileRevision : undefined;
  const document = useRef<SheetDocument | null>(null);
  const { opened, reopen, setLoaded } = useOpenedAddress(url, reloadKey);
  const [view] = useState(randomUUID);
  const hidden = useShelfHidden();

  const onDocument = useStableCallback((next: SheetDocument | null) => {
    document.current = next;
    setLoaded(next !== null);
  });
  const file = { environmentId, cwd, relativePath };
  const host = {
    file,
    open: (original: ArrayBuffer) =>
      new SheetDocument(original, file, opened?.resolve ?? "ask", saveOfficeFile, randomUUID),
    Editor: SheetEditor,
    Toolbar: SheetToolbar,
    reload: reopen,
    onDocument,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file again when the project reports that it changed, to tell someone else's change from this window's own save
  useEffect(() => {
    // Opened again while hidden, it would not count as one of the documents the shelf keeps.
    if (hidden || url === undefined || !document.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    void document.current
      .look(async () => {
        if (signal.aborted) return undefined;
        const response = await fetch(url, { signal, cache: "no-store" });
        if (!response.ok) return undefined;
        const now = await officeRevision(new Uint8Array(await response.arrayBuffer()));
        return signal.aborted ? undefined : now;
      })
      .then((changed) => {
        if (changed && !signal.aborted) reopen("ask");
      })
      .catch(() => undefined);
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the address can stay the same when the file changes
  }, [url, revision, reopen, hidden]);

  // A workbook that does not open here can still be read.
  const read = <OfficeModeButton to="read" onPress={props.onRead} />;
  if (!opened)
    return (
      <>
        {read}
        <FileSurfaceLoading />
      </>
    );
  return (
    <SheetEditContext value={host}>
      {read}
      {/* The shelf keeps this opening while another file is shown. No other one may take it over. */}
      <DocumentIdentityContext value={`${view}:${opened.count}`}>
        <OfficeFilePreview
          key={opened.count}
          src={opened.url}
          name={relativePath}
          kind="xlsx"
          isLocalFile
        />
      </DocumentIdentityContext>
    </SheetEditContext>
  );
}
