import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
import { useStableCallback } from "~/hooks/useStableCallback";

import { randomUUID } from "~/lib/utils";
import { useShelfHidden } from "../documentShelf/ScientDocumentShelf";
import { DocumentIdentityContext } from "../documentCache/documentIdentity";
import { OfficeEditing } from "../office/officeAnalytics";
import { OfficeModeButton } from "../office/OfficeModeButton";
import { officeRevision } from "../office/officeRevision";
import { saveOfficeFile } from "../office/saveOfficeFile";
import { readingReason } from "../office/useOfficeReading";
import { SheetAnalytics } from "./sheetAnalytics";
import { type Resolve, settledFile, SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";
import { SheetEditor } from "./SheetEditor";
import { SheetToolbar } from "./SheetToolbar";
import { useOpenedAddress } from "./useOpenedAddress";

const never = () => () => undefined;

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
  /** Told when this shows, and when it is gone. */
  readonly onOpen: (open: boolean) => void;
  /** Whether the workbook should only be read by now: Settings turned editing off, for one. */
  readonly retire: boolean;
  /** Goes to the reader, because someone `chose` to or this had to. What is not saved is there on coming back. */
  readonly onLeave: (chosen: boolean) => void;
}) {
  const { environmentId, cwd, relativePath, reloadKey } = props;
  const asset = useAssetUrlState(environmentId, props.resource, props.refreshToken);
  const url = asset._tag === "Success" ? asset.url : undefined;
  const revision = asset._tag === "Success" ? asset.fileRevision : undefined;
  const document = useRef<SheetDocument | null>(null);
  const [shown, setShown] = useState<SheetDocument | null>(null);
  const { opened, reopen, setLoaded } = useOpenedAddress(url, reloadKey);
  // How opening and editing go, for usage reports. It goes on when the file is opened anew.
  const [office] = useState(() => new OfficeEditing("excel", environmentId, cwd, relativePath));
  const [analytics] = useState(() => new SheetAnalytics(office));
  const unfollow = useRef<() => void>(undefined);
  const [view] = useState(randomUUID);
  const hidden = useShelfHidden();

  const onDocument = useStableCallback((next: SheetDocument | null) => {
    unfollow.current?.();
    unfollow.current = next ? analytics.follow(next, next.original, opened?.count ?? 0) : undefined;
    document.current = next;
    setShown(next);
    setLoaded(next !== null);
  });
  const file = { environmentId, cwd, relativePath };
  const host = {
    file,
    open: (original: ArrayBuffer) =>
      new SheetDocument(
        original,
        file,
        opened?.resolve ?? "ask",
        saveOfficeFile,
        randomUUID,
        analytics,
      ),
    Editor: SheetEditor,
    Toolbar: SheetToolbar,
    reload: (resolve: Resolve) => {
      if (resolve === "discard") analytics.discarded();
      reopen(resolve);
    },
    onDocument,
    onFailed: (cause: unknown) => analytics.failed(readingReason(cause), opened?.count ?? 0),
    onPassword: () => office.waits(),
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one opening and one session for as long as this view of the file is there
  useEffect(() => {
    office.open();
    return () => office.close();
  }, [office]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only time in sight counts
  useEffect(() => office.show(!hidden), [office, hidden]);
  const isUnavailable = asset._tag === "Failure";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- without an address the file is never asked for, so nothing else can tell
  useEffect(() => {
    if (isUnavailable) analytics.failed("unavailable", 0);
  }, [analytics, isUnavailable]);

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

  const onOpen = useStableCallback(props.onOpen);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the panel keeps an open editor until it has left, and must know of one that the shelf let go of
  useEffect(() => () => onOpen(false), [onOpen]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the shelf can bring back this view after it was left
  useEffect(() => {
    if (!hidden) onOpen(true);
  }, [hidden, onOpen]);

  const settled = useStableCallback(() => document.current?.settled() ?? settledFile(file));
  // Out of sight after that, it is closed: a file that is only read is free for another window to edit.
  const [left, setLeft] = useState(false);
  if (left && !hidden) setLeft(false);
  const leave = useStableCallback((chosen: boolean) => {
    if (chosen) office.toReader();
    setLeft(true);
    props.onLeave(chosen);
  });
  const unkept = useSyncExternalStore(
    shown?.subscribe ?? never,
    () => shown?.snapshot().unkept ?? false,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Settings can end editing behind an open workbook. It goes once its edits are stored, or else stays with its notice until they are.
  useEffect(() => {
    if (!props.retire) return;
    let live = true;
    void settled().then((done) => {
      if (live && done) leave(false);
    });
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- asked again for another document, and once the edits are stored
  }, [props.retire, shown, unkept, settled, leave]);

  const going = useRef(false);
  // Told already that only this window has the edits, or asked a second time, it goes at once.
  const onRead = async () => {
    const now = going.current || unkept;
    going.current = !now;
    const done = now || (await settled());
    if (done && (now || going.current)) leave(true);
    going.current = false;
  };
  // A workbook that does not open here can still be read.
  const read = <OfficeModeButton to="read" onPress={() => void onRead()} />;
  if (left && hidden) return null;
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
