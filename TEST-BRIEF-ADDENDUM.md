# Addendum to the stress-test brief (second round)

Read `TEST-BRIEF.md` first. Everything in it still holds. This page adds rules that come from what
happened in the first round, and they take precedence where they differ.

## What happened

Six testers ran at once. Together with other work on this Mac they used up its memory; the Mac
restarted at 07:35 and four testers had to be stopped before they finished. You are now the only
tester. Keep your footprint small.

## Load rules

1. One browser window at a time, default size. Close it in a `finally` block. Give every script a
   hard time limit (for example a `setTimeout` that closes the browser and exits after 4 minutes).
2. Before each script run: `memory_pressure | tail -1`. If free memory is below 45 %, wait two
   minutes and check again. After three low readings in a row, stop testing, finish your record
   and report.
3. After each script: `pgrep -f chrome-headless-shell | wc -l`. If a window of yours is left, find
   its parent script and stop that script.
4. Open one large paper at a time. Do not build files larger than 9 MB. No loops that open many
   windows. Do not run type-checks, test suites, builds or installs.
5. If the test app does not answer, do not start it. Wait a minute, retry twice, then write up
   what you have and report.

## Other rules learned

- Two testers wrote a script into the Git tree by mistake after a `cd`. Always give the full path
  of every file you write, and check it starts with
  `/Users/yaacov/REPOs/ScientFactory/reviews/latex-visual-prs-20261225/` or `/private/tmp/sclx/`.
- The app opens on the project used last. To reach yours, use `openFile(page, "<project title>", …)`:
  it clicks "New thread in <title>". If that button is not on screen, open the project list in the
  sidebar (take a screenshot to see it) and pick your project there first.
- Update your record file after every five scenarios, in its final form (Summary, Faults,
  Scenarios), so that a stop at any moment leaves a usable record.
- You may read other testers' records, scripts (`test-kit/T<n>/`) and fixtures, and copy from
  them into your own folders. Do not change theirs.
- PDF builds and "re-resolve" requests failed in round one whenever another project saved a file
  ("sources changed while compiling"). You are alone now, so a failure of that kind is worth
  recording with its exact trigger.
