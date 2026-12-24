import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useRef, useState } from "react";
import { useAssetUrlState } from "~/assets/assetUrls";
import { FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { OfficeFilePreview } from "~/components/files/OfficeFilePreview";
import { useStableCallback } from "~/hooks/useStableCallback";

import { officeRevision } from "../office/saveOfficeFile";
import type { Resolve, SheetDocument } from "./sheetDocument";
import { SheetEditContext } from "./sheetEditContext";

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
}) {
  const { environmentId, cwd, relativePath, reloadKey } = props;
  const asset = useAssetUrlState(environmentId, props.resource, props.refreshToken);
  const url = asset._tag === "Success" ? asset.url : undefined;
  const revision = asset._tag === "Success" ? asset.fileRevision : undefined;
  const document = useRef<SheetDocument | null>(null);
  // One download address for as long as the file is open: a newer one must not open it again.
  const [opened, setOpened] = useState<{ url: string; count: number; resolve: Resolve }>();
  const [wish, setWish] = useState<Resolve>();
  const [asked, setAsked] = useState(reloadKey);
  if (asked !== reloadKey) {
    setAsked(reloadKey);
    setWish("ask");
  }
  if (url !== undefined && (!opened || wish)) {
    setOpened({ url, count: (opened?.count ?? 0) + 1, resolve: wish ?? "ask" });
    setWish(undefined);
  }

  const onDocument = useStableCallback((next: SheetDocument | null) => {
    document.current = next;
  });
  const host = {
    file: { environmentId, cwd, relativePath },
    resolve: opened?.resolve ?? "ask",
    reload: setWish,
    onDocument,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the file again when the project reports that it changed, to tell someone else's change from this window's own save
  useEffect(() => {
    if (url === undefined || !document.current) return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const now = await officeRevision(new Uint8Array(await response.arrayBuffer()));
        if (!controller.signal.aborted && document.current?.noticed(now)) setWish("ask");
      })
      .catch(() => undefined);
    return () => controller.abort();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the address can stay the same when the file changes
  }, [url, revision]);

  if (!opened) return <FileSurfaceLoading />;
  return (
    <SheetEditContext value={host}>
      <OfficeFilePreview
        key={opened.count}
        src={opened.url}
        name={relativePath}
        kind="xlsx"
        isLocalFile
      />
    </SheetEditContext>
  );
}
