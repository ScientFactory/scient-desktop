import { DataViewError, type DataTableQuery } from "@t3tools/contracts/scientData";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { savedViewReferences, savedViewUnresolvedRelations } from "@t3tools/shared/savedDataView";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useContext, useEffect, useRef, useState } from "react";

import { useAssetUrlState } from "~/assets/assetUrls";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { FileSurfaceFailure, FileSurfaceLoading } from "~/components/files/fileSurfaceChrome";
import { PreviewPositionKey } from "~/components/files/previewPosition";

import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useComposerHandleContext } from "~/composerHandleContext";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

import { DataProfileButton } from "./DataProfileButton";
import { DataGrid, type DataGridView } from "./DataGrid";
import { canSaveDataView, isScientSavedViewFile } from "./dataFiles";
import {
  dataFileTablePage,
  dataViewPage,
  dataViewRevision,
  type ProfileTarget,
} from "./dataTableState";
import { DataViewActions, DataViewExportMenuItem, type DataWorkspaceFile } from "./DataViewActions";
import { CellQuoteActions, type CellQuotable } from "../office/cellQuote";
import {
  OfficeFileContext,
  takeOfficeReveal,
  useOfficeReveal,
  type OfficeFile,
} from "../office/officeQuote";
import { useOfficeReading } from "../office/useOfficeReading";
import { UseDataInAnalysis } from "./UseDataInAnalysis";

const isDataViewError = Schema.is(DataViewError);

