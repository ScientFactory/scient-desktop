// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - This host-side fixture creates an isolated local T3 environment.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

// SCIENT-FORK: research projects replace T3's coding demo in Scient's store screenshots.
// SHOWCASE_THREAD_ID must match the one in apps/mobile/src/features/showcase/showcaseCaptureModel.ts.
const SHOWCASE_PROJECT_ID = "sleep-eeg";
const SHOWCASE_THREAD_ID = "sleep-staging";

export const SHOWCASE_SCENES = [
  "threads",
  "thread",
  "terminal",
  "review",
  "environments",
  "agent-activity",
] as const;
export type ShowcaseScene = (typeof SHOWCASE_SCENES)[number];

const MODEL_SELECTION = JSON.stringify({ instanceId: "codex", model: "gpt-5.4" });
const PROJECT_SCRIPTS = JSON.stringify([
  {
    id: "pipeline",
    name: "Run pipeline",
    command: "python -m pipeline.stage --nights all",
    icon: "play",
    runOnWorktreeCreate: false,
  },
  {
    id: "test",
    name: "Tests",
    command: "pytest",
    icon: "test",
    runOnWorktreeCreate: false,
  },
]);

const SHOWCASE_TERMINAL_PROMPT =
  "\u001b[1;32m→\u001b[0m \u001b[1;36msleep-eeg\u001b[0m \u001b[1;34mgit:(\u001b[1;31manalysis/sleep-staging\u001b[1;34m)\u001b[0m \u001b[1;33m✗\u001b[0m ";

const SHOWCASE_TERMINAL_BUFFER = [
  `${SHOWCASE_TERMINAL_PROMPT}python -m pipeline.stage --nights all`,
  "",
  "  \u001b[2mLoading\u001b[0m \u001b[1m42 nights\u001b[0m \u001b[2mfrom data/raw (EDF, 6 channels)\u001b[0m",
  "  \u001b[32m✓\u001b[0m Band-pass filter 0.3–35 Hz",
  "  \u001b[32m✓\u001b[0m Sleep staging (YASA)",
  "  \u001b[32m✓\u001b[0m Spindle detection on C3, C4",
  "",
  "  \u001b[32m✓ 42 staged\u001b[0m   \u001b[33m△ 3 noisy channels\u001b[0m   \u001b[31m✗ 0 failed\u001b[0m",
  "",
  "  \u001b[2mSpindle density (per min of N2):\u001b[0m  baseline \u001b[1m1.9\u001b[0m   post-task \u001b[1m2.4\u001b[0m",
  "",
  "  \u001b[42;30m DONE \u001b[0m \u001b[2mresults written to\u001b[0m \u001b[1mresults/staging.parquet\u001b[0m",
  "",
  SHOWCASE_TERMINAL_PROMPT,
].join("\r\n");

const BASE_SPINDLE_DENSITY = `def spindle_density(spindles, minutes):
    return len(spindles) / minutes
`;

const UPDATED_SPINDLE_DENSITY = `import numpy as np


def spindle_density(spindles, minutes, stages=("N2", "N3")):
    """Spindles per minute of NREM sleep, ignoring wake and REM."""
    kept = [spindle for spindle in spindles if spindle.stage in stages]
    return len(kept) / minutes if minutes > 0 else np.nan
`;

const QUALITY_CONTROL_REPORT = `# Quality control

| Night | Channel | Action |
| ----- | ------- | ------ |
| 07 | C4 | Re-referenced to M1 |
| 19 | C4 | Re-referenced to M1 |
| 33 | C4 | Re-referenced to M1 |
`;

const PROJECT_FAVICONS = {
  sleepEeg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#3b2f7a"/>
  <path d="M8 34h8l4-12 6 24 6-20 5 14 4-6h15" fill="none" stroke="#b9a8ff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`,
  doseResponse: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#0f5c5a"/>
  <path d="M10 50c14 0 16-2 22-18s8-18 22-18" fill="none" stroke="#7ee3d8" stroke-width="4" stroke-linecap="round"/>
  <circle cx="32" cy="32" r="4.5" fill="#fff"/>
</svg>`,
  thesis: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#b4531a"/>
  <path d="M18 14h20l8 8v28H18z" fill="#fff4e8"/>
  <path d="M38 14v8h8" fill="#f1c9a5"/>
  <path d="M24 30h16M24 37h16M24 44h10" stroke="#b4531a" stroke-width="3" stroke-linecap="round"/>
</svg>`,
} as const;

