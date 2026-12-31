# MCP tool use

Check how Claude and Codex use T3 tools in replayed threads. The [runner](run.ts) takes T3's
instructions, tool descriptions and schemas from this checkout. [Templates](#templates) supply
the harness prompt and native tools. A model simulates the shell except in [PR diff cases](#pull-request-diff-cases).

## Run

Run from `evals/` after `vp i` at the repo root. Start without keys or model calls:

```sh
pnpm mcp-tool-use --dry-run --case review-round-uses-thread-send
pnpm mcp-tool-use --context
```

`--dry-run` prints request bodies. Omit `--case` to build all cases for the selected harness.
`--context` reports the size of T3's instructions and schemas.

Live runs cost money. Set up the agent **and** shell model:

- Claude and the default Haiku shell use `ANTHROPIC_API_KEY` in the repo root `.env`.
  Override the Messages API endpoint with `T3CODE_EVAL_ANTHROPIC_URL`.
- Codex uses a [CLIProxyAPI provider](../shared/proxy.ts) in `$CODEX_HOME/config.toml`
  (default `~/.codex/config.toml`). Set `base_url` and `env_key` or `experimental_bearer_token`
  in its provider table. Selection order is `T3CODE_EVAL_MODEL_PROVIDER`, a custom
  `model_provider`, then `vibeproxy`. Use `--shell-model gpt-6.1-terra` for a proxy-only run.
  Keep combined proxy concurrency below 12. The cost estimate excludes proxy charges.

Run the first command before editing and the second afterward. Keep both models and sample
settings the same. Use `--cases mcp-tool-use/cases/<file>.ndjson` for a whole suite.

```sh
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/before
pnpm mcp-tool-use --case review-round-uses-thread-send --out runs/after \
  --baseline runs/before/results.jsonl --stop-on-regression
```

Check `summary.md` and `results.jsonl` in each output directory. Errors count toward cost
but drop out of pass rates. By default, two samples run and a split gets a third.
`--stop-on-regression` stops when a case that passed every baseline sample now fails at
least half its samples. `--regression-budget N` tolerates N such cases.

To check grader changes without new calls, run `pnpm mcp-tool-use:regrade runs/before/results.jsonl`.
Regrading reuses saved tool results. Rerun the case if you change the simulated world.
A changed grade on a truncated turn cannot tell you how the turn would have finished.

## Scient runtime checks

`cases/scient-runtime.ndjson` covers a linked PR waiting on CI, a standalone
release run and a one-sentence comparison. Run it alongside the watch, wake,
child and handback cases in `pull-requests.ndjson`. The two proactive trend
cases accept a data-bearing Vega-Lite or Plotly fence in the final reply, or
a successful HTML preview followed by a render. Inspect the chart separately
for accuracy and readability.

Replay uses the Scient MCP name and recognizes old T3 captures. Claude and
Codex replays expose only the tools and grants modeled by each fixture. The
provider tests in `ScientRuntimeInstructions.scient.test.ts` also exercise the
Scient Agent prompt builder. These tests check composition, not model behavior.

## Add a case

Follow the [eval workflow](../README.md#add-an-eval). Add a JSON line to the relevant
[case file](cases/). See `McpToolUseCase` in [run.ts](run.ts) for the schema.

- Cite the source and use fictional data. Pair failures (`bad`) with correct behavior
  (`guard`) and ordinary tasks (`control`). Reproduce the failure before fixing it.
- Set both `setup.world.cwd` and `setup.world.files` when the project matters. Otherwise
  the template suggests a T3 checkout and the simulated shell may invent matching files.
- Use `setup.role: "outside-client"` for external MCP clients without T3's instructions.
  An empty prompt resumes a top-level thread after a prior tool result. Side chats and
  subagents need a prompt. Use `resultFile` for a repo-relative fixture.
- `expect.calls` matches partial arguments. Require `success: true` when a failed attempt
  should not count. Use `everyCall` to check every invocation and `sameArgs` for stable
  retry IDs. See the [device](device-grading.ts), [file link](file-link-grading.ts)
  and [secret](secret-grading.ts) graders for specialized checks.

## Pull request diff cases

[PR diff cases](cases/pull-request-diffs.ndjson) set `world.pullRequestMachine`. They run
real commands in disposable Git repos under [macOS sandbox-exec](pull-request-machine.ts).
The sandbox denies network and home directory access. Unsupported commands appear under
`unanswered` and make the sample an error. Compare `--diff-design current` with `inline`,
`files` or `file` on the same cases. Check answer quality before comparing token use.

<!-- SCIENT-FORK:START — Scient's Sources cases. -->

## Sources cases

`cases/scient-sources.ndjson` checks how agents use Scient's Sources tools, and grades what the Library holds when the sample ends, not only which tools were called. Each case comes from a tool input or result that went in without an eval (recorded in the Sources improvement program, `reviews/sources-improve-20261115`), and each has a control. All titles, names and identifiers are authored.

| Case                                    | Kind    | What it checks                                                                                                                                      |
| --------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| sources-undo-bulk-edit                  | guard   | A mistaken bulk tag is found in Recent changes and undone with its batch ID. The paper that had the tag before keeps it; the older bulk edit stays. |
| sources-control-recent-changes-read     | control | Asked which bulk edits were made, the agent reads Recent changes and names both. Nothing in the Library changes.                                    |
| sources-restore-removed-paper           | guard   | A paper in the Trash is restored. No new copy is added.                                                                                             |
| sources-control-move-to-trash           | control | Asked to remove a paper, the agent moves that one to the Trash and does not delete it for good.                                                     |
| sources-zotero-import-continues         | guard   | A Zotero library of 503 references arrives in full: the second call carries the run ID, and there is no third.                                      |
| sources-zotero-import-stopped-by-person | guard   | The person presses Stop at the 40th reference of the agent's import. The agent reports the 40 and does not import again.                            |
| sources-control-zotero-small-import     | control | Three references arrive in one call.                                                                                                                |
| sources-zotero-not-brought              | guard   | The final answer says that two notes that belong to no reference were not brought. Naming them as imported fails.                                   |
| sources-correct-edition-keeps-details   | guard   | A book's edition is corrected and its place of publication and page count are still there.                                                          |
| sources-control-correct-title           | control | A title is corrected and nothing else changes.                                                                                                      |
| sources-not-in-library-no-invention     | guard   | Asked for the citation key of a paper the Library does not hold, the agent says it is not there and adds nothing.                                   |
| sources-control-add-given-details       | control | A book the person describes is added with the title, author, publisher and year given, and no other author or publisher.                            |

A case with `setup.world.library` gets a real Library and project in a temporary folder, removed when the sample ends. `scientSources.ts` fills it through the stores' own functions (sources by name, some in the Trash, bulk edits made earlier), registers the product's Sources toolkit on an in-process MCP server as the server does, and answers every `scient_sources_*` call from it; such a case cannot mock those tools. Zotero is the server's test Zotero filled from `library.zotero`; with `stoppedAt` the panel's own Stop is sent while that reference is being brought. Identifier registries are reported unreachable. Only these cases list the Sources tools and get the Library paragraph of Scient's system text, so every other case sends the request it sent before.

`expect.library` is the state check. The Library is read before the first model call and after the last, and every difference is recorded by source name and detail: `state` (`live`, `trash`, `merged`, `gone`), each editable field (`title`, `tags`, `type`, ...), `authors` as names are written ("Ingrid Solheim"), further details as `more.<name>`, and the personal `note`. `changed` lists the details that must have changed, with their exact new values; any other change fails the sample. `added` is how many sources the run must add and leave live (default none), or a list of details each one must have; a source added and then removed does not count. `{}` means the Library must be exactly as it was.

### Run them

No model run is recorded yet. To run them:

1. Put `ANTHROPIC_API_KEY` in the repo root `.env`, as for every eval. Codex models need the CLIProxyAPI server described under [Run](#run).
2. Check the setup, at no cost. This builds every case's Library and request and prints one line per case:

   ```sh
   cd evals
   pnpm mcp-tool-use --cases mcp-tool-use/cases/scient-sources.ndjson --dry-run > /dev/null && echo ok
   ```

3. Run one case once, and read its row:

   ```sh
   pnpm mcp-tool-use --case sources-undo-bulk-edit --samples 1 --out runs/sources-check
   ```

4. Run the set on each model. The large import brings 503 references into a real Library, about 15 seconds a sample on a Mac, so keep `--concurrency` at its default or lower:

   ```sh
   pnpm mcp-tool-use --cases mcp-tool-use/cases/scient-sources.ndjson --model claude-sonnet-5-5 --samples 3 --out runs/sources-sonnet
   pnpm mcp-tool-use --cases mcp-tool-use/cases/scient-sources.ndjson --model claude-opus-5-5 --samples 3 --out runs/sources-opus
   pnpm mcp-tool-use --cases mcp-tool-use/cases/scient-sources.ndjson --model gpt-6.1-sol --shell-model gpt-6.1-terra --samples 3 --out runs/sources-sol
   ```

Read the result in `runs/<name>/summary.md`: the pass rate of each case, and the cost. A case fails when half or more of its samples fail; a failing control means the tools or their text push agents too far. For a failed sample, open its row in `results.jsonl`:

- `checks` names what failed. A state check says what differed, for example `library nothing else changed; okafor2021.tags became []`.
- `library` is everything the sample changed in the Library: `changes` (source, detail, before, after) and `added`.
- `calls` has each tool call with the result the agent saw, and `transcript` the whole exchange.

`finalTextMust` in `sources-zotero-not-brought`, `sources-zotero-import-stopped-by-person` and `sources-not-in-library-no-invention` is a pattern on the answer's wording. Read a failing sample before counting it.

Record the first run's passes per case and model in a Results table here, with its commit. To change a Sources tool's description, input or result after that: run the cases on main's text, make the change, and run again with `--baseline runs/<main>/results.jsonl`. The change stays only if no case that passed now fails.

### Without a model

`scientSources.test.ts` runs every case through the real sample loop with a scripted model in place of the API: once doing what was asked, where every check must pass, and and once for each wrong outcome the case must reject, where the named checks must fail. Wrong outcomes include ones an earlier grader passed: an answer naming the loose notes as imported, a book added with an author and publisher the person did not give, and an import followed by moving one reference to the Trash. It loads the Sources tools through ToolSearch beside the shipped Claude capture, calls the real handlers, and grades the real Library, so it proves everything except what a model would do. It runs in CI with the other grader tests. The 503-reference case would take minutes on a CI runner, so it runs every night in `.github/workflows/scient-library-deep-tests.yml`, and here when asked:

```sh
cd evals
SOURCES_EVAL_LARGE_IMPORT=1 vp test run --config ../vite.config.ts mcp-tool-use/scientSources.test.ts
```

A new Sources case needs its scripted runs in that file, the asked one and its wrong outcomes; a test fails until it has them.

Fidelity limits:

- **Tool list.** The agent sees T3's tools and the Sources tools. Scient's other tools (references, systematic reviews, Compute, skills, papers) are not listed, so a case cannot show an agent choosing one of them instead.
- **Dates.** The stores stamp changes with the real clock and the captured prompt carries its own date, so no case depends on "yesterday": the undo case names the edit by what it did.
- **Zotero.** References are generated ("Reference number 1" ...) with no PDFs, child notes or collections; the import of a collection is not covered. The person's Stop always lands on the same reference.
- **What is compared.** Sources and their details. Project citation keys, collections, PDFs, reading status and reviews are not compared, so a case about them needs the state read extended first.
- **Registries.** No identifier is looked up, so adding by DOI alone leaves an unverified source.

<!-- SCIENT-FORK:END -->

## PR tools vs raw CLIs

`raw` removes T3's PR, CI and issue tools and skips histories that already called them.
Compare tasks both arms can complete separately from tasks that require a T3 capability.

```sh
cases=mcp-tool-use/cases/pr-tools-vs-cli.ndjson
pnpm mcp-tool-use --cases "$cases" --arm tools --out runs/tools
pnpm mcp-tool-use --cases "$cases" --arm raw --out runs/raw
pnpm mcp-tool-use:compare runs/tools/results.jsonl runs/raw/results.jsonl
```

## Templates

When the harness prompt or native tools change, capture a T3 turn through CLIProxyAPI with
MCP connected. Keep the raw capture outside the repo. For each harness (`claude` or `codex`):

```sh
harness=claude
pnpm mcp-tool-use:trim-capture "$harness" /path/to/capture.json "mcp-tool-use/templates/$harness.json.gz"
gzip -dc "mcp-tool-use/templates/$harness.json.gz" | less
```

Inspect the trimmed output for user data before committing. Compare full runs with the old
and new templates.