/** A data file read in place on its environment, a page at a time. */
export function DataFileTable(props: {
  readonly environmentId: EnvironmentId;
  readonly absolutePath: string;
  readonly name: string;
  readonly workspace?: DataWorkspaceFile | undefined;
  readonly viewSql?: string | undefined;
  readonly onShowSql?: (() => void) | undefined;
  readonly threadId: ThreadId;
  /** Moves when the file may have changed: an agent's command or edit anywhere, the watcher. */
  readonly refreshToken: string;
  /** Moves when the reader asks to reload: the rows are read again. */
  readonly reloadKey: string;
}) {
  const gt = useGT();
  const filePositionKey = useContext(PreviewPositionKey);
  const workspace = props.workspace;
  const savedView =
    workspace && isScientSavedViewFile(workspace.path, props.viewSql) ? workspace : null;
  const asset = useAssetUrlState(
    props.environmentId,
    savedView !== null
      ? null
      : {
          _tag: "media-file",
          threadId: props.threadId,
          path: props.absolutePath,
          disposition: "attachment",
        },
    props.refreshToken,
  );
  const checked =
    asset._tag === "Success"
      ? (asset.fileRevision ?? `unknown:${props.refreshToken}`)
      : asset._tag === "Failure"
        ? `unchecked:${props.refreshToken}`
        : null;
  const [revision, setRevision] = useState<string | null>(null);
  if (checked !== null && checked !== revision) setRevision(checked);
  const readPage = useAtomQueryRunner(dataFileTablePage, { reportFailure: false, refresh: true });
  const readView = useAtomQueryRunner(dataViewPage, { reportFailure: false, refresh: true });
  const readRevision = useStableCallback(
    useAtomQueryRunner(dataViewRevision, { reportFailure: false, refresh: true }),
  );
  const cwd = savedView?.cwd;
  const viewPath = savedView?.path;
  const viewKey = JSON.stringify([props.environmentId, cwd, viewPath]);
  const [exportSelection, setExportSelection] = useState<{
    key: string;
    view: DataGridView;
  } | null>(null);
  const actionTrigger = useRef<HTMLButtonElement>(null);
  const [viewState, setViewState] = useState<{
    key: string;
    revision: string | null;
    error: string | null;
  } | null>(null);
  const [viewAttempt, setViewAttempt] = useState(0);
  const viewRevision = viewState?.key === viewKey ? viewState.revision : null;
  const viewError = viewState?.key === viewKey ? viewState.error : null;
  const viewRefresh = JSON.stringify([props.refreshToken, props.reloadKey, viewAttempt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the server's view identity when project files may have changed.
  useEffect(() => {
    if (cwd === undefined || viewPath === undefined) return;
    const controller = new AbortController();
    void readRevision(
      { environmentId: props.environmentId, input: { cwd, path: viewPath } },
      { signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted) return;
      setViewState(
        result._tag === "Success"
          ? { key: viewKey, revision: result.value, error: null }
          : { key: viewKey, revision: null, error: String(squashAtomCommandFailure(result)) },
      );
    });
    return () => controller.abort();
  }, [
    props.environmentId,
    cwd,
    viewPath,
    readRevision,
    viewKey,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A file notification or reload requires a fresh server revision.
    viewRefresh,
  ]);

  const onViewFailure = (failure: unknown) => {
    if (!isDataViewError(failure) || failure.reason !== "view-changed") return;
    setViewState((state) =>
      state?.key === viewKey && state.revision === viewRevision ? null : state,
    );
    setViewAttempt((attempt) => attempt + 1);
  };
  const viewInput =
    savedView && viewRevision !== null
      ? { cwd: savedView.cwd, path: savedView.path, revision: viewRevision }
      : null;
  const validateCopy = async () => {
    if (viewInput === null) return;
    const result = await readRevision({
      environmentId: props.environmentId,
      input: { cwd: viewInput.cwd, path: viewInput.path },
    });
    if (result._tag === "Success" && result.value === viewInput.revision) return;
    const failure = new DataViewError({ reason: "view-changed" });
    onViewFailure(failure);
    throw failure;
  };
  const [sheet, setSheet] = useState(0);
  const [sheets, setSheets] = useState<ReadonlyArray<string>>([]);
  // Ask in chat about the selected cells of a workspace file, and the rows its quotes reopen.
  const officeFile: OfficeFile | null = workspace
    ? {
        citeThread: { environmentId: props.environmentId, threadId: props.threadId },
        cwd: workspace.cwd,
        path: workspace.path,
      }
    : null;
  const composer = useComposerHandleContext();
  const quoting = officeFile !== null && composer !== null;
  const [quotable, setQuotable] = useState<CellQuotable | null>(null);
  const pending = useOfficeReveal(officeFile);
  const quotedRows = pending?.unit === "rows" ? pending : null;
  const sheetName = sheets[sheet];
  const quotedSheet = quotedRows?.sheet === undefined ? -1 : sheets.indexOf(quotedRows.sheet);
  if (quotedSheet >= 0 && quotedSheet !== sheet) setSheet(quotedSheet);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops a quote whose sheet the workbook no longer has, once it has named its sheets
  useEffect(() => {
    if (quotedRows?.sheet !== undefined && sheets.length > 0 && !sheets.includes(quotedRows.sheet))
      takeOfficeReveal(quotedRows);
  }, [quotedRows, sheets]);
  // A workbook that is only read shows here, so the first rows are its opening.
  const isWorkbook = /\.xlsx$/iu.test(props.name);
  const reading = useOfficeReading(isWorkbook ? "xlsx" : null, {
    citeThread: { environmentId: props.environmentId, threadId: props.threadId },
    cwd: workspace?.cwd ?? "",
    path: workspace?.path ?? props.absolutePath,
  });
  const { start, left } = reading;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- one opening for as long as the file is there
  useEffect(() => {
    start();
    return left;
  }, [start, left]);
  const loadPage = async (query: DataTableQuery) => {
    if (viewInput !== null) {
      const result = await readView({
        environmentId: props.environmentId,
        input: { ...viewInput, query },
      });
      if (result._tag !== "Success") {
        const failure = squashAtomCommandFailure(result);
        onViewFailure(failure);
        throw failure;
      }
      return result.value;
    }
    const result = await readPage({
      environmentId: props.environmentId,
      input: { path: props.absolutePath, sheet, query },
    });
    if (result._tag !== "Success") {
      const failure = squashAtomCommandFailure(result);
      reading.failed(failure);
      throw failure;
    }
    reading.ready({});
    setSheets(result.value.sheets);
    return result.value;
  };
  const currentRevision = savedView === null ? revision : viewRevision;
  const gridRevision = `${currentRevision}#${props.reloadKey}`;
  const fileRevision = asset._tag === "Success" ? asset.fileRevision : null;
  const target: ProfileTarget = viewInput
    ? { kind: "view", input: viewInput }
    : { kind: "file", input: { path: props.absolutePath, sheet } };
  const grid = (
    <div className="flex min-h-0 flex-1 flex-col">
      {savedView ? <SavedViewBanner sql={props.viewSql ?? ""} onShowSql={props.onShowSql} /> : null}
      <DataGrid
        key={savedView === null ? sheet : `${viewKey}#${gridRevision}`}
        actionTriggerRef={actionTrigger}
        {...(viewInput === null ? {} : { validateCopy })}
        label={sheets[sheet] ?? props.name}
        revision={gridRevision}
        position={
          workspace &&
          savedView === null &&
          filePositionKey !== null &&
          typeof fileRevision === "string"
            ? {
                key: JSON.stringify([filePositionKey, sheet]),
                revision: fileRevision,
                verified: !asset.waiting,
              }
            : null
        }
        loadPage={loadPage}
        {...(quoting
          ? {
              onQuotable: (offered: CellQuotable | null) =>
                setQuotable(
                  offered && sheetName !== undefined && offered.place.unit === "rows"
                    ? { ...offered, place: { ...offered.place, sheet: sheetName } }
                    : offered,
                ),
            }
          : {})}
        reveal={
          quotedRows && (quotedRows.sheet === undefined || quotedRows.sheet === sheetName)
            ? quotedRows
            : null
        }
        onRevealed={() => {
          if (quotedRows) takeOfficeReveal(quotedRows);
        }}
        enableMinimumFilter={
          workspace !== undefined && (savedView !== null || canSaveDataView(workspace.path))
        }
        toolbarEnd={
          <DataProfileButton
            key={gridRevision}
            environmentId={props.environmentId}
            sourceLabel={workspace?.path ?? props.name}
            target={target}
            {...(viewInput === null ? {} : { onFailure: onViewFailure })}
          />
        }
        {...(workspace
          ? {
              renderMenuActions: (view) => (
                <>
                  {savedView ? (
                    <DataViewExportMenuItem
                      environmentId={props.environmentId}
                      onOpen={() => setExportSelection({ key: viewKey, view })}
                    />
                  ) : canSaveDataView(workspace.path) ? (
                    <DataViewActions
                      kind="save"
                      file={workspace}
                      view={view}
                      environmentId={props.environmentId}
                    />
                  ) : null}
                  <UseDataInAnalysis
                    environmentId={props.environmentId}
                    threadId={props.threadId}
                    file={workspace}
                    sheet={sheet}
                  />
                </>
              ),
            }
          : {})}
        toolbarStart={
          sheets.length > 1 ? (
            <Select value={sheet} onValueChange={(value) => setSheet(value ?? 0)}>
              <SelectTrigger
                size="xs"
                className="w-fit max-w-40 shrink-0"
                aria-label={gt({ context: "spreadsheet worksheet picker" })`Sheet`}
              >
                <SelectValue>{sheets[sheet]}</SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false}>
                {sheets.map((name, index) => (
                  <SelectItem key={name} value={index}>
                    {name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null
        }
      />
    </div>
  );
  return (
    <OfficeFileContext value={officeFile}>
      <CellQuoteActions quotable={quotable} onDismiss={() => setQuotable(null)} />
      {savedView !== null && viewError !== null ? (
        <FileSurfaceFailure
          title={gt`Couldn't read this table`}
          description={viewError}
          onRetry={() => {
            setViewState(null);
            setViewAttempt((attempt) => attempt + 1);
          }}
        />
      ) : currentRevision === null ? (
        <FileSurfaceLoading />
      ) : (
        grid
      )}
      {savedView !== null && exportSelection?.key === viewKey ? (
        <DataViewActions
          kind="export"
          file={savedView}
          view={exportSelection.view}
          environmentId={props.environmentId}
          revision={viewRevision}
          onFailure={onViewFailure}
          onClose={() => setExportSelection(null)}
          finalFocus={() => actionTrigger.current}
        />
      ) : null}
    </OfficeFileContext>
  );
}

function SavedViewBanner(props: {
  readonly sql: string;
  readonly onShowSql?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { files, globs, dropped } = savedViewReferences(props.sql);
  const paths = [...files, ...globs];
  const more = paths.slice(2);
  const untraced = [...dropped, ...savedViewUnresolvedRelations(props.sql)];
  const list = (entries: readonly string[]) => (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {entries.map((entry) => (
        <li key={entry} className="max-w-full wrap-anywhere">
          <bdi>{entry}</bdi>
        </li>
      ))}
    </ul>
  );
  return (
    <section
      aria-label={gt`Saved view`}
      className="mx-3 mt-2 shrink-0 space-y-1 rounded-lg bg-muted/50 px-3 py-2"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">{gt`Saved view`}</p>
        {props.onShowSql ? (
          <Button focus="edge" variant="ghost" size="xs" onClick={props.onShowSql}>
            {gt`Show SQL`}
          </Button>
        ) : null}
      </div>
      {paths.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{gt`Reads`}</p>
          {list(paths.slice(0, 2))}
        </div>
      ) : null}
      {more.length || untraced.length ? (
        <Collapsible>
          <CollapsibleTrigger
            render={(trigger, { open }) => (
              <Button {...trigger} focus="edge" variant={open ? "selected" : "ghost"} size="xs" />
            )}
          >
            {untraced.length
              ? gt`Source coverage is incomplete`
              : gt`${{ count: more.length }} more sources`}
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="space-y-1">
              {more.length ? list(more) : null}
              {untraced.length ? (
                <>
                  <p className="text-xs text-muted-foreground">{gt`Untraced references`}</p>
                  {list(untraced)}
                </>
              ) : null}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
      {untraced.length === 0 && paths.length === 0 ? (
        <p className="text-xs text-muted-foreground">{gt`Scient found no file references.`}</p>
      ) : null}
    </section>
  );
}