export const SHOWCASE_PROJECTS = [
  {
    id: "sleep-eeg",
    title: "Sleep EEG Study",
    directory: "sleep-eeg",
    repositoryUrl: "https://github.com/lumen-lab/sleep-eeg.git",
    favicon: PROJECT_FAVICONS.sleepEeg,
  },
  {
    id: "dose-response",
    title: "Dose–Response Trial",
    directory: "dose-response",
    repositoryUrl: "https://github.com/lumen-lab/dose-response.git",
    favicon: PROJECT_FAVICONS.doseResponse,
  },
  {
    id: "thesis",
    title: "PhD Thesis",
    directory: "thesis",
    repositoryUrl: "https://github.com/lumen-lab/thesis.git",
    favicon: PROJECT_FAVICONS.thesis,
  },
] as const;

export const SHOWCASE_ENVIRONMENTS = [
  {
    id: "lab-workstation",
    label: "Lab Workstation",
    projectIds: ["sleep-eeg"],
  },
  {
    id: "university-hpc",
    label: "University HPC",
    projectIds: ["dose-response"],
  },
  {
    id: "macbook",
    label: "MacBook Pro",
    projectIds: ["thesis"],
  },
] as const;

export const SHOWCASE_THREADS = [
  {
    id: SHOWCASE_THREAD_ID,
    projectId: "sleep-eeg",
    title: "Score sleep stages for all 42 nights ✦",
    branch: "analysis/sleep-staging",
    minutesAgo: 3,
    request:
      "Run the sleep-staging pipeline on all 42 nights, flag recordings with bad channels, and compare spindle density between conditions.",
    response:
      "All 42 nights are staged. ✦\n\n- 3 nights had a noisy C4 channel; I re-referenced them and logged it in `qc/report.md`\n- Spindle density rises after the learning task: **2.4 vs 1.9 per minute** (paired t = 3.2, p = 0.003)\n- Figures are in `figures/spindles_by_condition.pdf`\n\nThe analysis tests still pass: **48 passed**.",
  },
  {
    id: "ica-rerun",
    projectId: "sleep-eeg",
    title: "Re-run ICA on the noisy nights",
    branch: "qc/ica-rerun",
    minutesAgo: 21,
    state: "approval" as const,
    request:
      "Re-run ICA on the three noisy nights and replace the cleaned files if the artifacts drop.",
    response:
      "ICA removed the eye-movement components on all three nights. Replacing the cleaned files in data/clean needs your approval.",
  },
  {
    id: "dose-response-fit",
    projectId: "dose-response",
    title: "Fit the dose–response curves",
    branch: "analysis/ec50",
    minutesAgo: 12,
    state: "working" as const,
    request:
      "Fit a four-parameter logistic model for each cohort and report EC50 with 95% confidence intervals.",
    response: null,
  },
  {
    id: "randomization-check",
    projectId: "dose-response",
    title: "Check the randomization log",
    branch: "qc/randomization",
    minutesAgo: 44,
    request: "Confirm the randomization log matches the allocation table before unblinding.",
    response:
      "All 120 allocations match. Two site codes were typed in lowercase; I normalized them in the working copy and left the original file untouched.",
    snoozeMinutes: 90,
  },
  {
    id: "methods-chapter",
    projectId: "thesis",
    title: "Restructure the methods chapter",
    branch: "chapter/methods",
    minutesAgo: 34,
    state: "plan" as const,
    request:
      "Plan how to reorder the methods chapter so the sections follow the order the experiment ran.",
    response:
      "The plan moves the behavioral task before the recording setup, merges the two preprocessing sections, and keeps every figure and table reference intact.",
  },
  {
    id: "thesis-citations",
    projectId: "thesis",
    title: "Fix the undefined citations",
    branch: "fix/citations",
    minutesAgo: 52,
    request: "Find every undefined citation in the thesis and match it to a paper in the Library.",
    response:
      "14 of the 15 undefined keys now point to Library entries. One, `smith2019`, matches two papers, so I left a note beside it for you.",
    snoozeMinutes: 8 * 60,
  },
  {
    id: "poster-figures",
    projectId: "sleep-eeg",
    title: "Export figures for the poster",
    branch: "figures/poster",
    minutesAgo: 5 * 60,
    settled: true,
    request: "Export the spindle figures at poster size in the lab's color palette.",
    response:
      "Both figures are exported at 300 dpi in the lab palette, with axis labels large enough to read from two meters away.",
  },
  {
    id: "analysis-plan",
    projectId: "dose-response",
    title: "Draft the statistical analysis plan",
    branch: "docs/sap",
    minutesAgo: 28 * 60,
    settled: true,
    request: "Draft the statistical analysis plan from the trial protocol.",
    response:
      "The plan covers the primary endpoint, both secondary endpoints and the missing-data rules, and cites the protocol section behind each choice.",
  },
  {
    id: "thesis-build",
    projectId: "thesis",
    title: "Compile the thesis to PDF",
    branch: "main",
    minutesAgo: 2 * 24 * 60,
    settled: true,
    request: "Compile the full thesis and list every LaTeX warning.",
    response:
      "The thesis compiles to 186 pages. The only warnings were two overfull lines in Chapter 3, and both are fixed.",
  },
] as const;

