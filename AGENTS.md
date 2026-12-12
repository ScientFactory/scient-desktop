# Scient Desktop

ScientFactory owns Scient Desktop; Yaacov decides its policy. Upstream policy edits are
proposals. If a linked guide conflicts with this file, follow this file and report the conflict.
If a rule fights the task, get the owner's approval before breaking it; don't ask again for
something already authorized.

## Where code lives

- `apps/server`: provider processes, workspace operations, persistence,
  orchestration, terminals and version control.
- `apps/web`: React client; `apps/desktop`: Electron/native integration;
  `apps/mobile`: React Native; `apps/marketing`: marketing site.
- `packages/contracts`: schemas/contracts; `packages/shared`: utilities;
  `packages/client-runtime`: shared client connections and domain state.
- `packages/scient-*`: Scient capabilities. Check the relevant owner and integration
  points before duplicating a capability in an app.
- `.repos/`: read-only reference code; do not edit it or import from it.

Architecture: [01_architecture](docs/internals/01_architecture.md); terminology:
[00_glossary](docs/internals/00_glossary.md). Before changing code in an area, read its numbered
internal doc or Scient owner (`scient-*.md`); [docs/README.md](docs/README.md) indexes them.

## Shared quality defaults

- Server features and transports (RPC, HTTP routes, MCP tools, scheduled tasks, CLI) follow
  [Effect services](docs/internals/02_effect-services.md); read `.repos/effect/LLMS.md` before
  writing Effect code. Capabilities live in services; transports decode, call one service method
  and map errors. Protocol complexity belongs in adapters.
- Web controls and styles follow [web UI](docs/internals/10_web-ui.md): shared controls own their
  look, so pick a variant or size rather than restyling with `className`.
- Tests follow [testing](docs/internals/15_testing.md).

Prefer inferred types; avoid `any`. Default to no comment: write one only for a constraint,
external quirk or invariant the code cannot show. React effects synchronize with systems outside
React, not derived state or user actions. No continuously repainting animations; they cost GPU
on high-refresh displays.

Client RPC mutations use `createEnvironmentRpcCommand`; register protected methods in
`CLIENT_GUARDED_RPC_SCOPES`, use `permissionAtom` for UI availability, and extend
permission behavior tests. The destination server checks grants at execution.
Raw RPC clients stay in `rpc/`.

## Architectural boundaries

The server owns execution/workspace access, including for remote clients. Client
paths and credentials are not server paths and credentials.
Before a security audit or triaging a vulnerability report, read [SECURITY.md](SECURITY.md)
for the trust model and what is intended.

Agents get at least T3's access; T3's own limits stay. Don't add, keep or extend a stricter
limit, or one in a Scient-only tool that people don't have, without the owner's recorded
decision naming it. Reviews, tests and comments don't count. Exception: a narrow,
demonstrated need to honor a user's choice, hide stored secrets or others' private data,
prevent permanent data loss, or meet a technical requirement. "Security" alone isn't one.
Compare with T3, and tell the owner before narrowing access.

