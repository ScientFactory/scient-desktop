# Stress-test brief: combined LaTeX Visual editor

You are one of six testers. Each tester has one area. You use the running test app the way a
careful author would, look at what it shows, and check what it wrote to the `.tex` file on disk.
You do not change any code.

## What you are testing

Scient is a desktop app for code and science. Its file panel opens `.tex` files in four modes:
Source, Split, Visual and PDF. Visual shows the paper as typeset pages and lets the author edit
it there; every edit is written back to the LaTeX source.

A large draft pull request (#1592, "visual merge") reworks this editor. It was merged locally
with the current `main` branch into one tree, and a dev app runs from that tree:

- Tree (read-only for you): `/Users/yaacov/REPOs/ScientFactory-worktrees/scient-desktop-latex-combined-20261225`
- How the merge conflicts were settled: `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/MERGE-NOTES.md`.
  Read it. A fault that comes from a merge settlement is still worth reporting, but say so.
- Ten code reviews: `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/reviews/`.
  Each ends with a list of stress-test scenarios. Your task message names the reviews for your area.

The reviews made claims from reading code. Your job is to find out what really happens: confirm
or refute their findings, and find what they missed.

## How you reach the app

The dev app is already running. Do not start, stop or restart it. You open your own headless
browser window on it with the driver kit:

`/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/kit.mjs`

Run scripts with this Node (the default `node` in your shell is the wrong version):

`~/.local/share/scient-node/node-v26.15.1-darwin-arm64/bin/node your-script.mjs`

The kit exports:

- `openApp({ flags, dark, width, height, profile })` → `{ browser, context, page, errors }`.
  `page` is a Playwright page. `errors` collects console errors. Always `await browser.close()`.
  `profile` is a folder for browser storage that survives closing the window; use it for
  recovery tests. With a profile the panel reopens the last file by itself.
- `openFile(page, projectTitle, "path/in/project.tex")` opens a file in the panel.
- `setMode(page, "Source" | "Split" | "Visual" | "PDF")`.
- `fileStatus(page)` → for example `File status: Saved`.
- `visual(page)` → the Visual editor's main editable element (`.ProseMirror.scient-latex-visual-document`).
  Table cells and some titles are separate small editors (`.scient-latex-inline-field-content`).
- `addProject(folder, title)` registers a folder as a project in the test app.
- `disk(path)` reads a file; `lineDiff(before, after)` lists changed lines.
- `WT` is the tree path.

`test-kit/example-edit.mjs` is a working example: it opens a file, clicks into a paragraph, types,
waits, and compares the file on disk. Start from it.

Things already known about the app's page:

- The Visual page is shown scaled (Fit width). Click on text with `page.getByText(...)` or with
  coordinates from `boundingBox()`.
- Saving is automatic. After typing, wait about 3–4 s, then read the file from disk.
- Header controls have accessible names: `Source`, `Split`, `Visual`, `PDF`, `Show Document sidebar`,
  `Fit width, zoom 60%`, `Rebuild PDF`, `More Document actions`, `Show formatting tools`,
  `Object options`, `Maximize panel`. Find others by listing `button` names or by screenshot.
- The first paint of a file takes several seconds. `openFile` waits 8 s; long papers need more.
- `tectonic` is installed, so PDF builds can work.
- Headless Chromium has limits (system clipboard formats, real drag and drop from other apps).
  When a result may come from such a limit, say so and try a second route.

### Settings that matter

`openApp` sets `localStorage["scient.compiler"] = "off"` before the app loads. Keep that default:
the pull request has code that runs only in development builds, and this setting makes the dev
app behave like a shipped build for editing. Leave `scient.live`, `scient.scienttex` and
`scient.compactMath` unset, unless your task message asks for a comparison run. If you do a
comparison run, label every result from it.

## Test material

- `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/_synthetic/`:
  `macros.tex` (user macros in math), `structure.tex` (lists, figure, tables, theorem, verbatim,
  TikZ, display math followed by other blocks, comments), `hebrew.tex` (right-to-left),
  `crlf.tex` (Windows line endings), `multi/` (main file, included chapters, bibliography with
  odd keys and a duplicate key).
- `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/_arxiv/`: public
  papers' sources: `1207.7214` (ATLAS Higgs paper, 3,078 lines), `1706.03762` (multi-file),
  `1802.03426` (1,283 lines, long single file), `2010.11929` (multi-file), `2303.08774`,
  `math_0211159` (1,847 lines of mathematics), `1412.6980`.

Never edit `_synthetic` or `_arxiv`. Copy what you need into your own folder
`fixtures/<your id>/…`, write more fixtures of your own there, and register each folder with
`addProject(folder, "<your id>-<name>")`. Keep a pristine copy to compare against. Restore a
fixture from the pristine copy between scenarios when an earlier edit would confuse the next.

## Hard rules

1. Touch only the test app, and only through the kit. The installed Scient app, its data
   (`~/.scient-next`, `com.scientfactory.scient`), other dev apps and any other port are off
   limits. Never run `pnpm dev:*`, never kill a process you did not start, never start a server.
2. Do not edit, create or delete anything inside a Git checkout, including the tree above. You
   may read its code to understand a behaviour. No Git commands that write. Nothing on GitHub.
3. Write only in these places:
   - `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/fixtures/<your id>/`
   - `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-record/<your id>-<area>.md`
   - `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-record/shots/<your id>/`
   - `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/test-kit/<your id>/` (your scripts)
   - `/private/tmp/sclx/<your id>-profile*/` (browser profiles)
4. Headless windows only, one at a time. Close every window. Give each script an overall time
   limit. Before you finish, check that none of your processes is left (`pgrep -f <your script name>`).
5. Do not start subagents. Do not delegate.
6. Keep pairing addresses and tokens out of the record and out of screenshots of terminals.
7. Leave your projects and fixtures in place when you finish. The owner will look at them.
8. The other five testers use the same app at the same time, each in their own project. Stay in
   your projects. If the app stops answering, wait a minute and retry twice; if it is still
   down, write down what you have and report that. Do not try to repair it.

## How to test

- Work as an author would. Judge each result against what a careful author expects: the source
  stays theirs (only the text they changed is rewritten), no work is lost, what is shown is true,
  editing is predictable, the app stays quick, and nothing on screen is confusing, clipped or
  covered.
- Start with the priority items in your task message, then your reviews' scenario lists, then
  your own ideas. Aim for at least 25 scenarios. Breadth matters: many different use cases.
- For every scenario record: the steps, what you expected, what happened, the exact change to
  the file on disk (before and after lines), a screenshot you looked at, and a verdict.
  Look at your screenshots with the Read tool. A check of the DOM alone is not a visual check.
- Before you call something a fault, reproduce it a second time, by a second route where one
  exists (keyboard and mouse, Visual and Source). Say which results you reproduced.
- When a result differs from a review's claim, read the code to find out why, and say which is right.
- For each fault say whether it could differ in a shipped build: search the tree for
  `import.meta.env.DEV` near the code involved.
- Note how the app looks and feels as you go: slow steps (give seconds), layout jumps, clipped
  or covered controls (measure them), unclear messages, states that never end. Check light and
  dark at least once in your area.

## The record

Write `test-record/<your id>-<area>.md` as you go, so a partial run still leaves a record.

```
# <id> <area>: stress-test record
Tester model, date, app (combined tree, local merge 255da258268), settings used.

## Summary
Counts (pass / fail / partial / blocked). The faults, worst first, one line each.
Review findings confirmed, refuted, or not reproducible (by review letter and number).
What you could not test and why.

## Faults
### F1. <what the author sees>   Severity: blocker | major | minor
Steps. Expected. Observed. Source before / after. Screenshot. Reproduced: n times, routes.
Cause, if you found it in the code (file:line). Shipped build: same | may differ | unknown.

## Scenarios
| # | Scenario | Verdict | Evidence |

## Look and feel
```

Severity: **blocker** = the author loses work, the source is damaged, or a main path is
unusable; **major** = a common action gives a wrong or refused result; **minor** = the rest.

Your final message: the path of your record, the counts, the five most important faults, and
which review findings you confirmed and refuted. Keep it under 400 words.