function minutesBefore(now: number, minutes: number): string {
  return new Date(now - minutes * 60_000).toISOString();
}

async function runGit(workspaceRoot: string, args: ReadonlyArray<string>): Promise<void> {
  await execFile("git", [...args], {
    cwd: workspaceRoot,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alex Rivera",
      GIT_AUTHOR_EMAIL: "alex@lumen.test",
      GIT_COMMITTER_NAME: "Alex Rivera",
      GIT_COMMITTER_EMAIL: "alex@lumen.test",
    },
  });
}

async function initializeRepository(input: {
  readonly workspaceRoot: string;
  readonly repositoryUrl: string;
  readonly commitMessage: string;
}): Promise<void> {
  await runGit(input.workspaceRoot, ["init", "-b", "main"]);
  await runGit(input.workspaceRoot, ["remote", "add", "origin", input.repositoryUrl]);
  await runGit(input.workspaceRoot, ["add", "."]);
  await runGit(input.workspaceRoot, ["commit", "-m", input.commitMessage]);
}

async function seedPrimaryWorkspace(workspaceRoot: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "analysis"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "pyproject.toml"),
    '[project]\nname = "sleep-eeg"\nversion = "0.1.0"\nrequires-python = ">=3.11"\n',
  );
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "favicon.svg"), PROJECT_FAVICONS.sleepEeg);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "analysis/spindles.py"),
    BASE_SPINDLE_DENSITY,
  );
  await initializeRepository({
    workspaceRoot,
    repositoryUrl: "https://github.com/lumen-lab/sleep-eeg.git",
    commitMessage: "Count spindles per night",
  });
  await runGit(workspaceRoot, ["checkout", "-b", "analysis/sleep-staging"]);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "analysis/spindles.py"),
    UPDATED_SPINDLE_DENSITY,
  );
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "qc"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "qc/report.md"), QUALITY_CONTROL_REPORT);
}

async function seedCompanionWorkspace(input: {
  readonly workspaceRoot: string;
  readonly title: string;
  readonly repositoryUrl: string;
  readonly favicon: string;
}): Promise<void> {
  await NodeFSP.mkdir(input.workspaceRoot, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(input.workspaceRoot, "favicon.svg"), input.favicon);
  await NodeFSP.writeFile(
    NodePath.join(input.workspaceRoot, "README.md"),
    `# ${input.title}\n\nSeeded by the Scient mobile screenshot harness.\n`,
  );
  await initializeRepository({
    workspaceRoot: input.workspaceRoot,
    repositoryUrl: input.repositoryUrl,
    commitMessage: `Seed ${input.title} workspace`,
  });
}

