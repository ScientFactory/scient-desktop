# T3 upstream alignment protocol

Status: active maintainer protocol. This document defines how Scient receives ordinary work from the
official `pingdotgg/t3code` `main` branch. It does not authorize a release, publication, cloud or
mobile activation, or a product-policy change.

## First principles

1. Preserve literal upstream ancestry. A normal alignment is one bounded merge of an exact official
   range, not a squash, replay, patch transplant, or hand-reimplementation.
2. Scient remains the product authority. Upstream supplies the generic host; Scient owns identity,
   user experience, scientific behavior, privacy, storage compatibility, provider lifecycle, and
   release/publication decisions.
3. Prefer the upstream structure plus narrow Scient seams. Do not fork a whole component merely to
   retain one policy, and do not move correct Scient behavior into a new abstraction without evidence
   that the abstraction reduces risk.
4. Compatibility is end to end. A shared contract is not safe until every enabled producer and
   consumer—server, web, desktop, mobile, persisted state, and supported older clients—can handle it.
   This means safe decoding, preservation, and an honest display or fallback, not identical
   upload controls on every client. Missing mobile UI alone is not a reason to disable a working
   desktop/web capability.
5. Capabilities and command boundaries agree. If a feature is not safe, do not advertise it, render
   its entry point, or accept its command. A UI-only hide is not a safety boundary.
6. Fail closed at authority boundaries. Inherited code never silently enables telemetry, cloud,
   relay, updater, service, signing, hosted deployment, mobile publication, or release authority.
7. Simplicity means one truthful path. Avoid compatibility hacks, mount-time side effects, duplicate
   state owners, provider behavior forced into an unsuitable shared base, and explanatory UI for
   actions that do not exist.
8. Adapt the implementation to the actual range. If evidence rules out the planned approach,
   explain what changed and how the alternative preserves the required behavior. If a product
   decision must change, pause that part for the owner's decision.
9. Agents get at least the access T3 gives them, and T3's own limits stay. When T3 loosens a limit,
   Scient loosens it in the same alignment. This covers permission modes, projects, linked machines,
   tool grants, approval prompts and agent instructions. A limit stricter than T3's needs a recorded
   owner decision that names it, or an exception in `AGENTS.md`. The same goes for a limit in a
   Scient-only tool that people don't have. Existing code, tests, comments, seam records, earlier
   receipts and review findings do not count. A seam or gate may require a limit only with that
   decision or exception. Extending a limit to a new T3 feature needs its own. Principle 5 alone
   doesn't justify a limit. Scient features may give agents more access than T3,
   without lifting T3's own limits.

## Cadence

Align once a day: one batch up to the official tip at the time it starts, with one owner and one
open alignment at a time. Each alignment costs about the same review and CI work whatever its size
up to a few hundred commits, so more frequent alignments mostly add sessions. A fix upstream ships
for security, data loss or a broken release aligns at once, on its own. Use review cost and dependencies to choose where to split a large range. As a guide,
past ranges over about 300 commits took 36–44 hours to land.

## 1. Freeze exact boundaries

Before mutation:

- verify the canonical Scient checkout, current `origin/main`, all worktrees, and dirty state;
- use the exact fetched `origin/main` as the owned base when starting the alignment; fast-forward
  local `main` only when its checkout is clean and that move is safe. A dirty or independently used
  local `main` must remain untouched and must not block an isolated alignment;
- fetch `origin` and the official `upstream` remote, and verify upstream's push URL is `DISABLED`;
- read `AGENTS.md`, the update procedure and affected Scient decisions in `UPSTREAM.md`,
  `upstream-state.json`, the D4 bootstrap record and the latest dated alignment receipt;
- record the owned base, previous `integrationBase`, exact upstream target, commit count, tag
  relationship, and branch name; and
- create a dedicated short-lived worktree and `codex/` branch from the exact owned base.

The helper can inventory the frozen range and create that worktree without touching a dirty
checkout. Fetch both remotes explicitly first; it never fetches or assumes local remote-tracking
refs are fresh:

```sh
git fetch origin main
git fetch upstream main
pnpm alignment:plan --base origin/main --target upstream/main
# Copy the complete base and target SHAs from the plan:
pnpm alignment:start --base <owned-base-sha> --target <official-target-sha> \
  --worktree <new-absolute-path> --branch codex/<alignment-name>
```

`plan` only reads repository state and simulates the merge with temporary, isolated Git objects.
It checks that the owned base contains current `origin/main`, the prior integration is in both
histories, the target belongs to official `upstream/main`, and upstream push remains disabled.
It reports the complete official commit range, changed paths, all overlapping paths, and predicted
textual conflicts. It also highlights changed quality-policy files, shared web UI primitives, and
shared contracts as **advisory downstream-impact signals**. These are not conflict counts, proof of
breakage, or blockers: inspect the actual diff and consumers, including Scient files upstream did
not touch. A changed file outside these categories still requires normal review. `--format json`
provides the complete machine-readable inventory.
For read-only qualification against an older base already in current owned history,
`plan --historical --base <old-sha> --target <old-target-sha>` permits that base;
`start` never accepts `--historical`.
For an existing, committed alignment branch, use
`pnpm alignment:plan --existing --base HEAD --target <new-official-target-sha>` from that
worktree. This read-only mode requires its recorded upstream merge and branch name and reports
when owned main needs a later catch-up; it neither verifies PR identity nor creates a worktree.
Verify the open PR separately. Finish any current merge before using it; do not combine it with
`--historical`. If a legitimate branch rename makes this advisory plan unavailable, verify its
ancestry manually and repair the recorded branch name; do not restart the alignment to satisfy
the helper.
`start` requires full frozen SHAs, creates a new dedicated worktree, and runs Git's ordinary
`--no-ff --no-commit --no-rerere-autoupdate` merge. A clean merge remains uncommitted, and it does
not advance the cursor, commit, push, or accept a resolution. Conflicts remain unresolved, with
the following preparation that `start` performs and reports:

