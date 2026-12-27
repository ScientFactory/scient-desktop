import { render } from "../../../test/render";
import "../../index.css";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientSourcesMoveStatus,
  ScientSourcesOverviewResult,
} from "@t3tools/contracts/scientSources";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { LibraryMoveNotice } from "./LibraryMoveNotice";
import { libraryWriteSettled } from "./libraryWrites";
import { SourcesHeaderMenu } from "./SourcesHeaderMenu";
import { useLibraryMoveStatus } from "./useLibraryMoveStatus";

const mocks = vi.hoisted(() => ({
  readLibraryMoveStatus: vi.fn(),
  organizeScientSources: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("./sourcesCommands", () => ({
  sourcesCommands: { organize: {} },
  runSourcesCommand: vi.fn(),
  useCanRunSourcesCommand: () => true,
  useCanChangeLibrary: () => true,
}));
// The header menu's own dialogs import these; none of them opens here.
vi.mock("./client", () => ({
  readLibraryMoveStatus: mocks.readLibraryMoveStatus,
  organizeScientSources: mocks.organizeScientSources,
  readCitationStyles: vi.fn(),
  setCitationStyle: vi.fn(),
  exportScientSources: vi.fn(),
  readScientSourceTrash: vi.fn(),
  restoreScientSource: vi.fn(),
  deleteScientSourcesPermanently: vi.fn(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: mocks.toast } }));

const environmentId = "environment-1" as EnvironmentId;

const overview: ScientSourcesOverviewResult = {
  projectState: "initialized",
  issues: [],
  recordDiagnostics: [],
  activeOperation: null,
  records: [],
  libraryBackend: true,
};

function Harness() {
  const move = useLibraryMoveStatus({
    environmentId,
    root: "/project",
    overview,
    onStoreChanged: () => undefined,
  });
  return (
    <>
      <LibraryMoveNotice move={move} />
      <SourcesHeaderMenu
        hasSublibraries={false}
        environmentId={environmentId}
        root="/project"
        totalCount={0}
        exportScope={null}
        trashedCount={0}
        onTrashChanged={async () => undefined}
        missingPdfCount={0}
        onGetMissingPdfs={() => undefined}
        onOpenReviews={() => undefined}
        onOpenSource={() => undefined}
        {...(move.canMoveBack ? { onMoveBack: () => void move.moveBack() } : {})}
      />
    </>
  );
}

/** Answers each status read in turn, repeating the last; a Library change notifies the panel. */
function setup(statuses: ReadonlyArray<ScientSourcesMoveStatus>) {
  mocks.readLibraryMoveStatus.mockReset();
  mocks.organizeScientSources.mockReset();
  mocks.toast.mockReset();
  let read = 0;
  mocks.readLibraryMoveStatus.mockImplementation(async () => {
    const status = statuses[Math.min(read, statuses.length - 1)]!;
    read += 1;
    return status;
  });
  mocks.organizeScientSources.mockImplementation(async (id: EnvironmentId) => {
    libraryWriteSettled(id);
    return { outcome: "not-moved" };
  });
}

const summary = "Merged 3 duplicates. 1 kept different values: Review.";

describe("the Library's move line", () => {
  it("moves back after confirmation and shows a repeat's answer as the result", async () => {
    setup([
      { state: "done", lines: [summary] },
      { state: "moved-back", restoredSources: 2, restoredPdfs: 1 },
    ]);
    await using screen = await render(<Harness />, { router: false });
    await expect
      .element(screen.getByText("Moved into your Library.", { exact: false }))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "More Library actions" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Backup and recovery", exact: true }));
    await userEvent.click(
      page.getByRole("menuitem", { name: "Keep this project's sources in its folder" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Move back" }));

    await vi.waitFor(() =>
      expect(mocks.organizeScientSources).toHaveBeenCalledWith(environmentId, {
        root: "/project",
        change: { action: "move-back" },
      }),
    );
    await expect
      .element(screen.getByText("The Library is back in this project: 2 sources, 1 PDF."))
      .toBeVisible();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("calls a move back unconfirmed when no answer came and the status has not changed yet", async () => {
    setup([
      { state: "done", lines: [summary] },
      { state: "done", lines: [summary] },
      { state: "done", lines: [summary] },
      { state: "restoring", progress: { phase: "restoring", done: 1, total: 4 } },
    ]);
    mocks.organizeScientSources.mockRejectedValueOnce({
      _tag: "RemoteEnvironmentAuthTimeoutError",
    });
    await using screen = await render(<Harness />, { router: false });
    await expect
      .element(screen.getByText("Moved into your Library.", { exact: false }))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "More Library actions" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Backup and recovery", exact: true }));
    await userEvent.click(
      page.getByRole("menuitem", { name: "Keep this project's sources in its folder" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Move back" }));
    await vi.waitFor(() =>
      expect(mocks.toast.mock.calls.map(([toast]) => toast.title)).toEqual([
        "Moving back could not be confirmed",
      ]),
    );

    // The server may still start it: no second Move back, and the line follows the status.
    await userEvent.click(screen.getByRole("button", { name: "More Library actions" }));
    await expect
      .element(page.getByRole("menuitem", { name: "Keep this project's sources in its folder" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    libraryWriteSettled(environmentId);
    await expect
      .element(screen.getByText("Moving the Library back into this project: 1 of 4."))
      .toBeVisible();
  });
});