function insertThread(
  database: NodeSqlite.DatabaseSync,
  now: number,
  input: {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly branch: string;
    readonly minutesAgo: number;
    readonly state?: "working" | "approval" | "plan";
    readonly settled?: boolean;
    readonly snoozeMinutes?: number;
    readonly workspaceRoot: string;
  },
): void {
  const turnId = `${input.id}-turn`;
  const updatedAt = minutesBefore(now, input.minutesAgo);
  const isWorking = input.state === "working";
  const snoozedUntil =
    input.snoozeMinutes === undefined
      ? null
      : new Date(now + input.snoozeMinutes * 60_000).toISOString();
  const snoozedAt =
    input.snoozeMinutes === undefined
      ? null
      : minutesBefore(now, Math.max(1, Math.floor(input.minutesAgo / 2)));
  database
    .prepare(
      `INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        branch, worktree_path, latest_turn_id, latest_user_message_at, pending_approval_count,
        pending_user_input_count, has_actionable_proposed_plan, created_at, updated_at,
        archived_at, deleted_at, settled_override, settled_at, snoozed_until, snoozed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.projectId,
      input.title,
      MODEL_SELECTION,
      "full-access",
      input.state === "plan" ? "plan" : "default",
      input.branch,
      input.workspaceRoot,
      turnId,
      minutesBefore(now, input.minutesAgo + 1),
      input.state === "approval" ? 1 : 0,
      input.state === "plan" ? 1 : 0,
      minutesBefore(now, input.minutesAgo + 120),
      updatedAt,
      input.settled ? "settled" : null,
      input.settled ? updatedAt : null,
      snoozedUntil,
      snoozedAt,
    );
  database
    .prepare(
      `INSERT INTO projection_thread_sessions (
        thread_id, status, provider_name, provider_instance_id, provider_session_id,
        provider_thread_id, runtime_mode, active_turn_id, last_error, updated_at
      ) VALUES (?, ?, 'Codex', 'codex', NULL, NULL, 'full-access', ?, NULL, ?)`,
    )
    .run(input.id, isWorking ? "running" : "ready", isWorking ? turnId : null, updatedAt);
}

// V2 still owns projection_projects; upsert project rows without deleting them with V1 thread data.
const SEEDED_V1_TABLES = [
  "projection_thread_messages",
  "projection_thread_sessions",
  "projection_threads",
] as const;

const SEEDED_PROJECTION_TABLES = [...SEEDED_V1_TABLES, "projection_projects"] as const;

const SEEDED_THREAD_COLUMNS = ["snoozed_until", "snoozed_at"] as const;

function hasSeedableSchema(dbPath: string): boolean {
  let database: NodeSqlite.DatabaseSync;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return false;
  }
  try {
    const tableCount = database
      .prepare(
        `SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN (${SEEDED_PROJECTION_TABLES.map(() => "?").join(", ")})`,
      )
      .get(...SEEDED_PROJECTION_TABLES) as { count: number };
    if (tableCount.count !== SEEDED_PROJECTION_TABLES.length) return false;

    const threadColumns = database.prepare("PRAGMA table_info(projection_threads)").all() as Array<{
      name: string;
    }>;
    const threadColumnNames = new Set(threadColumns.map((column) => column.name));
    return SEEDED_THREAD_COLUMNS.every((column) => threadColumnNames.has(column));
  } catch {
    return false;
  } finally {
    database.close();
  }
}

async function waitForSeedableSchema(dbPath: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasSeedableSchema(dbPath)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The environment server did not migrate ${dbPath} within ${timeoutMs}ms.`);
}