- the merge runs with the [translation-catalog merge driver](#translation-catalogs), passed with
  `git -c` to that one command and never saved in Git config, so catalogs merge key by key;
- [T3 files Scient replaced](#t3-areas-scient-replaced) are kept deleted, which resolves their
  modify/delete conflicts, when they are exactly T3's version;
- for Help and `.github/workflows/release.yml`, start and extend use Scient's side of
  ordinary text conflict regions as a draft. Clean hunks stay in place. The index stays
  unmerged. Edited, renamed, deleted and nonstandard conflicts need manual resolution.
  Inspect each prepared file with `git diff AUTO_MERGE -- <path>` before staging.
  Ordinary combined diffs can hide discarded text. After committing, use
  `git show --remerge-diff <merge>`. Keep deleted Help pages deleted and check where their behavior belongs.

Where the tooling cannot be sure, it stops or reports rather than rewriting, restoring or deleting.
Before merging, it refuses when untracked or ignored files sit where T3's changes would be written,
and lists them: Git can overwrite an ignored file there, and `git merge --abort` does not bring it
back. After merging, it reports catalogs that need a person, and exits 1 with the status
`needs-resolution` when a staged catalog is not a JSON object, even with no unmerged paths.
If a post-creation step fails, the new worktree is retained for inspection.
`plan` simulates with the same driver without changing any config, and prints the
catalog keys both sides changed, the checklist of incoming commits to replaced areas, incoming files
under those areas to classify, and the incoming [Help changes](#help-pages-docsuser).

An observed tip is not an integrated tip. Never update `integrationBase` merely because a commit was
reviewed or fetched.

## 2. Inventory before merging

Read the complete commit list and aggregate diff for `integrationBase..target`. Group the range by
behavior rather than commit title alone: contracts and persistence, server composition, providers,
web/desktop/mobile clients, release and operations, dependencies, and documentation.

Compare upstream-touched paths with Scient-modified paths and simulate the merge to locate textual
conflicts. This predicts work; it does not prove safety. Auto-merged overlapping files require the
same semantic review as conflict files because Git can concatenate incompatible assumptions without
raising a marker. In particular, trace single-owner mounts and coordinator registration through
their callers; a clean merge can mount the same behavior twice.

Look beyond overlaps when upstream changes a shared API or a quality gate. Trace its untouched
Scient consumers and the affected server, web, desktop, or mobile entry points. For example, a lint
rule changing from advisory to mandatory can fail Scient-only files even when Git reports no
conflict. When upstream narrows what a shared read loads, give each Scient caller that needed the
dropped data its own source, and remember that a thread created earlier in the same command exists
only as pending events, not in the store. Scient fields on an upstream record travel wherever
upstream copies that record; the field table in
`apps/server/src/orchestration-v2/scient-fork/DelegatedTaskFromFork.test.ts` fails typecheck until
each new thread field is classified for subagents. If a previous receipt records an upstream
deprecation, warning ceiling, or migration debt, check whether this range enforces it; record the
scope and stable replacement API before starting a broad rewrite. An impact signal is a prompt for this review, not an instruction to run
every possible test or to accept an upstream policy without composition.

Git's recorded conflict resolutions (`rerere`) may fill a working-tree file, but `start` leaves
the index unresolved until the agent inspects and stages it. Reuse is not acceptance evidence.
If the old resolution no longer fits, resolve normally; do not preserve an obsolete implementation
to make reuse possible.

Before implementation, identify any upstream change that would require a major Scient product
decision—for example enabling a new publication channel, changing user-data identity, weakening a
privacy boundary, replacing provider lifecycle semantics, or shipping a contract incompatible with
an enabled client. Report that decision instead of choosing it implicitly.

## 3. Merge with real history

Merge the exact official target with `--no-ff`. Preserve the official target as the second parent.
Keep unrelated feature work out of the branch. Ordinary donor commits remain unchanged in ancestry;
Scient-specific composition belongs in the merge result or a narrow follow-up commit.
Every commit in the frozen range is integrated. The classifications below decide how to compose
behavior and whether a capability may be activated; they are not a menu for selecting upstream
commits or dropping an advancement.

Classify each overlap before resolving it:

- **Upstream-owned mechanics:** adopt the current upstream structure and tests.
- **Scient-owned policy:** retain the existing Scient decision and its guard.
  Distinguish an approved product decision from an implementation limitation or an earlier agent's
  assumption; existing code or a historical receipt alone does not establish user intent.
  An agent limit is Scient-owned policy only with the owner's recorded decision or an `AGENTS.md`
  exception (principle 9).
  `AGENTS.md` and Scient policy in linked guides are Scient-owned. Review upstream
  changes to those policies even when Git merges them without conflicts; moving
  a rule into a guide does not transfer policy authority to upstream. Incorporate
  applicable technical guidance without restoring upstream team authority,
  contradictory instructions or duplicated procedures.
- **Composition:** preserve both behaviors at the narrowest stable seam.
- **Incompatible rollout:** keep the underlying compatible machinery when useful, but gate the
  capability and command path until every required surface is safe.
- **Obsolete Scient divergence:** remove it only when the upstream behavior demonstrably replaces it
  and the relevant Scient acceptance evidence still passes.

Do not resolve a substantial conflict by taking one whole side without checking both stage blobs and
their callers. Preserve immutable migration order; an upstream migration number that collides with a
shipped Scient migration must be renumbered, never reused.

When upstream replaces a subsystem, remove Scient's copy of the old subsystem in the same
alignment. Never keep superseded execution code compiling beside its replacement: green tests
of dead code hide lost behavior. Preserve required immutable formats/migrations through bounded
readers, and port Scient behavior into the live replacement.

### Extend an existing alignment PR

Continue in its current branch and worktree; do **not** use `alignment:start` or create another
worktree for new upstream commits. Verify the open PR, clean or in-progress merge state, recorded
integration boundary, and current remotes. Finish and review an in-progress merge before beginning
another. Freeze one new official target, use the read-only `plan --existing` to inventory it, then
merge that exact commit with `pnpm alignment:extend --target <target-sha>` from the alignment
worktree. It repeats the `plan --existing` checks, requires no tracked changes and no untracked or
ignored files where T3 writes, and runs
`git merge --no-ff --no-commit --no-rerere-autoupdate <target-sha>` with the same exceptions as
`start`. Review the new overlap and
downstream impact, qualify the composed candidate, and update the same receipt, state, and PR.
New upstream commits observed while composing are a later extension, not a reason to keep moving
this pass's target. The user can request another extension on the same PR.

### If owned main advances during the alignment

Keep the reviewed alignment branch and its original upstream merge. Once that merge is committed
and the worktree is clean, fetch `origin/main`, freeze its new commit ID, and confirm it contains
the original owned base. Merge that exact owned-main commit into the alignment branch with
`git merge --no-ff --no-commit --no-rerere-autoupdate <new-owned-main-sha>`; it is not an upstream
merge, so catalog conflicts get Git's ordinary line merge. Inspect both sides of
new conflicts and all overlapping changes, including cleanly merged files, before staging and
committing the catch-up. A recorded `rerere` resolution is a proposal to review, not acceptance.

This owned-main catch-up preserves the original merge and its official second parent. Do not
cherry-pick main's commits, replay the upstream merge, or restart on a fresh branch merely because
main moved. If the upstream merge is still uncommitted, finish and review it before catching up;
Git cannot begin another merge while it is in progress. If new main already contains the alignment
or changes its upstream or protected-policy boundary, reassess the branch rather than applying the
ordinary catch-up mechanically. Recreate the alignment only when its existing merge cannot be
safely carried forward, and record the reason.

Review the new owned changes against the composed behavior, run focused checks for their overlap,
then run the final gates and the upstream provenance check against the resulting candidate and
current owned main. In the receipt, retain the original owned base and upstream merge ID and also
record the owned-main commit and catch-up merge ID. The catch-up does not advance `integrationBase`
or replace `lastRefreshMerge` with an owned-main merge.

### Compose reviewed owned implementation branches

Every merge parent the alignment introduces must be official T3 history or a commit already in
owned `main`; the provenance checker admits nothing else. Land a reviewed Scient
implementation lane through its own pull request first, then carry it into the alignment with the
ordinary owned-main catch-up above. Composing unlanded lanes directly into the alignment, and
especially through octopus merges, produces history the required check rejects.

If that has already happened, publish the exact qualified tree as one ordinary commit on the last
passing boundary (normally the owned-main catch-up merge), prove tree equality with the qualified
head, archive the original branch under `archive/`, and open a superseding pull request. The
[2026-10-07 republication](./t3-upstream-sync-20261003-ca7df394ed.md#republication-on-checkable-history--2026-10-07)
is the recorded example.

### Translation catalogs

The GT catalogs (`apps/{web,mobile,desktop}/src/i18n/translations/*.json`) are generated and keyed
by a hash of the English text, and Scient's extra keys sit between T3's, so a line merge
conflicts in nearly every catalog while only a handful of keys disagree. `.gitattributes` gives
them a key-by-key merge driver, `scripts/merge-i18n-catalogs.ts`, for upstream merges only: its
rules treat the incoming side as T3. No clone registers it. `start`, `extend` and `plan` pass it
with `git -c` to their one merge or simulation, so every other merge, rebase and
[owned-main catch-up](#if-owned-main-advances-during-the-alignment) keeps Git's line merge and its
conflicts. A clone where an earlier version saved the driver in Git config gets the line merge
too, with a message naming the `git config --remove-section` command that clears it.

The driver takes a change made on one side. It keeps a key T3 deleted, and a key Scient deleted
that T3 changed, because a dropped key loses its translations and the generator re-adds it in
English; the regeneration in [§5](#5-validate-progressively) removes it if the composed source no
longer uses it. A key Scient deleted that T3 left as it was stays deleted, as in Git's own merge:
Scient's regeneration dropped it because Scient's source no longer uses it. When both
sides changed a key, T3's wording wins unless the key's English text names a concept
[`scripts/i18n-scient-terms.json`](../../scripts/i18n-scient-terms.json) fixes for that locale and
Scient's wording uses the term while T3's does not. Output keeps Scient's key order with T3's new
keys after their neighbours, as `gt generate` orders them, in `vp fmt` layout. Scient-only locales
(Hebrew) are never merged key by key: they get Git's line merge. The driver exits 1, leaving Git's
line conflict, when ours or T3's side is empty or not a JSON object; only the base may be empty,
when both sides added the catalog.

Git runs no driver when Scient's catalog equals the merge base: it takes T3's file whole, which
drops the keys T3 deleted. `start` and `extend` change nothing there. They report each such catalog
with the keys it drops and Scient's values for them, which the driver would have kept; put back any
key the composed source still uses. A catalog T3 deleted or renamed (a rename, including a
case-only one such as `pt-BR.json` to `pt-br.json`, shows as a deletion) while Scient left it
unchanged is reported too; restore it from `HEAD` if Scient still ships that locale under that
name. When either side changed a catalog the other deleted, Git reports a modify/delete conflict.
With several merge bases the report checks nothing and says so; check every catalog T3 changed by
hand. Every catalog staged with content that is not a JSON object, such as conflict markers in a
one-sided change Git took, is reported as needing resolution.

Every catalog merge appends to `scient-i18n-merge.log` in the worktree's Git directory
(`git rev-parse --git-path scient-i18n-merge.log`; `start` and `extend` print the path): the keys
both sides changed with both values, the choice and the base, keys kept that one side deleted,
the report above, and incoming text that uses wording a Scient term replaces, for any key. Review
each disputed key and warning, change a translation where Scient's wording
should stay, and record the outcome in the receipt. Add a term to the terms file when a choice
should hold in later alignments. `node scripts/merge-i18n-catalogs.ts terms` lists catalog values
that still use replaced wording.

### T3 areas Scient replaced

Some T3 files are deleted because a Scient implementation replaces them, such as T3's web PDF
viewer, replaced by Scient's PDF reader (`apps/web/src/scient/pdf/`).
[`scripts/scient-replaced-upstream-paths.json`](../../scripts/scient-replaced-upstream-paths.json)
lists each deleted file under `remove`. `start` and `extend` keep those files deleted: they remove a
modify/delete conflict where Scient deleted the file, and a listed file T3 adds back, but only
while the staged and working copies are exactly T3's regular file: same content and Git mode, and
not a symlink or other file type in the working copy. A file edited during conflict resolution,
staged with other content or mode, or replaced by a link, stays for a person, with the reason printed. After an
upstream merge started another way, `pnpm alignment:replaced` does the same and prints the checklist.

The `review` patterns cover the whole area and never delete anything. An incoming file they match
that `remove` does not list, such as a new T3 helper a surviving file imports, is listed for a
person to classify: add it to `remove` if Scient's implementation replaces it, or keep it.

The fixes T3 makes there still matter. `plan` and `alignment:replaced` list the incoming commits
that touch a replaced area. Check each against Scient's implementation and record it in the
receipt as either "Scient's reader already does this (test: <file> › <title>)", naming a test that
asserts it (add one when none does), or "port: <what Scient needs>", with the port done in the
alignment or a linked follow-up. A performance fix to code Scient does not run is recorded with the
reason it does not apply.

### Release workflow

For each release commit listed by the plan, compare the incoming change with the actual
build, signing, update and publication steps. Check that `needs`, step IDs, outputs
and artifact names still resolve across both prepared and clean hunks. Preserve Scient's
release authority. Record the commit and decision with the evidence or reason in the
receipt before staging a prepared resolution. General CI still needs manual review.

### Help pages (`docs/user/`)

`docs/user/` is Scient's own public Help, published by the `website` repository. Scient rewrote
most of T3's pages and deleted some, so T3's wording is never the reference.
For every incoming T3 change under `docs/user/` (`plan` lists them by commit and page, marking pages
Scient's Help lacks):

1. Decide whether the behaviour the change documents applies to Scient after this merge.
2. If it does, update Scient's page in Scient's own wording and terminology ("Scient", Scient's
   settings names), or add the topic to the page Scient uses for it. Never paste T3's wording or
   document a T3-only feature, and never restore a page Scient deleted to take T3's edit.
3. Check whether the change reveals a Scient behaviour or Help gap, such as a Scient surface that
   differs from what T3 now documents or a Scient feature its Help never covered, and fix it or
   record a follow-up.
4. Record each decision in the receipt: the commit, the page, and "updated <page>", "not
   applicable: <reason>" or "follow-up: <link>".

When Git reports a conflict in a Help page, resolve it to Scient's page plus the applicable
behaviour, not to T3's text; a page Scient deleted stays deleted.

## 4. Audit protected seams

Every alignment explicitly reviews:

- Scient product labels, icons, protocols, package identity, and retained compatibility names;
- `scient-next` state roots, client persistence partitions, and migration history;
- retired projectless-thread cleanup and historical decoding, conversation forks, queue/steer
  semantics, Skills, Sources, voice, analysis, compute, PDF, LaTeX, rich chat, and content direction;
- provider inventory, model selection, agent awareness, system-installed and Scient-managed runtime
  paths, assisted sign-in/install/repair/update/remove/sign-out capabilities, and passive-probe safety;
- browser/preview authorization, file and attachment schemas, asset access, and old-client replay;
- MCP tool facts: a new or changed MCP tool declares its effect, approval and loading in
  `apps/server/src/mcp/ScientToolFacts.ts`. Regenerate the reviewed
  `apps/server/src/mcp/scientToolFacts.snapshot.json` with
  `vp test run apps/server/src/mcp/ScientToolFacts.test.ts -u` and review each changed entry;
- agent limits (principle 9): compare Scient's access checks, tool grants, approval prompts and agent
  instructions with T3's, including any the range loosens. Distinguish a tool preference
  from a permission boundary. Check what agents receive through each affected provider. Check Scient-only tools the range touches
  for limits people don't have. List each stricter limit in the receipt, with the owner's decision.
  Remove any without a decision, unless an `AGENTS.md` exception applies or `UPSTREAM.md` lists it
  as waiting for the owner. Report each exception to the owner with its evidence. If removal needs a check first, report that check and the next step;
- analytics allowlists and consent, provider identity, OTLP, and mobile release holds;
- Scient Connect's relay and hosted app, which are live: follow
  [Aligning with T3](../operations/scient-connect.md#aligning-with-t3) when a range touches them;
- service, updater, signing, notarization, tag, npm, stable/nightly, and publication authority; and
- contributor trust, workflow permissions, secrets, and supply-chain policy.

Provider-specific behavior stays provider-specific when the provider protocol differs. Shared
infrastructure should own repeated lifecycle mechanics, not erase capability differences.

### Keep Scient implementation outside upstream hosts

Keep Scient policy and scientific capability bodies in their existing Scient-owned modules.
An upstream-owned service, component, driver or contract should retain only the narrow import and
call/mount needed to compose that behavior. Mark both boundaries with paired `SCIENT-FORK:START`
and `SCIENT-FORK:END` delimiters appropriate to the file format. A single explanatory comment is
not equivalent to a paired region in the divergence inventory. Do not move a whole upstream
function or renderer merely because one branch is Scient-specific; keep its generic host logic
upstream and extract only the Scient decision or capability. The
[current separation map](./scient-fork-divergence.md#extracted-owners-and-host-mounts) names the
maintained owners and mounts.

Never copy a helper to establish a second owner: import the existing implementation. Consolidate
helpers only when their behavior is identical, including property-read order, short-circuiting and
error precedence. Similar-but-different provider policies remain separate. Delete code with no live
consumer instead of moving it, while preserving any assertion that also protects a live path.

Preserve genuinely consumed public or legacy import surfaces, including their types, with a marked
re-export when the existing surface remains part of the live contract. This is not permission to
restore retired aliases, compatibility shims or unused re-exports; migrate cutover callers and remove
their obsolete paths. Keep extracted boundaries on named concrete input/output or service-shape
types, rather than deriving a public contract from a helper's implementation return type. Avoid value
import cycles that read a binding during module initialization.

Preserve the semantic continuation, not just a copied body. Keep the original order of awaits,
currentness checks, side effects, error mapping, SQL writes and publication. An asynchronous helper
that checks ownership and then returns can introduce a scheduling boundary before the caller's
protected side effect; revalidate at the original side-effect boundary or retain that continuation
together. A synchronous same-stack helper call/return does not itself open a scheduling turn.
Capture the same mutable owner and read it at the same point; do not substitute a later snapshot.

On hot paths, extraction must not add Effect operations, generator/suspension wrappers or yielded
no-ops to inactive branches. Keep originally synchronous predicates synchronous. Even an
uninterruptible region does not make extra Effect steps scheduling-equivalent. Preserve lock order,
scope/finalizer ownership and live callback/ref identity, as well as React hook order, component
identity, keys and mount conditions.

For the declared extraction scope, reduce Scient implementation left inside upstream files and
aggregate added non-test source lines across that scope, while keeping scoped inventory debt nonincreasing.
Already-marked code can move out with zero debt before and after; strictly decreasing an already-zero
debt count is neither possible nor required. Record exact official/base/candidate inputs for the
comparison. Source-line and inventory findings measure different things; neither is behavior proof
or a blanket line budget. The existing inventory remains advisory unless its separate reviewed
activation procedure actually enables a ratchet.

#### Reproducible separation measurements

Count **Scient lines inside upstream files** as added non-test lines in `apps/` and `packages/`
files that exist at the exact official upstream snapshot. This is the host metric, not the total
size of all Scient-owned modules. Compare the same paths and exclusions at the extraction base
and candidate. The reproducible example below uses the historical separation interval recorded in
the [alignment receipt](./t3-upstream-sync-20261003-ca7df394ed.md); it is not a claim about the final
receiving tree or a change to the qualified upstream cursor. For another interval, replace `BASE`
and `CANDIDATE` with its full 40-character commit IDs and record all three inputs.

```sh
UPSTREAM=ca7df394ed8151fa77f856beefa90bc60a785d60
BASE=6ced7918d858ba35aec6b4f85d2ba6b2bf15436e
CANDIDATE=f835e5adf9b33725f20dcc92bc44c77ed0a8fcdc
for revision in "$BASE" "$CANDIDATE"; do
  printf '%s: ' "$revision"
  git diff --numstat --no-renames "$UPSTREAM" "$revision" -- apps packages |
    awk -F'\t' -v up="$UPSTREAM" '
      BEGIN { cmd = "git ls-tree -r --name-only " up " -- apps packages"
              while ((cmd | getline p) > 0) base[p] = 1 }
      $1 != "-" && ($3 in base) &&
      $3 !~ /(\.(test|spec|testkit|fixture)\.|\/(testkit|testUtils|fixtures|__tests__|e2e)\/)/ {
        lines += $1; files++ }
      END { print lines " lines in " files " files" }'
done
```

Pair that measurement with the existing
[divergence inventory](./scient-divergence-inventory.md), using the same full commit IDs:

```sh
node scripts/scient-divergence-inventory.mjs \
  --upstream "$UPSTREAM" --candidate "$BASE" > divergence-base.json
node scripts/scient-divergence-inventory.mjs \
  --upstream "$UPSTREAM" --candidate "$CANDIDATE" > divergence-candidate.json
```

For the declared separation scope, neither the host-line metric nor `counts["new-debt"]` may rise;
line reduction is expected while debt may stay zero or otherwise unchanged. `counts.marked` may
rise when an unmarked edit becomes a marked mount or fall when a marked implementation moves out.
Preserve reports and the comparison scope as structural evidence, not as new source-count tests,
automatic CI activation or behavioral qualification.

### Change upstream-owned lines only where it matters

Every changed line in a file that exists upstream is a future conflict. Change one only for:

1. text users see or agents receive as product copy: UI, errors, CLI help and output, MCP tool
   descriptions, injected notes, and `docs/user`;
2. user-typed or user-seen identifiers the owner chose, such as the `scient` command, `scient://`
   schemes, the `scient/` branch prefix, commit identity, process names and displayed paths;
3. a required behavior change, inside `SCIENT-FORK:START` … `SCIENT-FORK:END`;
4. the minimal test edit asserting one of the above, including fixtures and test titles that
   encode a Scient policy (a new Scient test is not an edit: it goes in the `.scient.` sibling,
   or, when it needs the file's private helpers, inside `SCIENT-FORK:START` … `SCIENT-FORK:END`); or
5. a comment the change would otherwise make false. Prefer a marker comment over rewriting
   upstream prose; if prose must change, change only the false words and never re-wrap it.

Classify a log by its consumer: operator-facing guidance counts as user-facing; debug and
diagnostic logs do not. Keep or restore upstream's exact text for everything else: comment
rewording, reflowed paragraphs, renamed locals, moved code or imports, cosmetic test titles and
fixtures, formatting, developer-only logs and diagnostics, and internal prose that is still true.
Telemetry and metric identifiers stay upstream's. Generated files are regenerated from their
sources, never hand-edited (§5). Never rename compatibility identifiers: environment variables,
headers, cookies, storage keys, package names, `t3.json` and file formats.

Add a `scripts/scient-brand-allowlist.json` exemption only when `brand:check` flags a retained
line. Make it narrow, with the exact path, line and rule plus a reason; the checker fails on stale
entries. Never exempt product copy.

## 5. Validate progressively

While composing, run focused tests for every touched contract and protected seam. Then audit the
entire staged diff for conflict markers, duplicated branches, stale product copy, accidental package
changes, and silently reintroduced upstream authority. Regenerate generated artifacts and lockfiles
from the composed sources; do not hand-edit generated conflict blocks. Once the source conflicts are
resolved, run `vp run i18n:generate` in `apps/web`, `apps/mobile` and `apps/desktop` (with
dependencies installed: GT reads types), then `vp run i18n:check` from the repository root. Generation drops the keys the
catalog merge kept that the composed source no longer uses and seeds new keys in English;
translate those, Hebrew included.

Before deleting superseded code, inventory Scient-added assertions and fixture or parameter
conditions, including those inside inherited upstream tests. Exclude only untouched upstream-only
conditions. Group the remaining promises by feature; mark a behavior **covered** only when a live
replacement test asserts its deciding conditions, and port real gaps. Test titles, file origin,
import reachability and test counts do not establish origin or equivalent behavior. Unresolved
Scient conditions block deletion of their only proving path.

Retire one dependency-cleared family at a time: preserve its needed helpers and readers,
confirm its replacement conditions, disconnect the old execution path, then remove its source
and obsolete tests in a compiling commit. Unrelated unresolved families do not create a global
deletion gate. Shared interfaces with multiple live consumers still require an atomic cutover.

Reuse genuine existing behavior coverage when it asserts the same deciding conditions; do not add
duplicate cases merely to make a retirement inventory look complete. Coverage of a historical
reader does not qualify live execution, and source structure does not establish app behavior.

Permanent tests must exercise consumer-visible behavior and its deciding boundaries, not read
upstream source text, count imports/files/lines or assert a relocated call's spelling. Retire
obsolete source-text/wiring guards rather than repin them to an extracted module. Keep genuine
behavior coverage and use source/locator review only as bounded structural evidence.

Hand back each completed family with its immutable commit/tree, scoped qualification and
[review results](../../AGENTS.md#verification). Preserve failed attempts and limits alongside the handback.
One integrator owns the receiving tree, index, final qualification and authorized app delivery;
isolated authors own only their reserved source or documentation paths. A draft or review in progress
is not an accepted input, and source acceptance does not advance the qualified upstream cursor.

The [Scient divergence inventory](./scient-divergence-inventory.md) records ownership drift.
Exact reviewed historical debt and unsupported-format exceptions are different inputs; neither
can waive missing objects, encoding failures or supported-language parser failures. Keep the
existing seam and upstream-provenance checks alongside it. Import reachability is an advisory
about code ownership, not proof that a test asserts a production guarantee.

### 5.1 Read an error count only when the syntax gate is open

`tsc` suppresses semantic diagnostics **program-wide** while any file in the program has a syntax
error. With one unparseable file, `tsc` reports zero type errors even in sibling files with
obvious mismatches. A "0 errors" reading taken while syntax errors remain means only that the
file parsed.

This is not theoretical. During the 2026-10 alignment several packages reported zero errors while
their program was semantically unchecked; when the last syntax error cleared in `apps/server`, the
same command went from "clean" to thousands of real errors. The marker count and the error count
were both correct and both misleading.

So, before quoting any diagnostic count:

1. Measure the syntax gate first, with an explicit error-class list. Do **not** use a `TS1[0-9]{3}`
   pattern — it also matches `TS18046`, a semantic code, and over-reports badly.
2. If the gate is open, the count is meaningful. If it is not, say "parses" and nothing more.
3. Re-check the gate after any bulk edit. One bad file silently invalidates every other number.

```text
grep -cE "error TS(1128|1135|1109|1005|1010|1011|1161|1434|1129|1110|1136)"
```

The same caution applies to `Cannot find module`: it reads zero while the gate is shut, for the
same reason. Treat "zero missing modules" as evidence only alongside an open syntax gate.

### 5.2 Zero conflict markers is not resolution

A file with no conflict markers can still be wrong. Concatenating both sides of a region removes
the marker and leaves the breakage behind — duplicated declarations, an orphaned block spliced
after a construct upstream replaced, or a comment left describing code that is no longer there.

Marker count, parse success, and semantic correctness are three different claims. Only the third
one is worth reporting as "resolved", and the only reliable way to reach it is the compiler.

When a region needs re-deriving, prefer the pre-resolution blobs over the concatenated text:

```text
git show :1:<path>    # merge base
git show :2:<path>    # ours
git show :3:<path>    # theirs
```

### 5.3 Structural hazards that recur on every alignment

Each of these cost real debugging time during the 2026-10 alignment and will recur unless the
check is written down.

**Duplicate wire strings defeat constant-based searches — historical V1/V2 collision.**
During the cutover, `ORCHESTRATION_WS_METHODS` and `ORCHESTRATION_V2_WS_METHODS` both mapped
`dispatchCommand` to the literal `"orchestration.dispatchCommand"`. A search for clients calling
the V1 constant therefore returned nothing even while the V1 transport was live: callers reached
it under the V2 constant's name. Those duplicate execution owners are retired; the lesson remains.
Before deleting a registration as dead, search the literal and inspect which body survives in the
handler map. One string can select only one body; deleting a duplicate silently chooses for you.

**Identical union tags cannot separate owners — historical V1/V2 collision.** The V1 and V2
command unions both declared `thread.fork` during the cutover. The tag alone could not distinguish
the payloads; routing had to inspect their fields. This is not a current dual-execution contract.

**Migration numbering drifts non-uniformly.** Upstream and the fork insert different migrations,
so the same logical migration can sit at a different id on each side, and the offset changes
along the tail. Never assume "migration NNN is the same migration on both sides". The fork's
ledger contract is pinned in `apps/server/src/persistence/Migrations.compatibility.test.ts`; a
test asserting ids must track **that** ledger, and the number in the filename and the asserted id
must agree. A name-based slot-collision check cannot detect a drift that changes what runs.

**A generated file shorter than both parents may be correct.** `effect-acp`'s generator now emits
two outputs — `_generated/schema.gen.ts` (ACP v2) and `_generated/schema-v1.gen.ts` (ACP v1).
Seeing v1 declarations "missing" from `schema.gen.ts` is the split working as designed. Check the
generator's output list before concluding anything was lost, and never hand-edit generated output
to make a count look better.

**A deleted test is only worth restoring if its behaviour still exists.** Before restoring a
deleted suite, find what it tested and whether that module was superseded. `threads-pagination`
was replaced upstream by a history-merge model (`mergeOlderHistoryIntoProjection`), so restoring
its 664-line suite would have tested a subsystem that no longer exists. Restoring the file would
have bought a green line and cost the reader a false assurance.

When a quality rule, shared UI API, or cross-client contract changes, resolve the merge and run the
**affected broad static check early** (for example web lint or affected-package typecheck), before
an expensive full test run. Group diagnostics by underlying contract and fix repeated patterns
coherently. A mechanical edit is safe only with exact preconditions and reviewed behavior; do not
silence a rule, widen an exception, or create a shared variant solely to make diagnostics disappear.
Use an existing generic variant when it preserves behavior. Put genuinely reusable appearance in a
small shared variant or size; keep feature-specific composition feature-owned. Check focus,
disabled, responsive, pointer, and dark/light behavior when visuals change.

Follow [Verification](../../AGENTS.md#verification) and run `pnpm brand:check`.
Use hosted CI for equivalent coverage. Choose additional local checks for risks the
merge introduces or coverage CI lacks, such as native startup on the affected OS.
For a broader local run, [`pnpm alignment:gates`](./scripts.md#alignment-gates-and-receipt-facts)
isolates the checks from live profiles. Use `--only` to select a subset.

Investigate failures. Record the revision, results and gaps, including skipped packages
or platforms. After a fix, repeat the checks it could affect. Shared contracts, test
setup and dependency changes can warrant a wider run. Required CI checks must pass
on the final candidate.

The four Scient seam commands now share one snapshot/diff implementation and their existing
manifests. During composition, run
`pnpm alignment:seams:check --base <owned-base-sha> --upstream-ref <official-target-sha>`;
add `--snapshot index` for staged content or `--head <candidate-sha>` for an exact commit.
Without `--base`, the result checks current locators only and explicitly does **not** audit a
changed-file diff. The local snapshot uses private temporary Git index/objects and includes
deletions and non-ignored untracked files. Reference snapshots under `.repos/` are counted but
not scanned as product code.

It also checks test placement, line by line: in a T3 test file, a test declaration with a
literal title (`it(`, `test(` and modifiers such as `it.effect(`, `it.skipIf(…)(`,
`it.each<T>(…)(` or a multiline `it.for([…])(`; not an `it.layer(…)(` suite) outside a
`SCIENT-FORK:START`/`END` pair (each marker a comment line that starts with it) is new when
that title occurs unmarked more often than in the base or at the newest T3 commit (the frozen
upstream, or a commit of official T3 history the change merges before recording it), so tests an alignment brings
from T3 are not new. Each unmarked test the change drops (a T3 test T3 still
has, one T3 added since the base, or Scient's own) offsets one new title as a retitle; a test
T3 deleted, a retitle an earlier change made, or one inside a region offsets nothing. New
titles beyond the offsets are `review-needed`, listed as candidates when an offset applied. A
title held in a variable, new rows in an existing `.each` table, a declaration line inside a
block comment, and a marker-shaped line inside a multiline string are beyond a line scan and
left to review.

The command reports `passed`, `review-needed`, `failed`, or `unavailable`; it proves neither
behavior nor ancestry. A moved locator is a review signal:
trace the new implementation and callers, update the manifest only after establishing the same
behavior, then rerun the behavioral tests. Never remove an assertion just to turn the gate green.
The existing per-feature commands, including CI entry points, now use this same implementation;
they are not independent fallbacks. If it needs repair, continue independent review, repair it
with equivalent evidence, and do not claim the affected gate passed prematurely.
The private index timestamp must not advance when copied: Git uses it to decide whether
same-size working-tree edits need a content check even when cached file stats match.

An ambiguous diff signal may have manifest-owned `diffSignalRefinements`: alternatives with a
`changed` expression and optional `fileContext` expression. After the original signal matches,
the `changed` expression inspects source lines with their `+`/`-` markers and the source
declaration after a hunk header's closing `@@`, excluding Git filenames and other metadata.
This retains ownership evidence when only a function body changes. Context is read from both
the base and candidate file, so unchanged imports and removed namespaces still identify a seam.
These rules apply only to the named `signal`; other signals retain their existing diff matching.
Base signals and refinement alternatives remain active when the candidate removes or narrows them.
Introducing a refinement requires positive boundary/removal fixtures and unrelated-domain negative fixtures;
it is matching precision, not a path exemption or a substitute for behavioral review.

An inherited guard that fails against a Scient divergence is evidence, not an obstacle. Change the
code it guards, or move its seed through a marked seam, but never widen what the guard assumes the
build does. In #678, a staged-peer test was taught that "the install adds peers". It stayed green
while every macOS and Linux package lacked `zod`, and only the release's start-up check caught it.
When the guard models packaging, prove the claim with the real artifact: Linux packaging in PR CI
starts the packaged server.

Run additional focused gates required by the range, including mobile native checks, release smoke,
provenance, migration, and provider seam tests where applicable. User-facing desktop behavior also
requires an isolated synthetic-state app from the exact candidate head and a proportional visual and
interaction review. Automated checks do not establish visual acceptance.

### Visual acceptance

For routine upstream alignments and their related fixes, the owner accepts the agent's visual
review of the running app. Record this acceptance and the review evidence in each affected PR.
Proceed without separate visual sign-off unless a major visual or product design decision needs
the owner's judgment. In that case, leave the affected change unmerged and explain the decision
in the report. Required checks, [review guidance](../../AGENTS.md#verification) and merge authorization still apply.

## 6. Record and review

Create a dated receipt under `docs/internals/` that records:

- exact owned base, previous official boundary, target, range, target tag, upstream merge commit,
  any later owned-main catch-up commits, branch, and disabled upstream push boundary;
- integrated behavior and any activation held behind a tested compatibility or policy gate
  (not omitted upstream commits);
- every meaningful conflict composition and any semantic issue found after Git's merge;
- the [catalog merge log](#translation-catalogs)'s disputed keys and terminology warnings, and
  what was kept;
- the [checklist](#t3-areas-scient-replaced) of incoming commits to replaced T3 areas, one line
  each;
- each incoming [Help change](#help-pages-docsuser) and its decision;
- protected-boundary results and temporary compatibility gates;
- exact verification performed, including skipped platform or live-provider checks;
- emerging upstream enforcement/deprecation debt, with a measured scope and follow-up condition
  when applicable; and
- the publication boundary.

Generate the boundary facts with `pnpm alignment:facts --merge <upstream-merge>` instead of
copying them by hand. After installing dependencies, run it again on the final committed
candidate. The advisory retention report compares the previous and new official trees
with the owned base and HEAD, including official extensions. Review shorter calls first,
then new omissions and shared edits. Use `--full` to include inherited differences.
Record a reason and evidence for significant signals in the receipt (equivalent,
intentional Scient behavior, fixed or tracked with a link).

The report checks differing JavaScript and TypeScript implementations in apps and
packages touched by T3, plus orchestration, provider, project and MCP paths between
touches. It compares tokens in named scopes and counts arguments to direct calls.
It ignores imports, comments, common branding, tests and translation catalogs.
Moved code or renamed locals can trigger it. Equal token counts can hide a change.
Always check behavior, including unsupported languages and client boundaries.

For an equivalent or intentional difference that would recur, add its printed ID to
`scripts/scient-alignment-decisions.json` as an object key with a value such as
`{"kind":"intentional","reason":"Scient owns this action in the reading controller. See its browser test."}`.
Commit the file and rerun. The ID covers the path, scope and differing token spans with up to three context tokens on each side.
A changed implementation returns for review. A changed enclosing function can also
reopen an earlier decision, so check it before reusing that reason.

Classify every new omission and shorter call before merging. Fix it, document the
equivalence or intentional difference by ID, or carry it forward. To export the committed
decisions plus outstanding scopes, run
`node scripts/scient-alignment.mjs facts --merge <upstream-merge> --pending > /tmp/alignment-pending.json`
using a fresh temporary path. Review that file before replacing the decisions file.
Keep a pending entry's key, ID, path and scope. Change its kind from `open` to `tracked`
and add a reason with an issue or receipt link when appropriate. Commit, rerun facts
and check for zero unclassified differences. An open entry records work left to review.
A changed difference needs a new review even in a tracked scope. Its previous reason
is shown for context. Open and tracked scopes
stay in the default report even on untouched paths, until the implementations agree or
an exact decision resolves the difference. Export again to prune resolved work. Review
renamed paths and scopes manually before removing their entries. Only committed
decisions count. The advisory report cannot enforce that a reviewer saved the export.

Tell reviewers about principle 9. A review finding that would narrow what agents can do must say so
and compare it with T3. If T3 allows it, or it's a Scient-only action people can do, report it to the
owner and don't apply it, whatever its severity, unless an `AGENTS.md` exception applies. Restoring
an owner-decided limit or one covered by an exception is allowed.

Once the upstream merge is committed, push it as a draft pull request so hosted CI runs while
local qualification and review continue, and read that first hosted result. Only after the
history-preserving merge exists and its gate passes should `upstream-state.json` and the current
pointer in `UPSTREAM.md` advance to that exact target and merge. Do not merge to `main`, publish, or clean the worktree until review and user acceptance
authorize those separate actions.

In `UPSTREAM.md`, identify the alignment's Scient pull request by number without describing whether
the PR is open, draft, or merged. Its current lifecycle is directly checkable on GitHub, and the
integration record should not need a follow-up edit just to keep that status current.

## Stop conditions

Stop and ask for a product decision when the clean composition would:

- expose a currently unsupported client or persisted-state contract;
- activate a release, cloud, mobile, telemetry, identity, or credential boundary (T3's changes to
  Scient Connect, which is already on, are not a new activation; a new hosted service or account is);
- remove an intentionally supported system-managed or Scient-managed provider path;
- require destructive user-data migration or reinterpret an existing migration;
- weaken a Scient-owned authorization, privacy, sandbox, or supply-chain control beyond what
  upstream itself now does (matching T3's agent access is never a reason to stop, unless an
  `AGENTS.md` exception applies); or
- demand a large Scient redesign rather than a bounded alignment.

When upstream itself changes an authorization, dependency or supply-chain behavior (a wider default
grant, a pre-release dependency, a new patch), adopt it by default and compose it with Scient's
mechanisms so Scient ends up no wider than upstream, except agent access, which follows
principle 9. Record the change in the receipt. Holding back
an upstream change of this kind is the decision that needs the owner, not adopting it.

A failing or unavailable platform check is reported honestly; it is never converted into success by
removing the gate. A temporary compatibility gate is acceptable only when it is explicit, tested at
both capability and command boundaries, documented with its removal condition, and simpler than a
partial rollout.