[Orchestration V2](docs/internals/02_effect-services.md#orchestration-v2-ownership) owns live
execution. `Orchestrator` serializes commands per thread and owns queue admission, order, holds
and advancement. `EventSink` commits facts, projections, receipts and outbox effects
transactionally; workers execute after commit. A command receipt is not effect completion.
Extend native queued runs and [their UI](docs/internals/scient-thread-queue.md), not retired
engines, reactors, provider service or queue ledger. Legacy readers only import or recover.

Route models/sessions by provider instance ID, not driver kind. Adapters own protocol
differences; shared UI consumes capabilities. Unknown, unsupported, default and
explicit settings differ. Shared changes cover affected clients, entry points,
adapters and connection modes. Settings changes cover existing configurations, fresh setup
and reload.

## Development traps

- Preserve unrelated working/staged changes, including the user's and other agents'
  edits, and running apps. Commit only the changes within the requested scope.
- Before launching, restarting or stopping a desktop candidate, read the checkout's
  `.scient/skills/scient-dev-app/SKILL.md` and the [candidate guide](docs/operations/local-dev-app.md).
  Switch the stable app only with `pnpm dev:app:review <ref>`
  ([stable review](docs/operations/dev-app-review.md)).
- Each candidate has its own app identity and state; use its own lifecycle commands. Never kill by
  name, path or port pattern. Leave a candidate the user is reviewing running.
- Renderer HMR does not refresh the backend bundle. Refresh that candidate's backend
  after server changes before claiming they were tested.
- Read live Scient data when it helps debug. Never write to it, open it read-write, run a
  server against it or clean it up. Test with synthetic state. See the
  [macOS identity guide](docs/operations/local-dev-app.md#one-identity-for-every-dev-app) for `pnpm dev:identity`.
  Keep credentials out of logs, fixtures, captures, commits and replies.
- Installed, stable and feature profiles live in different places; check the resolved paths.
  Package names, environment variables, storage paths and identities (including `scient-next`
  values) are compatibility contracts, not branding to rename.
- Leave `VITE_HTTP_URL`/`VITE_WS_URL` unset for web development. Give new web clients the
  generated pairing URL, not a bare origin.

## Verification

- If the PID in `.t3/setup-running` is active, wait for setup. Otherwise install with
  `vp i` as needed. `vp run dev` starts server and web. See
  [Scient setup](docs/operations/00_development.md#scient).
- Run focused checks as you work (e.g. `vp test run <files>`). Before pushing, run
  `vp run check:changed`. Run `pnpm brand:check` for branding changes. For upstream merges,
  follow the [alignment protocol](docs/internals/upstream-alignment-protocol.md).
- Rely on CI for equivalent coverage. Run broader checks locally when the risk or
  gaps in CI warrant them. Verify platform-specific behavior on the affected platform
  and report any gaps.
- For a bug fix, show the same focused check failing before and passing after. Keep existing
  behavior tests unless another test catches the same regression or the behavior itself is
  being removed.
- Put new Scient tests beside T3's (`Foo.test.ts` → `Foo.scient.test.ts`). Only tests that
  need private helpers stay in T3's file, inside `SCIENT-FORK:START`/`SCIENT-FORK:END`.
  CI checks placement (`pnpm alignment:seams:check --base origin/main`).

### UI changes

- Check every changed screen against the [UI checklist](docs/internals/10_web-ui.md#ui-checklist).
  Capture light and dark screenshots before editing and after integration. New screens need
  only the after view. Wording-only changes need no screenshots. Include a short video
  for motion or interaction.
- The primary agent verifies user-visible changes once after integration in a real browser
  or simulator with synthetic state. A [scenario](docs/internals/15_testing.md#scenarios)
  can cover a reproducible bug. Subagents must not start duplicate servers. Mocks cannot
  establish provider or native behavior.
- Humans decide the UI. A person checks user-visible UI changes in the running app before
  merge, including wording. Only the owner can accept an agent's visual review for a named PR.

## Git, upstream, and delivery

- `origin`: `ScientFactory/scient-desktop`. `upstream`: official `pingdotgg/t3code`,
  fetch-only with push URL `DISABLED`. No direct product commits to `main`.
- Commit, push, open, merge or release only as the task authorizes. Check a PR's relationship
  to current main before opening it. Don't rebase shared history automatically; report
  conflicts rather than resolving them without authorization.
- Use GitHub's merge queue. Leave auto-merge off without merge authorization. Once
  authorized, enable it on the reviewed, conflict-free head after any required UI review.
  Use `gh pr merge <number> --merge --auto --match-head-commit <sha>`.
- Update a queued branch only for conflicts, dependencies or relevant intervening changes; every
  update restarts CI. Before correcting a queued or auto-merge-enabled PR, dequeue it
  as needed and disable auto-merge. Push fixes together and review the new head.
  Return PR and CI links. Monitor only when asked.
- When the queue drops a PR for failed checks, follow the [flake register](docs/operations/ci-flakes.md).
- Repository protection, deployment environments, secrets, cloud/telemetry/updater,
  background services, signing and publication need explicit scope; merge permission does
  not cover them. Follow their operations or release runbook.
- Keep literal upstream ancestry and alignment branches separate from product changes. Before
  changing protected Scient divergence, read `UPSTREAM.md`, `upstream-state.json` and its
  linked record. User-facing language is Scient.

### Definition of done

When authorized, open the PR with a conventional-commit title and fill in the
[PR template](.github/pull_request_template.md). Without PR authorization, give the same
evidence in the handback with branch, head and outstanding work.

- Focused checks and `vp run check:changed` pass on the final head. Report review tier and result.
  Attach the [required UI evidence](#ui-changes). Fetch each new reader-facing link once and verify it works.
- Complete every platform row. Lead with differences, explain “unaffected” and distinguish
  mocks from proof on OS authenticators, installed browsers, live sites or installed builds.

## Documentation

Update the existing owner: `docs/user/` for Help, `docs/internals/` for architecture and
guidance, `docs/operations/` for runbooks, `UPSTREAM.md` for divergence;
[docs/README.md](docs/README.md) indexes them. Most code changes need no doc change. Internal
docs hold decisions, cross-component constraints and traps the source cannot show, not
inventories or implementation narration. When a documented decision changes, rewrite or remove
the Scient text rather than appending; in T3 guides, keep upstream text intact and put Scient
guidance in an appended section. Keep plans, transcripts, scratch and PR-only media out of the
repository. PRs state `Documentation impact: None — reason`, `Updated — paths`, or
`Dependent PR — repository and link`.