function seedDatabase(
  dbPath: string,
  workspaceRoots: ReadonlyMap<string, string>,
  projects: ReadonlyArray<(typeof SHOWCASE_PROJECTS)[number]>,
  threads: ReadonlyArray<(typeof SHOWCASE_THREADS)[number]>,
  now: number,
): void {
  // The running server writes migrations/projections concurrently; wait for its lock instead of failing SQLITE_BUSY.
  const database = new NodeSqlite.DatabaseSync(dbPath, { timeout: 30_000 });
  try {
    database.exec("BEGIN IMMEDIATE");
    for (const table of SEEDED_V1_TABLES) {
      database.exec(`DELETE FROM ${table}`);
    }
    const insertProject = database.prepare(
      `INSERT OR REPLACE INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json, scripts_json,
          created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    );
    for (const [index, project] of projects.entries()) {
      const workspaceRoot = workspaceRoots.get(project.id);
      if (!workspaceRoot) throw new Error(`Missing workspace root for ${project.id}.`);
      const latestThreadMinutes = Math.min(
        ...threads
          .filter((thread) => thread.projectId === project.id)
          .map((thread) => thread.minutesAgo),
      );
      insertProject.run(
        project.id,
        project.title,
        workspaceRoot,
        MODEL_SELECTION,
        PROJECT_SCRIPTS,
        minutesBefore(now, 60 * 24 * (90 - index * 12)),
        minutesBefore(now, latestThreadMinutes),
      );
    }

    for (const thread of threads) {
      const workspaceRoot = workspaceRoots.get(thread.projectId);
      if (!workspaceRoot) throw new Error(`Missing workspace root for ${thread.projectId}.`);
      insertThread(database, now, {
        ...thread,
        ...("state" in thread ? { state: thread.state } : {}),
        workspaceRoot,
      });
    }

    const insertMessage = database.prepare(
      `INSERT INTO projection_thread_messages (
        message_id, thread_id, turn_id, role, text, is_streaming, attachments_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
    );
    for (const thread of threads) {
      const turnId = `${thread.id}-turn`;
      const requestTime = minutesBefore(now, thread.minutesAgo + 5);
      insertMessage.run(
        `${thread.id}-request`,
        thread.id,
        turnId,
        "user",
        thread.request,
        requestTime,
        requestTime,
      );
      if (thread.response !== null) {
        const responseTime = minutesBefore(now, thread.minutesAgo);
        insertMessage.run(
          `${thread.id}-answer`,
          thread.id,
          turnId,
          "assistant",
          thread.response,
          responseTime,
          responseTime,
        );
      }
    }

    database.exec("COMMIT");
  } catch (error) {
    // Failed BEGIN or automatic rollback leaves no transaction; preserve the original error if rollback fails.
    try {
      database.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    database.close();
  }
}

export async function seedShowcaseEnvironment(input: {
  readonly baseDir: string;
  readonly projectIds?: ReadonlyArray<string>;
  readonly now?: number;
}): Promise<{ readonly dbPath: string; readonly workspaceRoot: string }> {
  const now = input.now ?? Date.now();
  const selectedProjectIds = new Set(
    input.projectIds ?? SHOWCASE_PROJECTS.map((project) => project.id),
  );
  const projects = SHOWCASE_PROJECTS.filter((project) => selectedProjectIds.has(project.id));
  if (projects.length === 0) throw new Error("At least one showcase project must be selected.");
  const threads = SHOWCASE_THREADS.filter((thread) => selectedProjectIds.has(thread.projectId));
  const workspaceBase = NodePath.join(input.baseDir, "workspace");
  const workspaceRoots = new Map(
    projects.map(
      (project) => [project.id, NodePath.join(workspaceBase, project.directory)] as const,
    ),
  );
  const primaryProject =
    projects.find((project) => project.id === SHOWCASE_PROJECT_ID) ?? projects[0];
  if (!primaryProject) throw new Error("The primary showcase workspace is not configured.");
  const workspaceRoot = workspaceRoots.get(primaryProject.id);
  if (!workspaceRoot) throw new Error("The primary showcase workspace is not configured.");
  const dbPath = NodePath.join(input.baseDir, "userdata", "statev2.sqlite");
  if (primaryProject.id === SHOWCASE_PROJECT_ID) {
    await seedPrimaryWorkspace(workspaceRoot);
  }
  await Promise.all(
    projects
      .filter((project) => project.id !== SHOWCASE_PROJECT_ID)
      .map(async (project) => {
        const projectWorkspaceRoot = workspaceRoots.get(project.id);
        if (!projectWorkspaceRoot) throw new Error(`Missing workspace root for ${project.id}.`);
        await seedCompanionWorkspace({
          workspaceRoot: projectWorkspaceRoot,
          title: project.title,
          repositoryUrl: project.repositoryUrl,
          favicon: project.favicon,
        });
      }),
  );
  // Listening precedes migration completion; wait for the schema before reseeding.
  await waitForSeedableSchema(dbPath);
  seedDatabase(dbPath, workspaceRoots, projects, threads, now);

  const terminalDirectory = NodePath.join(input.baseDir, "userdata", "logs", "terminals");
  if (selectedProjectIds.has(SHOWCASE_PROJECT_ID)) {
    const safeThreadId = Buffer.from(SHOWCASE_THREAD_ID).toString("base64url");
    await NodeFSP.mkdir(terminalDirectory, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(terminalDirectory, `terminal_${safeThreadId}.log`),
      SHOWCASE_TERMINAL_BUFFER,
    );
  }
  return { dbPath, workspaceRoot };
}
