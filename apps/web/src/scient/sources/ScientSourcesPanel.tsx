import {
  filePapers,
  LibraryGroups,
  LibraryNavigator,
  libraryTarget,
  pathPrefixIn,
  branches,
  type LibraryTarget,
  type NavigatorProps,
} from "./NestedLibraries";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useOpenPodcast } from "~/scient/podcast/podcastEntryPoint";
import { T, useGT, useMessages, plural, part } from "gt-react";
import {
  scientSourcesMayBeVersions,
  type ScientSourceIdentifierAddItem,
} from "@scientfactory/scient-sources";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientSourceDetailResult,
  ScientSourcesFileImportResult,
  ScientSourcesOverviewResult,
} from "@t3tools/contracts/scientSources";
import {
  AlertCircle,
  ArrowDownUp,
  BookOpen,
  ChevronLeft,
  Download,
  ExternalLink,
  FileUp,
  FileText,
  Folder,
  Hash,
  LayoutGrid,
  Library,
  List as ListIcon,
  LoaderCircle,
  RefreshCw,
  Search,
  PodcastIcon,
  Users,
  X,
} from "lucide-react";
import * as Schema from "effect/Schema";
import {
  type ReactNode,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useSyncExternalStore,
  useRef,
  useState,
} from "react";

import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { Button } from "../../components/ui/button";
import { managedBibliographyActivity } from "./ManagedBibliographyNotice";
import { useManagedBibliography } from "./useManagedBibliography";
import { useLibrarySourceRequest, useLibraryVersionStore } from "./librarySourceRequest";
import { Checkbox } from "../../components/ui/checkbox";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../../components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { ScrollArea } from "../../components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { toastManager } from "../../components/ui/toast";
import { sourcesErrorMessage } from "./errorMessage";
import { useZoteroSync, ZoteroRefreshDialog } from "./ZoteroSync";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useRefreshAfterAgentTurns } from "./useRefreshAfterAgentTurns";
import { initializeScientProjectForOpening } from "../../lib/scientProjectInitialization";
import { readLocalApi } from "../../localApi";
import { readPreparedConnection } from "../../state/session";
import { SourceAnnotations } from "../annotations/SourceAnnotations";
import { ProjectSourceUses } from "./SourceUses";
import { AddByIdentifier, identifierAddResult } from "./AddByIdentifier";
import { AskLibraryButton } from "./AskLibraryButton";
import { ImportReview } from "./ImportReview";
import { importResultContent, RunningImportBody } from "./ImportSummary";
import { CenteredState, CollectionSearchBar, PanelHeader, SOURCES_COLUMN } from "./PanelChrome";
import { SourceDetails } from "./SourceDetails";
import { SourceEditor } from "./SourceEditor";
import { SourceFullTextResults } from "./SourceFullTextResults";
import type { SourceRowContext } from "./SourceRow";
import { showSourceRowMenu } from "./sourceRowMenu";
import { libraryBackupActivity, libraryCopyEndingResult, useLibraryBackup } from "./LibraryBackup";
import { JoinDifferencesDialog } from "./JoinDifferences";
import { RecentChangesDialog } from "./RecentChanges";
import { RECENT_CHANGES_LABELS } from "./recentChangeLabels";
import { SourceCards } from "./SourceCards";
import { SourcesList } from "./SourcesList";
import { scientSourceSections } from "./sourceSections";
import { requestSourceTextReveal } from "./sourceTextReveal";
import { useLibraryFileImport } from "./libraryFileHandoff";
import { observeLibraryList, type ListObservation } from "./sourceLabels";
import { NOTICE_CHANGES_SHOWN } from "./sourceLifecycleLabels";
import {
  filterScientSourceSearchIndex,
  indexScientSourceSummaries,
  sortScientSourceRecords,
  type ScientSourceSort,
} from "./filterSources";
import { SCIENT_SOURCE_SORT_OPTIONS } from "./filterSourcesCopy";
import {
  importedSourceIdToReveal,
  importedSourceIds,
  type ImportTarget,
  type ScientSourcesImportOutcome,
} from "./importOutcome";
import { SourceHistoryDialog } from "./SourceHistory";
import { sourceStoreActivity } from "./SourceStoreNotice";
import { LibraryDuplicatesView, type DuplicatesSection } from "./LibraryDuplicates";
import { libraryMoveActivity } from "./LibraryMoveNotice";
import { libraryNoticeChangesActivity } from "./LibraryNoticeChanges";
import { useLibraryMoveStatus } from "./useLibraryMoveStatus";
import { announceSourceMovedToTrash } from "./SourceTrash";
import { heldSourceRecord, shownSourceRecord } from "./sourcesWorkflow";
import { useScientSources } from "./useScientSources";
import { SourceFiling } from "./SourceOrganizeSection";
import {
  SourcesActivityButton,
  SourcesResultSlot,
  sourcesStateActivity,
  useSourcesResult,
} from "./SourcesActivity";
import {
  selectSourcesActivity,
  type SourcesActivityItem,
  type SourcesResultContent,
} from "./sourcesFeedback";
import { SourcesActiveFilters } from "./SourcesActiveFilters";
import { announceSourcesMovedToTrash, SourcesBulkBar } from "./SourcesBulkBar";
import { SourcesFilterMenu } from "./SourcesFilterMenu";
import { settleInBatches } from "./settleInBatches";
import { SourcesNameDialog, type SourcesNameRequest } from "./SourcesNameDialog";
import { useSourcesOrganize } from "./useSourcesOrganize";
import { SystematicReviewsView } from "./SystematicReviews";
import { isReferenceFileName } from "./referenceFileSummary";
import { SourcesHeaderMenu } from "./SourcesHeaderMenu";
import { ImportPackageSubmenu } from "./ProjectPackageMenu";
import { sourcesCommands, useCanChangeLibrary, useCanRunSourcesCommand } from "./sourcesCommands";
import {
  organizeScientSources,
  readScientSource,
  updateScientSourceNote,
  updateScientSourcePersonalNote,
} from "./client";
import {
  emptySourcesLabel,
  inLibraryNotProjectLabel,
  LIBRARY_LABELS,
  matchesReadingFilter,
  type ReadingStateChange,
  libraryElsewhereLabel,
} from "./libraryLabels";
import { useEnvironment, usePrimaryEnvironmentId } from "../../state/environments";
import { SnapshotRemovalDialog, useLibraryProjectActions } from "./useLibraryProjectActions";
import { sourceNoteSaveCheck } from "./SourceNote";
import { accountsState } from "../accounts/accountsState";
import { UniversityCrest } from "../accounts/University";
import { showPublisher } from "../accounts/BackgroundBrowser";
import { PaperQueueBand } from "../accounts/PaperRequests";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { ScientTooltip } from "../presentation/ScientTooltip";
import { useAccountCommand, useAccounts } from "../accounts/useAccounts";

type SourceRecord = ScientSourcesOverviewResult["records"][number];
const RECENT_SOURCE_ADD_TTL_MS = 10 * 60 * 1000;
/** Rows or cards: how this computer last showed the list. */
const SOURCE_VIEW_KEY = "scient:sources-view";
const SourceViewSchema = Schema.Literals(["list", "cards"]);
type SourceView = typeof SourceViewSchema.Type;

interface ReferenceFileImport {
  readonly file: File;
  readonly report: ScientSourcesFileImportResult["report"];
}

type ImportIntake = "zotero" | "local-pdf" | "file";

interface ImportReceipt {
  /** The result-slot operation the import began. */
  readonly resultId: string;
  readonly outcome: ScientSourcesImportOutcome | null;
  readonly referenceFile: ReferenceFileImport | null;
  readonly target: ImportTarget;
  readonly intake: ImportIntake;
}

/** By environment, whose one Library every view of it lists; kept across remounts. */
const recentSourceAdds = new Map<string, Map<string, number>>();
const listObservations = new Map<string, ListObservation & { readonly sourceIds: Set<string> }>();
function createRecentSourcesStore(initial: ReadonlySet<string>) {
  let snapshot = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (sourceIds: ReadonlySet<string>) => {
      snapshot = sourceIds;
      for (const listener of listeners) listener();
    },
  };
}

function readRecentSourceAdds(library: string): ReadonlySet<string> {
  const now = Date.now();
  const entries = recentSourceAdds.get(library);
  if (!entries) return new Set();
  for (const [sourceId, expiresAt] of entries) {
    if (expiresAt <= now) entries.delete(sourceId);
  }
  if (entries.size === 0) recentSourceAdds.delete(library);
  return new Set(entries.keys());
}

/** A mark lasts from when it is first shown; seeing the source again never renews it. */
function rememberRecentSourceAdds(
  library: string,
  sourceIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  const entries = recentSourceAdds.get(library) ?? new Map<string, number>();
  const expiresAt = Date.now() + RECENT_SOURCE_ADD_TTL_MS;
  for (const sourceId of sourceIds) {
    if (!entries.has(sourceId)) entries.set(sourceId, expiresAt);
  }
  if (entries.size > 0) recentSourceAdds.set(library, entries);
  return readRecentSourceAdds(library);
}

function ZoteroMark() {
  return (
    <svg aria-hidden className="size-4" viewBox="0 0 24 24">
      <rect width="24" height="24" rx="5" fill="#CC2936" />
      <path d="M6 6h12v2.1L9.6 16H18v2H6v-2.1L14.4 8H6V6Z" fill="white" />
    </svg>
  );
}

function zoteroCollectionLabels(
  collections: ReadonlyArray<ReturnType<typeof useScientSources>["zoteroCollections"][number]>,
): ReadonlyArray<{ readonly key: string; readonly label: string }> {
  const byKey = new Map(collections.map((collection) => [collection.key, collection]));
  const labelFor = (key: string): string => {
    const names: string[] = [];
    const visited = new Set<string>();
    let current = byKey.get(key);
    while (current && !visited.has(current.key)) {
      visited.add(current.key);
      names.unshift(current.name);
      current = current.parentCollectionKey ? byKey.get(current.parentCollectionKey) : undefined;
    }
    return names.join(" / ");
  };
  return collections
    .map((collection) => ({ key: collection.key, label: labelFor(collection.key) }))
    .sort((left, right) => left.label.localeCompare(right.label));
}

export function ScientSourcesPanel(original: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly root: string;
  readonly projectTitle: string;
  /** No project is open: the Library lists My Library and offers nothing for a project. */
  readonly scratch?: boolean;
  readonly onOpenPdf: (input: {
    readonly sourceId: string;
    readonly attachmentId: string;
    readonly fileName: string;
  }) => void;
  readonly onOpenFile?: (path: string, line: number) => void;
}) {
  const m = useMessages();
  const sourceSortItems = SCIENT_SOURCE_SORT_OPTIONS.map((option) => ({
    value: option.value,
    label: m(option.label),
  }));
  const gt = useGT();
  const openPodcast = useOpenPodcast();
  const [chosen, setChosen] = useState<{ context: string; target: LibraryTarget } | null>(null);
  const context = original.environmentId + "|" + original.root;
  const target =
    chosen?.context === context
      ? chosen.target
      : { root: original.root, owner: original.root, title: original.projectTitle };
  const props = {
    ...original,
    root: target.root,
    projectTitle: target.title,
    scratch: original.scratch && target.owner === original.root,
  };
  const libraryAnchor = useRef<HTMLSpanElement>(null);
  const [navigator, setNavigator] = useState(false);
  const [filing, setFiling] = useState<readonly string[]>([]);
  const [drag, setDrag] = useState<string[]>([]);
  const prefKey = "scient.library.views." + original.environmentId;
  const [preferences, storePreferences] = useState<
    Record<string, { direct: boolean; group: boolean }>
  >(() => {
    try {
      return JSON.parse(window.localStorage.getItem(prefKey) ?? "{}") ?? {};
    } catch {
      return {};
    }
  });
  const setPreferences = (next: typeof preferences) => {
    storePreferences(next);
    try {
      window.localStorage.setItem(prefKey, JSON.stringify(next));
    } catch {
      /* Private browsing. */
    }
  };
  const pref = preferences[props.root] ?? { direct: false, group: false };
  const [pinNavigator, setPinNavigator] = useState(false);
  const [pendingDetail, setPendingDetail] = useState<string | null>(null);
  const sources = useScientSources({
    environmentId: props.environmentId,
    root: props.root,
    ...(props.scratch ? { defaultScope: "library" as const } : {}),
  });
  const libraryVersion = useLibraryVersionStore((state) => state.byRoot[props.root] ?? "");
  const canChange = useCanChangeLibrary(props.environmentId);
  const canSetReading = useCanRunSourcesCommand(
    sourcesCommands.setReadingState,
    props.environmentId,
  );
  const canChangeProject = useCanRunSourcesCommand(sourcesCommands.organize, props.environmentId);
  // The scratch folder is not a project a person chose: nothing is added to or kept in it.
  const canPin = canChangeProject && !props.scratch;
  // Each computer has its own Library: one that is not this computer's is named.
  const environment = useEnvironment(props.environmentId);
  const thisComputer = usePrimaryEnvironmentId();
  const panelContext = `${props.environmentId}\0${props.root}`;
  // "Just added" belongs to the Library, which the project and no-project views both list.
  const libraryKey: string = props.environmentId;
  const result = useSourcesResult(panelContext);
  const [activityOpen, setActivityOpen] = useState(false);
  const backup = useLibraryBackup({
    environmentId: props.environmentId,
    root: props.root,
    enabled: sources.overview?.libraryBackend === true,
    onAdded: () => void sources.refreshOverview(),
    onEnded: (ending) =>
      ending.operationId !== null &&
      result.settle(ending.operationId, libraryCopyEndingResult(ending)),
  });
  // A folder is chosen with this computer's own dialog, so only for a Library that is here.
  const pickBackupFolder =
    props.environmentId === thisComputer && window.desktopBridge
      ? readLocalApi()?.dialogs.pickFolder
      : undefined;
  const elsewhere = environment && props.environmentId !== thisComputer ? environment.label : null;
  const canSavePersonalNote = useCanRunSourcesCommand(
    sourcesCommands.updatePersonalNote,
    props.environmentId,
  );
  const zoteroSync = useZoteroSync({
    environmentId: props.environmentId,
    root: props.root,
    allLibrary: sources.overview?.scopes?.listed === "library",
    onChanged: async () => {
      await sources.refreshOverview();
    },
  });
  const hasZoteroSources = (sources.overview?.records ?? []).some((record) =>
    record.externalReferences.some((reference) => reference.system === "zotero"),
  );
  const bibliography = useManagedBibliography({
    environmentId: props.environmentId,
    root: props.root,
    records: sources.overview?.records ?? null,
    scope: sources.overview?.scopes?.listed,
    onImported: () => void sources.refreshOverview(),
  });
  const move = useLibraryMoveStatus({
    environmentId: props.environmentId,
    root: props.root,
    overview: sources.overview,
    onStoreChanged: () => void sources.refreshOverview().catch(() => undefined),
  });
  const getPaper = useAccountCommand(accountsState.paperForSource, props.environmentId);
  const requestPapers = useAccountCommand(accountsState.requestPapers, props.environmentId);
  const listPapers = useStableCallback(
    useAccountCommand(accountsState.listPapers, props.environmentId),
  );
  const { data: accounts } = useAccounts(props.environmentId);
  const paperQueue = accounts?.paperQueues?.find((item) => item.root === target.owner);
  const papersSaved = paperQueue?.saved;
  const refreshOverview = sources.refreshOverview;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening a project's Sources picks up the paper list on the server that a restart interrupted
  useEffect(() => {
    void listPapers({ root: target.owner });
  }, [listPapers, target.owner]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server attaches queued papers to sources; this keeps the loaded list in step with it
  useEffect(() => {
    if (papersSaved) void refreshOverview();
  }, [papersSaved, refreshOverview]);
  const missingPdfs = (sources.overview?.records ?? []).flatMap((record) => {
    const doi = record.identifiers.find(({ scheme }) => scheme.toLowerCase() === "doi")?.value;
    return record.attachments.length === 0 && (doi || record.url)
      ? [
          {
            ...(doi ? { doi } : {}),
            ...(record.url ? { url: record.url } : {}),
            ...(record.title ? { title: record.title } : {}),
            source: { sourceId: record.sourceId, expectedRevision: record.revision },
          },
        ]
      : [];
  });
  const [query, setQuery] = useState("");
  const [sourceQuery, setSourceQuery] = useState("");
  const [packageSources, setPackageSources] = useState<ReadonlySet<string> | null>(null);
  const [shownSourcesLabel, setShownSourcesLabel] = useState("Papers kept after Undo");
  const [sourceSort, setSourceSort] = useState<ScientSourceSort>("last-added");
  const [sourceView, setSourceView] = useState<SourceView>(() =>
    readLocalStorageValue(SOURCE_VIEW_KEY, "list", SourceViewSchema),
  );
  // The source at the top of the list, so switching views or coming Back keeps the place.
  const topSourceId = useRef<string | null>(null);
  const [viewAnchor, setViewAnchor] = useState<string | null>(null);
  const organize = useSourcesOrganize({
    environmentId: props.environmentId,
    root: props.root,
    organization: sources.overview?.organization,
    query: sourceQuery,
    setQuery: setSourceQuery,
    refreshOverview: sources.refreshOverview,
  });
  const [nameRequest, setNameRequest] = useState<SourcesNameRequest | null>(null);
  const [showingReviews, setShowingReviews] = useState(false);
  const [showingDuplicates, setShowingDuplicates] = useState<DuplicatesSection | null>(null);
  const [showingRecentChanges, setShowingRecentChanges] = useState(false);
  /** The join whose differences are shown, over Recent changes. */
  const [showingJoinDifferences, setShowingJoinDifferences] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [settingUpProject, setSettingUpProject] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [editingSource, setEditingSource] = useState(false);
  /** The import started here last: the result-slot operation it began, and what it did. */
  const [importReceipt, setImportReceipt] = useState<ImportReceipt | null>(null);
  /** The open Add by identifier dialog, with the result-slot operation it began. */
  const [addingByIdentifier, setAddingByIdentifier] = useState<string | null>(null);
  const panelContextRef = useRef(panelContext);
  const [recentSourcesStore] = useState(() =>
    createRecentSourcesStore(readRecentSourceAdds(libraryKey)),
  );
  const recentlyAddedSourceIds = useSyncExternalStore(
    recentSourcesStore.subscribe,
    recentSourcesStore.getSnapshot,
    recentSourcesStore.getSnapshot,
  );
  const setRecentlyAddedSourceIds = recentSourcesStore.publish;
  const [historySourceId, setHistorySourceId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const localFileInput = useRef<HTMLInputElement>(null);
  const referenceFileInput = useRef<HTMLInputElement>(null);
  const panelMounted = useRef(true);
  const importRevealRequest = useRef(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps panelContextRef holding the current panel context; an import begun in another context opens nothing here
  useLayoutEffect(() => {
    panelContextRef.current = panelContext;
    importRevealRequest.current += 1;
  }, [panelContext]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mounted state in panelMounted for async callbacks
  useEffect(() => {
    panelMounted.current = true;
    return () => {
      panelMounted.current = false;
    };
  }, []);

  const [previousPanelContext, setPreviousPanelContext] = useState({ context: panelContext });
  if (previousPanelContext.context !== panelContext) {
    setPreviousPanelContext({ context: panelContext });
    setFiling([]);
    setDrag([]);
    setNavigator(false);
    setShowingReviews(false);
    setShowingDuplicates(null);
    setSelectedSourceId(null);
    setEditingSource(false);
    setImportReceipt(null);
    setHistorySourceId(null);
    setSourceQuery("");
    setPackageSources(null);
    setAddingByIdentifier(null);
    setActivityOpen(false);
    setViewAnchor(null);
  }

  const expirySchedule = { library: libraryKey, sourceIds: recentlyAddedSourceIds };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expires recent-add highlights on a timer
  useEffect(() => {
    const library = expirySchedule.library;
    const entries = recentSourceAdds.get(library);
    if (!entries || entries.size === 0) return;
    const expiresAt = Math.min(...entries.values());
    const timeout = window.setTimeout(
      () => setRecentlyAddedSourceIds(readRecentSourceAdds(library)),
      Math.max(0, expiresAt - Date.now()) + 1,
    );
    return () => window.clearTimeout(timeout);
  }, [expirySchedule, setRecentlyAddedSourceIds]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads recent-add state from the recent-adds store when the Library changes
  useEffect(() => {
    setRecentlyAddedSourceIds(readRecentSourceAdds(libraryKey));
  }, [libraryKey, setRecentlyAddedSourceIds]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a drag that ends or drops outside the panel never sends the panel a dragleave
  useEffect(() => {
    if (!dragActive) return;
    const clear = () => setDragActive(false);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
      window.removeEventListener("blur", clear);
    };
  }, [dragActive]);

  const openSourceDetails = (sourceId: string) => {
    const record = sources.overview?.records.find((entry) => entry.sourceId === sourceId);
    // Only a list below this one has the saved copy, so only that list can open it.
    const holder =
      record?.fromSnapshot && record.pinned === false
        ? branch.find(({ node }) => node.id !== active?.id && node.sourceIds.includes(sourceId))
        : undefined;
    if (holder) choose({ ...libraryTarget(libraries, holder.node, target), source: sourceId });
    else setSelectedSourceId(sourceId);
  };
  /** Opens a file of the project a list belongs to, when this workspace holds that project. */
  const fileOpenerFor = (list: LibraryTarget) => {
    const open = props.onOpenFile;
    const prefix = pathPrefixIn(original.root, list.owner);
    return open && prefix !== null
      ? { onOpenFile: (path: string, line: number) => open(prefix + path, line) }
      : {};
  };

  const [previousLibrary, setPreviousLibrary] = useState({ library: sources.library });
  if (previousLibrary.library !== sources.library) {
    setPreviousLibrary({ library: sources.library });
    if (!sources.library) {
      setQuery("");
      setSelectedKeys(new Set());
    }
  }

  useLiveRefresh(
    () => {
      void sources.refreshOverview().catch(() => undefined);
    },
    { key: `scient-sources:${panelContext}` },
  );
  useRefreshAfterAgentTurns(props.environmentId, () => {
    void sources.refreshOverview().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records newly added sources in the recent-adds store and mirrors them into state
  useEffect(() => {
    const records = sources.overview?.records;
    if (!records) return;
    const newlyObserved = observeLibraryList(
      listObservations,
      libraryKey,
      records,
      Date.now(),
      RECENT_SOURCE_ADD_TTL_MS,
    );
    setRecentlyAddedSourceIds(
      newlyObserved.length > 0
        ? rememberRecentSourceAdds(libraryKey, newlyObserved)
        : readRecentSourceAdds(libraryKey),
    );
  }, [libraryKey, sources.overview?.records, setRecentlyAddedSourceIds]);

  const toggleSelected = (itemKey: string) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(itemKey)) next.delete(itemKey);
      else next.add(itemKey);
      return next;
    });
  };

  const diagnosticsBySourceId = new Map(
    sources.overview?.recordDiagnostics.map((entry) => [entry.sourceId, entry.diagnostics]) ?? [],
  );
  // This project's sources are in the personal Library only when the overview has scopes.
  const scopes = sources.overview?.scopes;
  const libraries = (
    sources.overview?.libraries ?? [
      { id: ".", name: ".", parent: ".", root: target.owner, sourceIds: [] },
    ]
  ).map((n) => (n.id === "." ? { ...n, name: target.title } : n));
  const active = libraries.find((n) => n.root === target.root);
  const branch = branches(libraries, active?.id ?? ".");
  const aggregate = branch.length > 1 && scopes?.listed === "project";
  const directIds = aggregate && pref.direct ? new Set(active?.sourceIds) : null;
  const membership = new Map<string, string[]>();
  if (aggregate && !directIds)
    for (const { node } of branch)
      for (const id of node.sourceIds) {
        const names = membership.get(id) ?? [];
        names.push(node.name);
        membership.set(id, names);
      }
  const choose = (next: LibraryTarget) => {
    setChosen({ context, target: next });
    setPendingDetail(next.root === props.root ? null : (next.source ?? null));
    setNavigator(false);
    if (next.root === props.root) {
      if (next.source) setSelectedSourceId(next.source);
      void sources.selectScope("project");
    }
  };
  if (
    pendingDetail &&
    sources.overviewIsCurrent &&
    sources.overview?.records.some((r) => r.sourceId === pendingDetail)
  ) {
    setSelectedSourceId(pendingDetail);
    setPendingDetail(null);
  }
  const nav: NavigatorProps = {
    environmentId: props.environmentId,
    target,
    nodes: libraries,
    direct: pref.direct,
    group: pref.group,
    pinned: pinNavigator,
    write: canPin,
    select: choose,
    toggleDirect: () =>
      setPreferences({ ...preferences, [props.root]: { direct: !pref.direct, group: false } }),
    toggleGroup: () =>
      setPreferences({ ...preferences, [props.root]: { direct: false, group: !pref.group } }),
    togglePin: () => setPinNavigator(!pinNavigator),
    refresh: async () => sources.refreshOverview(),
    selection: drag.length
      ? drag
      : filing.length
        ? filing
        : selectedSourceId
          ? [selectedSourceId]
          : [...organize.selection],
    dragging: drag.length > 0,
    stop: () => {
      setDrag([]);
      setFiling([]);
      setNavigator(false);
    },
  };
  const readingFilter = scopes ? organize.reading : {};
  const sourceSearchIndex = indexScientSourceSummaries(
    sources.overview?.records.filter((r) => !directIds || directIds.has(r.sourceId)) ?? [],
  );
  // Filtering 20,000 rows takes longer than a keystroke should wait: the box shows the letter at
  // once and the list follows.
  const listQuery = useDeferredValue(sourceQuery);
  const filteredSourceRecords = sortScientSourceRecords(
    filterScientSourceSearchIndex(
      sourceSearchIndex,
      listQuery,
      organize.filter,
      organize.organization,
    ).filter(
      (record) =>
        matchesReadingFilter(record, readingFilter) &&
        (!packageSources || packageSources.has(record.sourceId)),
    ),
    sourceSort,
  );
  // oxlint-disable-next-line react/purity -- Last added's headings read the clock whenever the list is derived; one that lags past midnight until the next render is harmless
  const sourceSections = scientSourceSections(filteredSourceRecords, sourceSort, Date.now(), m);
  const listFilterActive =
    directIds !== null ||
    packageSources !== null ||
    organize.filterActive ||
    (scopes ? organize.readingFilterActive : false);
  const selectScope = (scope: "project" | "library") => {
    setPackageSources(null);
    organize.clearFilter();
    organize.clearSelection();
    void sources.selectScope(scope);
  };
  // The whole-Library request shows the list, over any source, review or duplicate view left open.
  // Selecting reloads the list, which also picks up a folder set up just before the request. A
  // project server ignores the scope and keeps listing its project.
  const showWholeLibrary = useStableCallback(() => {
    setSelectedSourceId(null);
    setEditingSource(false);
    setHistorySourceId(null);
    setShowingReviews(false);
    setShowingDuplicates(null);
    selectScope("library");
  });
  useLibrarySourceRequest(
    scopeThreadRef(props.environmentId, props.threadId),
    props.root,
    sources.overview !== null,
    setSelectedSourceId,
    showWholeLibrary,
  );
  // Stable: Activity items built during render hold it, and it reads the panel's refs.
  const showPackageSources = useStableCallback(
    (sourceIds: ReadonlyArray<string>, label?: string) => {
      if (!panelMounted.current || panelContextRef.current !== panelContext) return;
      setShownSourcesLabel(label ?? gt`Papers kept after Undo`);
      setSelectedSourceId(null);
      setShowingReviews(false);
      setShowingDuplicates(null);
      setActivityOpen(false);
      organize.clearFilter();
      organize.clearSelection();
      setPackageSources(new Set(sourceIds));
      void sources.selectScope("library");
    },
  );
  const dismissNoticeChanges = () =>
    void organizeScientSources(props.environmentId, {
      root: props.root,
      change: { action: "dismiss-notice-changes" },
    })
      .then(() => sources.refreshOverview())
      .catch((cause: unknown) => {
        toastManager.add({
          type: "error",
          title: gt`The line was not dismissed`,
          description: sourcesErrorMessage(cause, m),
        });
      });
  const selectedSummary = selectedSourceId
    ? (sources.overview?.records.find((record) => record.sourceId === selectedSourceId) ?? null)
    : null;
  const currentRecord = selectedSourceId ? shownSourceRecord(sources, selectedSourceId) : null;
  // An open page stays while its newer detail loads, so a change elsewhere never closes an edit.
  const selectedRecord =
    currentRecord ?? (selectedSourceId ? heldSourceRecord(sources, selectedSourceId) : null);

  if (selectedSourceId && !selectedRecord && !selectedSummary) setSelectedSourceId(null);
  const loadSource = useStableCallback(sources.loadSource);
  const isLibraryMode = sources.overview?.scopes !== undefined;
  const selectedDetailKey =
    selectedSourceId && selectedSummary
      ? `${selectedSourceId}\0${selectedSummary.revision}\0${selectedSummary.pinned ?? ""}\0${selectedSummary.projectNote ?? ""}`
      : null;
  const needsProjectLoad =
    !isLibraryMode && selectedSourceId !== null && selectedSummary !== null && !currentRecord;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads or revalidates the selected source record from the server
  useEffect(() => {
    if (!selectedSourceId || !selectedDetailKey) return;
    if (!isLibraryMode && !needsProjectLoad) return;
    void loadSource(selectedSourceId).catch(() => undefined);
  }, [selectedSourceId, selectedDetailKey, isLibraryMode, needsProjectLoad, loadSource]);
  const zoteroCollectionChoices = zoteroCollectionLabels(sources.zoteroCollections);
  const selectedZoteroCollectionKey =
    sources.zoteroScope.kind === "collection" ? sources.zoteroScope.collectionKey : null;
  const selectedZoteroCollection = selectedZoteroCollectionKey
    ? sources.zoteroCollections.find((collection) => collection.key === selectedZoteroCollectionKey)
    : null;
  const zoteroLibraryName =
    sources.zoteroGroups.find((group) => group.groupId === sources.zoteroGroupId)?.name ??
    "My Library";

  const libraryActions = useLibraryProjectActions({
    environmentId: props.environmentId,
    root: props.root,
    refreshOverview: sources.refreshOverview,
    applyReadingState: sources.applyReadingState,
  });
  const { addToProject, removeFromProject, setReadingState } = libraryActions;
  // Stable: the result's actions, built during render, hold it, and it reads the panel's refs.
  const revealImportedSource = useStableCallback(
    (
      work: Promise<ScientSourcesImportOutcome | null>,
      options: {
        readonly intake: ImportIntake;
        /** Opens the one source an import brought. */
        readonly reveal?: boolean;
        readonly referenceFile?: () => ReferenceFileImport | null;
      },
    ) => {
      const requestedContext = panelContext;
      const request = ++importRevealRequest.current;
      const resultId = result.begin();
      const target: ImportTarget = scopes
        ? scopes.listed === "library"
          ? "library"
          : "project"
        : "project-folder";
      void work.then((outcome) => {
        if (!panelMounted.current || panelContextRef.current !== requestedContext) return;
        const referenceFile = options.referenceFile?.() ?? null;
        const receipt = { resultId, outcome, referenceFile, target, intake: options.intake };
        // A later start owns the slot; this import's receipt is then not shown. The panel
        // reads the receipt again at render, with its actions.
        const content = importResultContent(
          {
            operation: outcome?.operation ?? null,
            outcome,
            referenceFile: referenceFile
              ? { name: referenceFile.file.name, report: referenceFile.report }
              : null,
            target,
            intake: options.intake,
          },
          m,
        );
        if ((outcome || referenceFile) && result.settle(resultId, content)) {
          setImportReceipt(receipt);
        }
        if (!outcome || importRevealRequest.current !== request) return;
        if (canPin && scopes && importedSourceIds(outcome).length) {
          const ids = importedSourceIds(outcome);
          toastManager.add({
            type: "success",
            title: gt`Import complete`,
            actionProps: {
              children: gt`Add to other libraries…`,
              onClick: () => {
                if (panelContextRef.current === requestedContext) {
                  setSelectedSourceId(null);
                  setFiling(ids);
                  setNavigator(true);
                }
              },
            },
          });
        }
        setRecentlyAddedSourceIds(rememberRecentSourceAdds(libraryKey, importedSourceIds(outcome)));
        const sourceId = options.reveal ? importedSourceIdToReveal(outcome) : null;
        if (sourceId) {
          setEditingSource(false);
          setSelectedSourceId(sourceId);
        }
      });
    },
  );
  useLibraryFileImport(props.root, sources.overview !== null, (files) =>
    revealImportedSource(sources.uploadLocalFiles(files), {
      intake: "local-pdf",
      reveal: files.length === 1,
    }),
  );

  const importReferenceFile = (file: File) => {
    setSelectedSourceId(null);
    let report: ScientSourcesFileImportResult["report"] | null = null;
    revealImportedSource(
      sources.importReferenceFile(file).then((imported) => {
        report = imported?.report ?? null;
        return imported?.outcome ?? null;
      }),
      { intake: "file", referenceFile: () => (report ? { file, report } : null) },
    );
  };

  /** A finished import's result, read at render so its actions see the import as it is now. */
  const importReceiptContent = (receipt: ImportReceipt): SourcesResultContent => {
    const { outcome, referenceFile } = receipt;
    const operation =
      outcome?.operation && sources.operation?.operationId === outcome.operation.operationId
        ? sources.operation
        : (outcome?.operation ?? null);
    const fileRest = referenceFile && canChange ? referenceFile.report.remaining : 0;
    const zoteroRest = receipt.intake === "zotero" && canChange ? sources.zoteroRunRemaining : 0;
    return importResultContent(
      {
        operation,
        outcome,
        referenceFile: referenceFile
          ? { name: referenceFile.file.name, report: referenceFile.report }
          : null,
        target: receipt.target,
        intake: receipt.intake,
        sourceTitle: (sourceId) =>
          sources.overview?.records.find((record) => record.sourceId === sourceId)?.title ?? null,
        detailsMissing: (sourceId) => (diagnosticsBySourceId.get(sourceId)?.length ?? 0) > 0,
        hasOtherVersion: (sourceId) => {
          const records = sources.overview?.records ?? [];
          const imported = records.find((record) => record.sourceId === sourceId);
          return (
            imported !== undefined &&
            records.some(
              (record) =>
                record.sourceId !== sourceId && scientSourcesMayBeVersions(imported, record),
            )
          );
        },
        ...(referenceFile && fileRest > 0
          ? { rest: { count: fileRest, onImport: () => importReferenceFile(referenceFile.file) } }
          : zoteroRest > 0
            ? {
                rest: {
                  count: zoteroRest,
                  onImport: () =>
                    revealImportedSource(sources.importZoteroRest(), { intake: "zotero" }),
                },
              }
            : {}),
        ...(canChange ? { onRetryFailed: () => void sources.retryFailedImport() } : {}),
        ...(canPin
          ? {
              onAddToProject: (sourceIds: ReadonlyArray<string>) =>
                void addToProject(sourceIds.map((sourceId) => ({ sourceId }))).then(result.dismiss),
            }
          : {}),
        ...(scopes ? { onShowSources: showPackageSources } : {}),
        onViewSource: (sourceId) => {
          setEditingSource(false);
          setSelectedSourceId(sourceId);
        },
      },
      m,
    );
  };
  // A source this project keeps from its own details: link it to a Library copy, or keep it apart.
  const linkToCopy = async (projectSourceId: string, librarySourceId: string) => {
    const result = await organize.organize(
      { action: "link-pin", sourceId: projectSourceId, librarySourceId },
      m(LIBRARY_LABELS.linkFailed),
    );
    if (result?.outcome !== "linked") return;
    setSelectedSourceId(librarySourceId);
    toastManager.add({
      type: "success",
      title: m(LIBRARY_LABELS.linked),
      description: m(LIBRARY_LABELS.linkedHelp),
      actionProps: {
        children: gt({ context: "verb, button that undoes a change" })`Undo`,
        onClick: organize.whenFree(() => {
          void organize
            .organize(
              { action: "unlink-pin", sourceId: projectSourceId },
              m(LIBRARY_LABELS.linkFailed),
            )
            .then((undone) => {
              if (undone?.outcome === "unlinked") setSelectedSourceId(projectSourceId);
            });
        }),
      },
    });
  };
  const keepSeparate = async (record: ScientSourceDetailResult, separate: boolean) => {
    const result = await organize.organize(
      { action: separate ? "keep-pin-separate" : "clear-pin-separate", sourceId: record.sourceId },
      m(LIBRARY_LABELS.separateFailed),
    );
    if (!result || !record.libraryMatch) return;
    sources.acceptSourceRecord({
      ...record,
      libraryMatch: { ...record.libraryMatch, keptSeparate: separate },
    });
  };
  // A merged-away source has left the Library, so it leaves the selection too.
  const leaveSelection = useStableCallback((sourceId: string) => {
    if (organize.selection.has(sourceId)) {
      organize.setSelection([...organize.selection].filter((selected) => selected !== sourceId));
    }
  });

  const moveToTrash = async (record: {
    readonly sourceId: string;
    readonly revision: number;
    readonly title: string | null;
  }) => {
    const result = await sources.removeSource(record.sourceId, record.revision);
    if (result.outcome === "stale") {
      throw new Error(
        gt`This source changed after you opened it. Review the latest version, then try again.`,
      );
    }
    if (selectedSourceId === record.sourceId) {
      setEditingSource(false);
      setSelectedSourceId(null);
    }
    if (result.outcome === "removed") {
      announceSourceMovedToTrash({
        environmentId: props.environmentId,
        root: props.root,
        sourceId: record.sourceId,
        title: record.title,
        ...(result.alsoPinnedIn ? { alsoPinnedIn: result.alsoPinnedIn } : {}),
        onRestored: sources.refreshOverview,
        m,
      });
    }
  };

  const showSourceContextMenuAt = (
    record: SourceRecord,
    anchorPoint: { readonly x: number; readonly y: number },
    group?: typeof active,
  ) =>
    void showSourceRowMenu({
      record,
      anchorPoint,
      listed: group && group.root !== target.root ? undefined : scopes?.listed,
      ...(canPin && scopes && !record.fromSnapshot
        ? {
            onFile: () => {
              setFiling(
                organize.selection.has(record.sourceId)
                  ? [...organize.selection]
                  : [record.sourceId],
              );
              setNavigator(true);
            },
          }
        : {}),
      selected: organize.selection.has(record.sourceId),
      busy: sources.busy,
      canChange,
      canSetReading,
      canChangeProject: canPin,
      isCurrent: () => panelMounted.current && panelContextRef.current === panelContext,
      onView: () => {
        if (group)
          return choose({ ...libraryTarget(libraries, group, target), source: record.sourceId });
        setEditingSource(false);
        openSourceDetails(record.sourceId);
      },
      onEdit: () => {
        openSourceDetails(record.sourceId);
        setEditingSource(true);
      },
      onOpenPdf: props.onOpenPdf,
      onToggleSelected: () => organize.toggleSelected(record.sourceId),
      onSetReadingStatus: (readingStatus) =>
        void setReadingState([record.sourceId], { readingStatus }, false),
      onAddToProject: () => void addToProject([record]),
      onRemoveFromProject: () => void removeFromProject([record]),
      onMoveToTrash: () =>
        void moveToTrash(record).catch((cause: unknown) => {
          toastManager.add({
            type: "error",
            title: gt`Source could not be moved to Trash`,
            description: sourcesErrorMessage(cause, m),
          });
        }),
    });
  const sourceRow: SourceRowContext = {
    ...(canPin && scopes
      ? {
          drag: (id: string) =>
            setDrag(organize.selection.has(id) ? [...organize.selection] : [id]),
          stopDrag: () => setDrag([]),
        }
      : {}),
    membership: (id) => {
      const names = membership.get(id);
      return names?.length
        ? " · " + names.slice(0, 2).join(", ") + (names.length > 2 ? " +" + (names.length - 2) : "")
        : "";
    },
    environmentId: props.environmentId,
    root: props.root,
    listed: scopes?.listed,
    selection: organize.selection,
    recentlyAddedSourceIds,
    onToggleSelected: organize.toggleSelected,
    onOpenDetails: (sourceId: string) => {
      setViewAnchor(sourceId);
      openSourceDetails(sourceId);
    },
    onOpenPdf: props.onOpenPdf,
    onShowMenu: showSourceContextMenuAt,
    ...(canSetReading
      ? {
          onToggleStar: (record: SourceRecord) =>
            setReadingState([record.sourceId], { starred: record.starred !== true }, false),
        }
      : {}),
  };

  const paperQueueActivity: SourcesActivityItem | null =
    paperQueue &&
    (paperQueue.waiting > 0 || paperQueue.requests.length > 0 || paperQueue.failed > 0)
      ? {
          key: "paper-queue",
          tone:
            paperQueue.requests.length > 0
              ? "decision"
              : paperQueue.waiting > 0
                ? "running"
                : "advisory",
          label:
            paperQueue.requests.length > 0
              ? gt`Paper downloads`
              : paperQueue.waiting > 0
                ? gt`${plural({ count: paperQueue.waiting }, { one: part`Getting ${{ count: paperQueue.waiting }} paper`, other: part`Getting ${{ count: paperQueue.waiting }} papers` })}`
                : gt`Some papers could not be reached`,
          body: (
            <PaperQueueBand
              environmentId={props.environmentId}
              root={target.owner}
              threadId={props.threadId}
            />
          ),
        }
      : null;
  const activity = selectSourcesActivity([
    ...sourcesStateActivity(
      {
        importPreparation: sources.importPreparation,
        operation: sources.operation,
        ...(sources.operation
          ? {
              operationBody: (
                <RunningImportBody
                  operation={sources.operation}
                  cancelling={sources.cancelling}
                  onCancel={() => void sources.cancelImport()}
                />
              ),
            }
          : {}),
        error: sources.error,
        onDismissError: sources.clearError,
        overviewError: sources.overview ? sources.overviewError : null,
        onRetryOverview: () => void sources.reloadOverview(),
      },
      m,
    ),
    paperQueueActivity,
    ...libraryBackupActivity(backup, m),
    libraryMoveActivity(
      move,
      scopes
        ? () => {
            setActivityOpen(false);
            setShowingDuplicates("merged");
          }
        : undefined,
      m,
    ),
    sources.overview &&
      libraryNoticeChangesActivity(
        {
          changes: sources.overview.noticeChanges ?? [],
          onShow: (sourceIds) => showPackageSources(sourceIds, m(NOTICE_CHANGES_SHOWN)),
          onDismiss: canChange ? dismissNoticeChanges : undefined,
        },
        m,
      ),
    sources.overview && sourceStoreActivity(sources.overview.unreadableRecords ?? []),
    bibliography.status &&
      managedBibliographyActivity(
        {
          files: bibliography.status.files,
          replacing: bibliography.replacing || !bibliography.canChange,
          onResolve: (name, action) => void bibliography.resolve(name, action),
        },
        m,
      ),
  ]);
  const shownResult =
    result.result && importReceipt?.resultId === result.result.operationId
      ? { ...importReceiptContent(importReceipt), operationId: result.result.operationId }
      : result.result;
  const activityButton = (
    <SourcesActivityButton
      activity={activity}
      result={shownResult}
      open={activityOpen}
      onOpenChange={setActivityOpen}
      onDismissResult={result.dismiss}
    />
  );
  const resultSlot = (
    <SourcesResultSlot
      result={shownResult}
      onDetails={() => setActivityOpen(true)}
      onDismiss={result.dismiss}
    />
  );
  // Pages other than the list keep their own header: Activity and the result sit above it. The
  // wrapper always renders, so the page keeps its state when Activity comes and goes. A paper's own
  // page leaves the result, whose actions act on the whole import, to Activity.
  const withActivity = (view: ReactNode, options: { readonly paper?: boolean } = {}) => (
    <div className="flex min-h-0 flex-1 flex-col">
      {activity.count > 0 || (shownResult && !options.paper) || activityOpen ? (
        <div className="shrink-0 border-b border-border">
          <div className={`${SOURCES_COLUMN} flex items-center gap-2 px-3 py-1.5`}>
            <div className="min-w-0 flex-1">{options.paper ? null : resultSlot}</div>
            {activityButton}
          </div>
        </div>
      ) : null}
      {view}
    </div>
  );

  const backToProject =
    target.root !== original.root ? (
      <Button
        variant="ghost"
        size="xs"
        onClick={() =>
          choose({ root: original.root, owner: original.root, title: original.projectTitle })
        }
      >
        <T>Back to project library</T>
      </Button>
    ) : null;
  if (sources.overview === null) {
    if (sources.overviewError) {
      return (
        <CenteredState
          icon={<AlertCircle />}
          title={gt`The Library could not be loaded`}
          description={sources.overviewError}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {backToProject}
              <Button
                variant="outline"
                disabled={sources.overviewLoading}
                onClick={() => void sources.reloadOverview()}
              >
                <RefreshCw />
                <T>Try again</T>
              </Button>
            </div>
          }
        />
      );
    }
    return (
      <CenteredState
        icon={<LoaderCircle className="animate-spin" />}
        title={gt`Loading sources…`}
      />
    );
  }

  if (sources.overview.projectState !== "initialized") {
    const conflicting = sources.overview.projectState === "conflicting";
    return (
      <CenteredState
        icon={conflicting ? <AlertCircle /> : <Library />}
        title={
          conflicting ? gt`Scient project setup needs attention` : gt`Set up this Scient project`
        }
        description={
          conflicting
            ? (sources.overview.issues[0]?.message ?? gt`Scient will not change conflicting files.`)
            : (setupError ??
              gt`Use Project package to carry this project’s sources, PDFs and highlights.`)
        }
        action={
          backToProject ??
          (conflicting ? null : (
            <Button
              disabled={settingUpProject}
              onClick={() => {
                const prepared = readPreparedConnection(props.environmentId);
                if (!prepared) {
                  setSetupError(gt`This environment is not connected.`);
                  return;
                }
                setSetupError(null);
                setSettingUpProject(true);
                void initializeScientProjectForOpening({
                  prepared,
                  root: props.root,
                  title: props.projectTitle,
                })
                  .then(() => sources.refreshOverview())
                  .catch((cause: unknown) => {
                    setSetupError(
                      cause instanceof Error ? cause.message : gt`Scient project setup failed.`,
                    );
                  })
                  .finally(() => setSettingUpProject(false));
              }}
            >
              {settingUpProject ? <LoaderCircle className="animate-spin" /> : null}
              <T>Set up Scient project</T>
            </Button>
          ))
        }
      />
    );
  }

  if (sources.preflight) {
    return withActivity(
      <ImportReview
        key={sources.preflight.items.map((item) => item.candidate.sourceKey).join("\0")}
        preflight={sources.preflight}
        adapter={sources.preflightAdapter ?? "zotero"}
        busy={sources.busy}
        readOnly={!canChange}
        error={sources.error}
        onDismissError={sources.clearError}
        onBack={sources.resetImport}
        onImport={(itemKeys, possibleMetadataMatchOverrides) =>
          revealImportedSource(sources.runImport(itemKeys, possibleMetadataMatchOverrides), {
            intake: sources.preflightAdapter === "local-files" ? "local-pdf" : "zotero",
            reveal: true,
          })
        }
      />,
    );
  }

  if (sources.library) {
    return withActivity(
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border p-3">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={sources.closeLibrary}
            aria-label={gt`Go back`}
          >
            <ChevronLeft />
          </Button>
          <div className="flex min-w-0 items-center gap-2">
            <ZoteroMark />
            <div className="truncate text-sm font-medium">
              <T>Import from Zotero</T>
            </div>
          </div>
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="xs" className="max-w-48">
                  {sources.zoteroScope.kind === "collection" ? (
                    <Folder />
                  ) : sources.zoteroGroupId ? (
                    <Users />
                  ) : (
                    <Library />
                  )}
                  <span className="truncate">
                    {selectedZoteroCollection?.name ?? zoteroLibraryName}
                  </span>
                </Button>
              }
            />
            <MenuPopup align="start" side="bottom" className="max-h-80 min-w-56 overflow-y-auto">
              {sources.zoteroMyLibrary ? (
                <MenuItem
                  onClick={() => {
                    setQuery("");
                    setSelectedKeys(new Set());
                    void (sources.zoteroGroupId
                      ? sources.selectZoteroLibrary(null)
                      : sources.selectZoteroScope({ kind: "library" }));
                  }}
                >
                  <Library />
                  <T>My Library</T>
                </MenuItem>
              ) : null}
              {sources.zoteroGroups.map((group) => (
                <MenuItem
                  key={group.groupId}
                  title={group.name}
                  onClick={() => {
                    setQuery("");
                    setSelectedKeys(new Set());
                    void (sources.zoteroGroupId === group.groupId
                      ? sources.selectZoteroScope({ kind: "library" })
                      : sources.selectZoteroLibrary(group.groupId));
                  }}
                >
                  <Users />
                  <span className="min-w-0 truncate">{group.name}</span>
                </MenuItem>
              ))}
              {sources.zoteroGroups.length > 0 && zoteroCollectionChoices.length > 0 ? (
                <MenuSeparator />
              ) : null}
              {zoteroCollectionChoices.map((collection) => (
                <MenuItem
                  key={collection.key}
                  title={collection.label}
                  onClick={() => {
                    setQuery("");
                    setSelectedKeys(new Set());
                    void sources.selectZoteroScope({
                      kind: "collection",
                      collectionKey: collection.key,
                      includeSubcollections: true,
                    });
                  }}
                >
                  <Folder />
                  <span className="min-w-0 truncate">{collection.label}</span>
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <form
            className="min-w-[12rem] max-w-[24rem] flex-[1_1_14rem]"
            onSubmit={(event) => {
              event.preventDefault();
              void sources.searchZotero(query);
            }}
          >
            <div className="flex h-8 min-w-0 cursor-text items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-within:bg-accent focus-within:text-accent-foreground">
              <Search className="size-4 shrink-0 text-muted-foreground/80" aria-hidden="true" />
              <Input
                nativeInput
                unstyled
                type="search"
                aria-label={gt`Search Zotero library`}
                placeholder={gt`Search title, creator, or year`}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                size="inline"
                className="min-w-0 flex-1"
              />
              {query ? (
                <Button
                  type="button"
                  size="icon-micro"
                  variant="ghost-muted"
                  className="shrink-0"
                  aria-label={gt`Clear Zotero search`}
                  onClick={() => {
                    setQuery("");
                    void sources.searchZotero("");
                  }}
                >
                  <X />
                </Button>
              ) : null}
            </div>
          </form>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!canChange || sources.busy || !sources.zoteroScopeTotal}
                  onClick={() =>
                    revealImportedSource(sources.importZoteroScope(), {
                      intake: "zotero",
                      reveal: true,
                    })
                  }
                >
                  <Download />
                  {sources.zoteroScope.kind === "collection"
                    ? gt`Import collection`
                    : gt`Import all`}
                </Button>
              }
            />
            <TooltipPopup side="bottom">
              {sources.zoteroScope.kind === "collection"
                ? gt`Import ${{ total: sources.zoteroScopeTotal ?? 0 }} references in this collection`
                : gt`Import all ${{ total: sources.zoteroScopeTotal ?? 0 }} references in ${{ zoteroLibraryName }}`}
            </TooltipPopup>
          </Tooltip>
        </div>
        {sources.error ? (
          <div className="shrink-0 border-b border-destructive/20 bg-destructive/5">
            <div
              className={`${SOURCES_COLUMN} flex items-center justify-between gap-3 px-3 py-2 text-xs text-destructive`}
            >
              <span className="min-w-0 break-words">{sources.error}</span>
              {sources.retryError ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={sources.busy}
                  onClick={() => void sources.retryError?.()}
                >
                  <T>Try again</T>
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {selectedKeys.size > 0 ? (
          <div className="shrink-0 border-b border-border bg-muted/30">
            <div className={`${SOURCES_COLUMN} flex items-center justify-between gap-3 px-3 py-2`}>
              <span className="text-xs text-muted-foreground">
                {gt`${plural({ count: selectedKeys.size }, { one: part`${{ count: selectedKeys.size }} reference selected`, other: part`${{ count: selectedKeys.size }} references selected` })}`}
              </span>
              <Button
                size="xs"
                variant="ghost"
                disabled={!canChange || sources.busy}
                onClick={() =>
                  revealImportedSource(sources.previewImport([...selectedKeys]), {
                    intake: "zotero",
                    reveal: true,
                  })
                }
              >
                <Download />
                {selectedKeys.size === 1
                  ? gt({ context: "verb, button" })`Import`
                  : gt`Import ${{ size: selectedKeys.size }}`}
              </Button>
            </div>
          </div>
        ) : null}
        <ScrollArea className="min-h-0 flex-1">
          <div className={`${SOURCES_COLUMN} divide-y divide-border`}>
            {sources.library.items.map((item) => {
              const key = item.sourceKey;
              const checked = selectedKeys.has(key);
              const creator = item.creators[0];
              return (
                <label
                  key={key}
                  className={`flex cursor-pointer items-start gap-3 px-3 py-3 transition-colors hover:bg-accent/40 ${checked ? "bg-accent/35" : ""}`}
                >
                  <Checkbox
                    checked={checked}
                    className="size-4"
                    onCheckedChange={() => toggleSelected(key)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">
                      {item.title ?? gt`Untitled source`}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {creator?.familyName ?? creator?.literalName ?? gt`Unknown creator`}
                      {item.issuedYear ? ` · ${item.issuedYear}` : ""}
                      {item.pdfAvailable ? gt` · PDF` : ""}
                    </span>
                  </span>
                </label>
              );
            })}
            {sources.library.items.length === 0 && sources.busy ? (
              <div className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                <T>Loading Zotero…</T>
              </div>
            ) : sources.library.items.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                {query.trim()
                  ? gt`No matching Zotero references were found.`
                  : sources.library.total === 0
                    ? gt`Your Zotero library is empty. Add references in Zotero, then refresh.`
                    : gt`No importable references were found in this part of your Zotero library.`}
              </div>
            ) : null}
            {sources.library.hasMore ? (
              <div className="flex justify-center p-3">
                <Button
                  variant="outline"
                  disabled={sources.busy}
                  onClick={() => void sources.searchZotero(query, sources.library?.nextStart ?? 0)}
                >
                  {sources.busy ? <LoaderCircle className="animate-spin" /> : null}
                  <T>Load more</T>
                </Button>
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>,
    );
  }

  if (sources.zoteroStatus && sources.zoteroStatus.state !== "ready") {
    const status = sources.zoteroStatus;
    const connectionMessage =
      status.connection === "web"
        ? status.message
        : status.state === "unreachable"
          ? "Open Zotero on this computer to continue."
          : status.state === "access-disabled"
            ? "Allow local Zotero access to continue."
            : status.state === "incompatible"
              ? "This Zotero version is not supported."
              : "Scient could not verify Zotero.";
    return withActivity(
      <div className="flex min-h-0 flex-1 flex-col">
        <PanelHeader
          title={
            <span className="flex min-w-0 items-center gap-2">
              <ZoteroMark />
              <span className="truncate">
                <T>Import from Zotero</T>
              </span>
            </span>
          }
          onBack={sources.closeZoteroStatus}
        />
        <div className="scrollbar-gutter-both flex min-h-0 flex-1 items-start justify-center overflow-y-auto px-6 pt-[clamp(2rem,7vh,4.5rem)] pb-6">
          <div className="w-full max-w-md">
            <p className="text-base leading-relaxed text-foreground">{connectionMessage}</p>
            <div className="mt-6 flex w-44 flex-col items-stretch gap-1">
              <Button
                size="sm"
                variant="ghost-muted"
                className="w-full justify-start"
                disabled={sources.checkingZotero}
                aria-busy={sources.checkingZotero}
                onClick={() => void sources.openZoteroLibrary(true)}
              >
                {sources.checkingZotero ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
                <T>Check again</T>
              </Button>
              {status.state === "unreachable" ? (
                <Button
                  size="sm"
                  variant="ghost-muted"
                  className="w-full justify-start"
                  onClick={() =>
                    void readLocalApi()?.shell.openExternal("https://www.zotero.org/download/")
                  }
                >
                  <ExternalLink />
                  <T>Download Zotero</T>
                </Button>
              ) : null}
              <Popover>
                <PopoverTrigger
                  render={
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost-muted"
                      className="w-full justify-start"
                    >
                      <BookOpen />
                      <T>How to connect</T>
                    </Button>
                  }
                />
                <PopoverPopup
                  side="bottom"
                  align="end"
                  className="w-[min(20rem,calc(100vw-1.5rem))] [--popup-width:min(20rem,calc(100vw-1.5rem))]"
                >
                  <div className="grid gap-2 text-xs leading-relaxed">
                    <p className="text-sm font-medium text-foreground">
                      <T>Connect Zotero</T>
                    </p>
                    <ol className="list-decimal space-y-1 ps-4 text-muted-foreground">
                      <li>
                        <T>Open Zotero on this computer.</T>
                      </li>
                      <li>
                        <T>
                          In Zotero, open Settings → Advanced and enable “Allow other applications
                          on this computer to communicate with Zotero.”
                        </T>
                      </li>
                      <li>
                        <T>Return here and choose Check again.</T>
                      </li>
                    </ol>
                    <p className="text-muted-foreground">
                      <T>Or add a Zotero API key in Accounts.</T>
                    </p>
                  </div>
                </PopoverPopup>
              </Popover>
            </div>
            <div
              className="mt-5 min-h-4 text-xs text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              {sources.zoteroCheckFeedback}
            </div>
          </div>
        </div>
      </div>,
    );
  }

  if (selectedRecord) {
    if (editingSource) {
      return withActivity(
        <SourceEditor
          key={selectedRecord.sourceId}
          environmentId={props.environmentId}
          root={props.root}
          record={selectedRecord}
          onCancel={() => setEditingSource(false)}
          onRefreshed={sources.acceptSourceRecord}
          onSaved={(record) => {
            sources.acceptSourceRecord(record);
            setEditingSource(false);
            void sources.reloadOverview();
          }}
        />,
        { paper: true },
      );
    }
    return withActivity(
      <>
        <SourcesNameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
        {/* Each view that can remove a source this Library lacks mounts its question. */}
        <SnapshotRemovalDialog actions={libraryActions} />
        {libraries.length > 1 && (
          <div className="flex items-center gap-1 overflow-x-auto px-3 py-1">
            <LibraryNavigator key={panelContext} config={nav} />
            {libraries
              .filter((n) => n.root !== props.root && n.sourceIds.includes(selectedRecord.sourceId))
              .map((n) => (
                <Button
                  key={n.id}
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    choose({
                      ...libraryTarget(libraries, n, target),
                      source: selectedRecord.sourceId,
                    })
                  }
                >
                  {n.name}
                </Button>
              ))}
          </div>
        )}
        <SourceDetails
          key={selectedRecord.sourceId}
          record={selectedRecord}
          readOnly={!canChange}
          {...(scopes
            ? {
                library: {
                  canSavePersonalNote,
                  onSavePersonalNote: async (note, expectedRevision, context) => {
                    const result = await updateScientSourcePersonalNote(props.environmentId, {
                      root: props.root,
                      sourceId: selectedRecord.sourceId,
                      expectedRevision,
                      note,
                      ...sourceNoteSaveCheck(context),
                    });
                    if (panelMounted.current && panelContextRef.current === panelContext) {
                      sources.acceptSourceRecord(result.record);
                    }
                    return result;
                  },
                  // Another key's note is shown beside the cached detail, never cached as it.
                  onLoadKeyNote: (citationKey: string) =>
                    readScientSource(props.environmentId, {
                      root: props.root,
                      sourceId: selectedRecord.sourceId,
                      citationKey,
                    }),
                  onSaveKeyNote: (citationKey, note, expectedRevision, context) =>
                    updateScientSourceNote(props.environmentId, {
                      root: props.root,
                      sourceId: selectedRecord.sourceId,
                      expectedRevision,
                      note,
                      ...sourceNoteSaveCheck(context),
                      citationKey,
                    }),
                  ...(canSetReading
                    ? {
                        onSetReadingState: (change: ReadingStateChange) =>
                          setReadingState([selectedRecord.sourceId], change, false),
                      }
                    : {}),
                  ...(canPin
                    ? {
                        onAddToProject: () => addToProject([selectedRecord]),
                        onRemoveFromProject: () => removeFromProject([selectedRecord]),
                      }
                    : {}),
                  ...(canChangeProject
                    ? {
                        onLinkToCopy: (librarySourceId: string) =>
                          linkToCopy(selectedRecord.sourceId, librarySourceId),
                        onKeepSeparate: (separate: boolean) =>
                          keepSeparate(selectedRecord, separate),
                      }
                    : {}),
                },
              }
            : {})}
          citationProject={{ environmentId: props.environmentId, root: props.root }}
          diagnostics={diagnosticsBySourceId.get(selectedRecord.sourceId) ?? []}
          filing={
            <SourceFiling
              organize={organize}
              sourceId={selectedRecord.sourceId}
              tags={selectedRecord.tags}
              records={sources.overview.records}
              onRequestName={setNameRequest}
              onShowTag={(tag) => {
                setEditingSource(false);
                setSelectedSourceId(null);
                organize.showTag(tag);
              }}
              onShowCollection={(collectionId) => {
                setEditingSource(false);
                setSelectedSourceId(null);
                organize.showCollection(collectionId);
              }}
            />
          }
          categories={selectedSummary?.categories}
          onShowCategory={(category) => {
            setEditingSource(false);
            setSelectedSourceId(null);
            organize.showOnly(category);
          }}
          onBack={() => {
            setEditingSource(false);
            setSelectedSourceId(null);
          }}
          onEdit={() => setEditingSource(true)}
          onSaveNote={(note, expectedRevision, context) =>
            sources.saveSourceNote(selectedRecord.sourceId, expectedRevision, note, context)
          }
          onRefreshMetadata={async () => {
            const result = await sources.refreshSourceMetadata(
              selectedRecord.sourceId,
              selectedRecord.revision,
            );
            if (!panelMounted.current || panelContextRef.current !== panelContext) return;
            sources.acceptSourceRecord(result.record);
            if (result.outcome === "refreshed") void sources.reloadOverview();
            const verificationFailed =
              result.outcome === "refreshed" &&
              result.changedFields.length === 0 &&
              result.record.verification?.state !== "verified";
            toastManager.add({
              type:
                !verificationFailed &&
                (result.outcome === "refreshed" || result.outcome === "unchanged")
                  ? "success"
                  : "warning",
              title: verificationFailed
                ? gt`Metadata refresh stopped`
                : result.outcome === "refreshed"
                  ? gt`Metadata refreshed`
                  : result.outcome === "unchanged"
                    ? gt`Metadata is already up to date`
                    : result.outcome === "stale"
                      ? gt`Source changed while metadata was refreshed`
                      : result.outcome === "duplicate"
                        ? gt`Metadata refresh stopped`
                        : gt`Metadata cannot be refreshed yet`,
              description: result.message ?? undefined,
            });
          }}
          onRemove={() => moveToTrash(selectedRecord)}
          onSendToZotero={(groupId) =>
            void zoteroSync.sendToZotero(selectedRecord.sourceId, groupId)
          }
          zoteroSendPdfs={{ include: zoteroSync.sendPdfs, change: zoteroSync.setSendPdfs }}
          zoteroWritableGroups={zoteroSync.writableGroups}
          onSourceActionsOpen={zoteroSync.loadWritableGroups}
          onOpenHistory={() => setHistorySourceId(selectedRecord.sourceId)}
          onGetPdf={async () => {
            const doi = selectedRecord.identifiers.find(
              (identifier) => identifier.scheme.toLowerCase() === "doi",
            )?.value;
            const result = await getPaper({
              root: target.owner,
              sourceId: selectedRecord.sourceId,
              expectedRevision: selectedRecord.revision,
              ...(doi ? { doi } : {}),
              ...(selectedRecord.url ? { url: selectedRecord.url } : {}),
            });
            if (!result.ok) return undefined;
            if (result.value.status === "attached") {
              await sources.refreshOverview();
              if (!result.value.published)
                return gt`PDF attached: an accepted manuscript or preprint`;
              const university = result.value.through;
              if (!university) return gt`PDF attached`;
              return result.value.route === "library"
                ? gt`PDF attached through ${{ university }}'s library link`
                : gt`PDF attached through ${{ university }}`;
            }
            const tab = result.value.publisherTab;
            if (tab && panelMounted.current && document.hasFocus())
              showPublisher(props.environmentId, tab.tabId, tab.site, true);
            // What it waits for has its action in the papers band above.
            return result.value.message;
          }}
          onOpenPdf={props.onOpenPdf}
          annotations={
            <SourceAnnotations
              environmentId={props.environmentId}
              root={props.root}
              record={selectedRecord}
              onOpenPdf={props.onOpenPdf}
            />
          }
          uses={
            aggregate && !directIds ? (
              branch
                .filter(({ node }) => node.sourceIds.includes(selectedRecord.sourceId))
                .map(({ node, path }) => (
                  <ProjectSourceUses
                    key={node.id}
                    environmentId={props.environmentId}
                    root={node.root}
                    libraryName={path}
                    sourceId={selectedRecord.sourceId}
                    version={libraryVersion}
                    {...fileOpenerFor(libraryTarget(libraries, node, target))}
                  />
                ))
            ) : selectedRecord.pinned === false ? undefined : (
              <ProjectSourceUses
                environmentId={props.environmentId}
                root={props.root}
                sourceId={selectedRecord.sourceId}
                version={libraryVersion}
                {...fileOpenerFor(target)}
              />
            )
          }
        />
        {historySourceId === selectedRecord.sourceId ? (
          <SourceHistoryDialog
            key={`${selectedRecord.sourceId}:${selectedRecord.revision}`}
            environmentId={props.environmentId}
            root={props.root}
            sourceId={selectedRecord.sourceId}
            revision={selectedRecord.revision}
            onClose={() => setHistorySourceId(null)}
            onReverted={(record) => {
              sources.acceptSourceRecord(record);
              void sources.reloadOverview();
            }}
          />
        ) : null}
      </>,
      { paper: true },
    );
  }

  if (showingDuplicates && scopes) {
    return withActivity(
      <LibraryDuplicatesView
        environmentId={props.environmentId}
        root={props.root}
        organize={organize}
        canChange={canChangeProject}
        initialSection={showingDuplicates}
        onBack={() => setShowingDuplicates(null)}
        onMerged={leaveSelection}
      />,
    );
  }

  if (showingReviews) {
    return withActivity(
      <SystematicReviewsView
        environmentId={props.environmentId}
        root={props.root}
        records={sources.overview.records}
        organization={organize.organization}
        selectedSourceIds={[...organize.selection]}
        sourceDetails={sources.sourceDetails}
        loadSource={sources.loadSource}
        onOpenSource={openSourceDetails}
        onBack={() => setShowingReviews(false)}
      />,
    );
  }

  /** What Add by identifier added, in the result slot of the operation its dialog began. */
  const identifiersAdded = (
    operationId: string,
    results: ReadonlyArray<ScientSourceIdentifierAddItem>,
  ) => {
    const added = results.flatMap((item) =>
      item.outcome === "imported" && item.sourceId ? [item.sourceId] : [],
    );
    if (added.length > 0) {
      setRecentlyAddedSourceIds(rememberRecentSourceAdds(libraryKey, added));
    }
    const addAction = canPin ? (
      <Button
        size="xs"
        variant="ghost"
        onClick={() =>
          void addToProject(added.map((sourceId) => ({ sourceId }))).then(result.dismiss)
        }
      >
        {m(LIBRARY_LABELS.addToProject)}
      </Button>
    ) : null;
    result.settle(
      operationId,
      identifierAddResult(
        results,
        scopes?.listed === "library" && !props.scratch
          ? {
              detail: inLibraryNotProjectLabel(added.length, m),
              ...(addAction ? { actions: addAction } : {}),
            }
          : {},
        m,
      ),
    );
    void sources.refreshOverview();
  };
  const empty = emptySourcesLabel(scopes?.listed, m);
  const fullTextFooter = (
    <SourceFullTextResults
      environmentId={props.environmentId}
      root={props.root}
      query={sourceQuery}
      metadataMatchCount={filteredSourceRecords.length}
      sourceIds={
        listFilterActive || (libraries.length > 1 && scopes?.listed === "project")
          ? filterScientSourceSearchIndex(
              sourceSearchIndex,
              "",
              organize.filter,
              organize.organization,
            )
              .filter(
                (record) =>
                  matchesReadingFilter(record, readingFilter) &&
                  (!packageSources || packageSources.has(record.sourceId)),
              )
              .map((record) => record.sourceId)
          : undefined
      }
      onOpenHit={(hit) => {
        requestSourceTextReveal(props.root, hit);
        props.onOpenPdf(hit);
      }}
    />
  );
  const viewProps = {
    records: filteredSourceRecords,
    sections: sourceSections,
    row: sourceRow,
    footer: fullTextFooter,
    anchorSourceId: viewAnchor,
    onTopSourceChange: (sourceId: string) => {
      topSourceId.current = sourceId;
    },
  };
  const nextView: SourceView = sourceView === "list" ? "cards" : "list";
  const pendingScope =
    sources.switchingScope && sources.overviewLoading ? sources.requestedScope : null;
  const viewLabel = nextView === "cards" ? gt`Show as cards` : gt`Show as a list`;

  return (
    <div
      className="relative @container/library flex min-h-0 flex-1 flex-col"
      onDragOver={(event) => {
        if (!canChange || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDragActive(true);
      }}
      onDragLeave={(event) => {
        // Leaving for a card or row inside keeps it; leaving the panel or the window clears it.
        const into = event.relatedTarget;
        if (!(into instanceof Node && event.currentTarget.contains(into))) setDragActive(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragActive(false);
        if (!canChange || !event.dataTransfer.files.length) return;
        const [dropped] = event.dataTransfer.files;
        if (event.dataTransfer.files.length === 1 && dropped && isReferenceFileName(dropped.name)) {
          importReferenceFile(dropped);
          return;
        }
        setSelectedSourceId(null);
        revealImportedSource(sources.uploadLocalFiles([...event.dataTransfer.files]), {
          intake: "local-pdf",
        });
      }}
    >
      {dragActive ? (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-md border border-dashed border-foreground/30 bg-background/85 px-3 text-center text-xs text-muted-foreground">
          <T>Drop PDFs or a reference file</T>
        </div>
      ) : null}
      <input
        ref={localFileInput}
        className="sr-only"
        type="file"
        accept="application/pdf,.pdf"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          revealImportedSource(sources.uploadLocalFiles(files), {
            intake: "local-pdf",
            reveal: files.length === 1,
          });
        }}
      />
      <input
        ref={referenceFileInput}
        className="sr-only"
        type="file"
        accept=".bib,.bibtex,.biblatex,.ris,.json,.xml,.txt"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) importReferenceFile(file);
        }}
      />
      <span
        className="pointer-events-none absolute start-3 top-8 size-px"
        aria-hidden
        ref={libraryAnchor}
      />
      {(navigator || (drag.length > 0 && !(aggregate && pref.group))) && !pinNavigator && (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) nav.stop();
          }}
        >
          <PopoverPopup
            anchor={libraryAnchor}
            align="start"
            initialFocus={drag.length ? false : undefined}
            className="w-72"
          >
            <LibraryNavigator inline config={nav} />
            <Button size="xs" variant="ghost" onClick={nav.stop}>
              <T>Close</T>
            </Button>
          </PopoverPopup>
        </Popover>
      )}
      {pinNavigator && (
        <div className="max-h-[45%] shrink-0 overflow-y-auto border-b p-2 @min-[52rem]/library:absolute @min-[52rem]/library:inset-y-0 @min-[52rem]/library:start-0 @min-[52rem]/library:w-64 @min-[52rem]/library:max-h-none @min-[52rem]/library:border-e @min-[52rem]/library:border-b-0">
          <LibraryNavigator inline key={panelContext} config={nav} />
        </div>
      )}
      <div
        className={
          pinNavigator
            ? "flex min-h-0 min-w-0 flex-1 flex-col @min-[52rem]/library:ms-64"
            : "contents"
        }
      >
        {sources.overviewError ? backToProject : null}
        {sources.overview.libraryBackend && sources.overview.issues.length > 0 ? (
          <div
            role="status"
            className="max-h-24 shrink-0 overflow-auto border-b px-3 py-2 text-xs text-muted-foreground"
          >
            {sources.overview.issues.map((issue) => (
              <p key={issue.path + issue.message}>{issue.message}</p>
            ))}
          </div>
        ) : null}
        <PanelHeader
          {...(scopes && !props.scratch
            ? {
                start:
                  libraries.length > 1 || target.owner !== original.root ? (
                    <div className="flex min-w-0 items-center gap-1">
                      <LibraryNavigator key={panelContext} config={nav} />
                      <Button
                        variant={scopes.listed === "library" ? "secondary" : "ghost"}
                        size="xs"
                        onClick={() => selectScope("library")}
                      >
                        {m(LIBRARY_LABELS.scopes.library)}
                      </Button>
                    </div>
                  ) : (
                    // Full labels first: the row wraps before they shorten, and only a panel narrower
                    // than the switch itself shortens them.
                    <ToggleGroup
                      className="max-w-full shrink-0 *:min-w-0 *:shrink *:aria-busy:cursor-progress"
                      aria-label={gt`Source scope`}
                      value={[sources.requestedScope ?? scopes.listed]}
                      onValueChange={(values) => {
                        const scope = values[0];
                        if (scope === "project" || scope === "library") selectScope(scope);
                      }}
                    >
                      <ScientTooltip content={props.projectTitle}>
                        <Toggle value="project" aria-busy={pendingScope === "project" || undefined}>
                          <span className="truncate">{m(LIBRARY_LABELS.scopes.project)}</span>
                        </Toggle>
                      </ScientTooltip>
                      <Toggle value="library" aria-busy={pendingScope === "library" || undefined}>
                        <span className="truncate">{m(LIBRARY_LABELS.scopes.library)}</span>
                      </Toggle>
                    </ToggleGroup>
                  ),
              }
            : {})}
          {...(elsewhere ? { description: libraryElsewhereLabel(elsewhere, m) } : {})}
          action={
            // Labels give way first; a row still too narrow wraps, so ⋯ is never pushed off.
            <div className="flex max-w-full flex-wrap items-center justify-end gap-1">
              {scopes && sources.overview.records.length > 0 ? <AskLibraryButton /> : null}
              {openPodcast && organize.selection.size > 0 && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    openPodcast({
                      library: (sources.overview?.records ?? [])
                        .filter((record) => organize.selection.has(record.sourceId))
                        .map((record) => ({
                          id: record.sourceId,
                          title: record.title || record.sourceId,
                        })),
                    })
                  }
                >
                  <PodcastIcon />
                  <T>Make a podcast</T>
                </Button>
              )}
              <UniversityCrest environmentId={props.environmentId} threadId={props.threadId} />
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canChange || sources.importing || sources.checkingZotero}
                      aria-label={gt`Import sources`}
                    >
                      {sources.importing || sources.checkingZotero ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <Download />
                      )}
                      <span className="@max-[28rem]:hidden">
                        <T>Import sources</T>
                      </span>
                    </Button>
                  }
                />
                <MenuPopup align="end" side="bottom" className="min-w-44">
                  <MenuItem onClick={() => localFileInput.current?.click()}>
                    <FileUp />
                    <T>Import PDF files</T>
                  </MenuItem>
                  <MenuItem onClick={() => referenceFileInput.current?.click()}>
                    <FileText />
                    <T>Import a reference file</T>
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      setSelectedSourceId(null);
                      sources.clearOperationSummary();
                      void sources.openZoteroLibrary();
                    }}
                  >
                    <ZoteroMark />
                    <T>Import from Zotero</T>
                  </MenuItem>
                  <MenuItem onClick={() => setAddingByIdentifier(result.begin())}>
                    <Hash />
                    <T>Add by identifier</T>
                  </MenuItem>
                  {scopes && canChange && !props.scratch ? (
                    <ImportPackageSubmenu
                      projectRoot={target.owner}
                      environmentId={props.environmentId}
                      root={props.root}
                      onImported={sources.refreshOverview}
                      onShowSources={showPackageSources}
                    />
                  ) : null}
                </MenuPopup>
              </Menu>
              {activityButton}
              <SourcesHeaderMenu
                hasSublibraries={libraries.length > 1}
                projectRoot={target.owner}
                {...(scopes ? { onLibraries: () => setNavigator(true) } : {})}
                environmentId={props.environmentId}
                root={props.root}
                totalCount={sources.overview?.records.length ?? 0}
                exportScope={
                  organize.selection.size > 0
                    ? { kind: "selected", sourceIds: [...organize.selection] }
                    : aggregate ||
                        scopes?.listed === "library" ||
                        listQuery.trim() ||
                        listFilterActive
                      ? {
                          kind: "shown",
                          sourceIds: filteredSourceRecords.map((record) => record.sourceId),
                        }
                      : null
                }
                trashedCount={sources.overview.trashedCount ?? 0}
                {...(sources.overview.unfinishedDeletions
                  ? { unfinishedDeletions: sources.overview.unfinishedDeletions }
                  : {})}
                onTrashChanged={sources.refreshOverview}
                missingPdfCount={canChange ? missingPdfs.length : 0}
                onGetMissingPdfs={() =>
                  void requestPapers({ root: target.owner, papers: missingPdfs })
                }
                onOpenReviews={() => setShowingReviews(true)}
                {...(scopes
                  ? {
                      onOpenDuplicates: () => setShowingDuplicates("pairs"),
                      onOpenRecentChanges: () => setShowingRecentChanges(true),
                    }
                  : {})}
                {...(scopes && canChange && pickBackupFolder
                  ? {
                      onBackUp: () =>
                        void pickBackupFolder()
                          .catch(() => null)
                          .then((folder) =>
                            folder ? backup.start(folder, result.begin()) : undefined,
                          ),
                      onRestore: () =>
                        void pickBackupFolder()
                          .catch(() => null)
                          .then((folder) =>
                            folder ? backup.restoreFrom(folder, result.begin()) : undefined,
                          ),
                      onAddFromLibrary: () =>
                        void pickBackupFolder()
                          .catch(() => null)
                          .then((folder) =>
                            folder ? backup.addFrom(folder, result.begin()) : undefined,
                          ),
                    }
                  : {})}
                onOpenSource={setSelectedSourceId}
                {...(props.onOpenFile && target.owner === original.root
                  ? { onOpenFile: props.onOpenFile }
                  : {})}
                {...(move.canMoveBack ? { onMoveBack: () => void move.moveBack() } : {})}
                canChangeProject={Boolean(scopes && canChange && !props.scratch)}
                canRecoverPreMove={Boolean(
                  scopes && canChange && !props.scratch && sources.overview.preMoveCopy,
                )}
                {...(hasZoteroSources && canChange
                  ? { onRefreshZotero: () => void zoteroSync.startRefresh() }
                  : {})}
              />
            </div>
          }
        />
        {showingRecentChanges ? (
          <RecentChangesDialog
            environmentId={props.environmentId}
            root={props.root}
            canChange={canChange}
            onUndoBulkEdit={organize.undoBulkEdit}
            onShowSources={(sourceIds) =>
              showPackageSources(sourceIds, m(RECENT_CHANGES_LABELS.importedSources))
            }
            onShowPackageSources={(sourceIds) => showPackageSources(sourceIds)}
            onChanged={sources.refreshOverview}
            onImportRest={sources.importZoteroRun}
            onAddFromLibrary={(folder) => backup.addFrom(folder, result.begin())}
            onPutBackLibrary={(folder) => backup.putBack(folder, result.begin())}
            onShowDifferences={setShowingJoinDifferences}
            onClose={() => setShowingRecentChanges(false)}
          />
        ) : null}
        {showingJoinDifferences ? (
          <JoinDifferencesDialog
            environmentId={props.environmentId}
            root={props.root}
            joinId={showingJoinDifferences}
            canChange={canChange}
            onChanged={sources.refreshOverview}
            onClose={() => setShowingJoinDifferences(null)}
          />
        ) : null}
        <ZoteroRefreshDialog
          state={zoteroSync.refresh}
          resolving={zoteroSync.resolving}
          onClose={zoteroSync.closeRefresh}
          onCheckAgain={() => void zoteroSync.startRefresh()}
          onResolve={(sourceId, field, side) =>
            void zoteroSync.resolveConflict(sourceId, field, side)
          }
        />
        {addingByIdentifier !== null ? (
          <AddByIdentifier
            environmentId={props.environmentId}
            root={props.root}
            {...(scopes?.listed === "library" ? { pin: false as const } : {})}
            onClose={() => setAddingByIdentifier(null)}
            onAdded={(results) => identifiersAdded(addingByIdentifier, results)}
            onOpenSource={(sourceId) => {
              setEditingSource(false);
              setSelectedSourceId(sourceId);
            }}
          />
        ) : null}
        <div className={`${SOURCES_COLUMN} flex shrink-0 flex-col`}>
          {scopes && packageSources ? (
            <div className="mx-3 mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{shownSourcesLabel}</span>
              <Button variant="ghost" size="xs" onClick={() => setPackageSources(null)}>
                <T>Show all</T>
              </Button>
            </div>
          ) : null}
          {shownResult ? <div className="mx-3 mt-2">{resultSlot}</div> : null}
          {sources.overview.records.length > 0 &&
          (organize.selection.size > 0 || organize.progress) ? (
            <SourcesBulkBar
              organize={organize}
              records={sources.overview.records}
              visibleSourceIds={filteredSourceRecords.map((record) => record.sourceId)}
              onRequestName={setNameRequest}
              onRemove={async (records) => {
                // A few removals at a time; the list is read again once, after the last.
                const settled = await settleInBatches(records, (record) =>
                  sources.removeSource(record.sourceId, record.revision, { refresh: false }),
                );
                const removed: string[] = [];
                let alsoElsewhere = 0;
                let changed = 0;
                const failures: unknown[] = [];
                settled.forEach((answer, index) => {
                  if (answer.status === "rejected") failures.push(answer.reason);
                  else if (answer.value.outcome !== "removed") changed += 1;
                  else {
                    removed.push(records[index]!.sourceId);
                    if (answer.value.alsoPinnedIn) alsoElsewhere += 1;
                  }
                });
                await sources.reloadOverview();
                announceSourcesMovedToTrash({
                  environmentId: props.environmentId,
                  root: props.root,
                  sourceIds: removed,
                  notRemoved: changed,
                  ...(failures.length > 0
                    ? {
                        failed: {
                          count: failures.length,
                          reason: sourcesErrorMessage(failures[0], m),
                        },
                      }
                    : {}),
                  ...(alsoElsewhere > 0 ? { alsoElsewhere } : {}),
                  onRestored: sources.refreshOverview,
                  m,
                });
              }}
              {...(scopes
                ? {
                    library: {
                      listed: scopes.listed,
                      ...(canSetReading
                        ? {
                            onSetReadingState: (
                              sourceIds: ReadonlyArray<string>,
                              change: ReadingStateChange,
                            ) => setReadingState(sourceIds, change, true),
                          }
                        : {}),
                      ...(canPin
                        ? { onAddToProject: addToProject, onRemoveFromProject: removeFromProject }
                        : {}),
                    },
                  }
                : {})}
            />
          ) : sources.overview.records.length > 0 ? (
            <CollectionSearchBar
              label={scopes?.listed === "library" ? gt`Search Library` : gt`Search project sources`}
              placeholder={gt`Search sources`}
              clearLabel={gt`Clear source search`}
              value={sourceQuery}
              onChange={setSourceQuery}
            >
              <SourcesFilterMenu
                organize={organize}
                records={sources.overview.records}
                query={sourceQuery}
                onRequestName={setNameRequest}
                {...(sources.overview.scopes
                  ? {
                      scopes: sources.overview.scopes,
                    }
                  : {})}
              />
              <Select
                value={sourceSort}
                items={sourceSortItems}
                onValueChange={(value) => {
                  if (SCIENT_SOURCE_SORT_OPTIONS.some((option) => option.value === value)) {
                    setSourceSort(value as ScientSourceSort);
                  }
                }}
              >
                <SelectTrigger
                  size="compact"
                  variant="ghost"
                  className="w-auto shrink-0 cursor-pointer"
                  aria-label={gt`Sort sources`}
                >
                  <ArrowDownUp className="size-3.5" aria-hidden="true" />
                  <SelectValue className="max-w-20 @max-[20rem]:hidden" />
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {sourceSortItems.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <ScientTooltip content={viewLabel}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0"
                  aria-label={viewLabel}
                  onClick={() => {
                    setViewAnchor(topSourceId.current);
                    setSourceView(nextView);
                    writeLocalStorageValue(SOURCE_VIEW_KEY, nextView, "list", SourceViewSchema);
                  }}
                >
                  {nextView === "cards" ? <LayoutGrid /> : <ListIcon />}
                </Button>
              </ScientTooltip>
            </CollectionSearchBar>
          ) : null}
          {sources.overview.records.length > 0 &&
          organize.selection.size === 0 &&
          !organize.progress ? (
            <SourcesActiveFilters
              organize={organize}
              matchCount={filteredSourceRecords.length}
              onRequestName={setNameRequest}
            />
          ) : null}
        </div>
        <SourcesNameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
        <SnapshotRemovalDialog actions={libraryActions} />
        <div
          aria-busy={pendingScope !== null}
          className="flex min-h-0 flex-1 flex-col transition-opacity aria-busy:opacity-60 aria-busy:delay-150"
        >
          {sources.overview.records.length === 0 ? (
            <CenteredState
              icon={<BookOpen />}
              title={empty}
              {...(scopes?.listed === "project" && scopes.library > 0
                ? {
                    action: (
                      <Button size="sm" variant="outline" onClick={() => selectScope("library")}>
                        <T>Choose from Library</T>
                      </Button>
                    ),
                  }
                : {})}
            />
          ) : aggregate && pref.group ? (
            <LibraryGroups
              drop={(root) => {
                if (!drag.length) return;
                void filePapers(
                  props.environmentId,
                  [root],
                  drag,
                  nav.refresh,
                  {
                    added: gt`Added to library`,
                    undo: gt`Undo`,
                    failed: gt`Check library memberships`,
                    unchanged: gt`Changed papers were kept.`,
                  },
                  m,
                ).catch((error) =>
                  toastManager.add({ type: "error", title: sourcesErrorMessage(error, m) }),
                );
                setDrag([]);
              }}
              menu={showSourceContextMenuAt}
              dragging={!!drag.length}
              nodes={branch.map((t) => ({ ...t.node, name: t.path }))}
              cards={sourceView === "cards"}
              records={filteredSourceRecords}
              row={sourceRow}
              footer={fullTextFooter}
              open={(node, source) => choose({ ...libraryTarget(libraries, node, target), source })}
            />
          ) : sourceView === "cards" ? (
            <SourceCards {...viewProps} />
          ) : (
            <SourcesList {...viewProps} virtualized={scopes !== undefined} />
          )}
        </div>
      </div>
    </div>
  );
}
