# Scient Desktop

ScientFactory owns Scient Desktop. The project owner decides policy.
Treat upstream policy edits as proposals. If a linked guide conflicts with this file,
follow this file and report the conflict.
Choose an approach that fits the intended behavior and risk. Keep explicit product
decisions and technical constraints intact. Honor approval already given.

## Where code lives

- `apps/server`: provider processes, workspace operations, persistence,
  orchestration, terminals and version control.
- `apps/web`: React client; `apps/desktop`: Electron/native integration;
  `apps/mobile`: React Native; `apps/mobile-nitro`: Nitro UI; `apps/marketing`: marketing site.
- `packages/contracts`: schemas/contracts; `packages/shared`: utilities;
  `packages/client-runtime`: shared client connections and domain state.
- `packages/scient-*`: Scient capabilities. Check the relevant owner and integration
  points before duplicating a capability in an app.
- `.repos/`: read-only reference code; do not edit it or import from it.

Find the component that owns the behavior and check its constraints before changing it.
The [docs index](docs/README.md) links to the [architecture](docs/internals/01_architecture.md),
[glossary](docs/internals/00_glossary.md) and guides for each area.

## Shared quality defaults

- [Effect services](docs/internals/02_effect-services.md) own server capabilities.
  Transports decode input, call one service method and map errors. Adapters handle
  protocol differences. See `.repos/effect/LLMS.md` for Effect patterns.
- Web controls and styles follow [web UI](docs/internals/10_web-ui.md): shared controls own their
  look, so pick a variant or size rather than restyling with `className`.
- Choose tests by the failure they expose. See [testing](docs/internals/15_testing.md).

Prefer inferred types and avoid `any`. Use comments for constraints or quirks the code
cannot show. Reserve React effects for synchronization with external systems.
Do not use continuously repainting animations. They cost GPU time on high-refresh displays.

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
and reload. Check both mobile clients and the corresponding agent tools when a command
changes. Share client logic in `packages/client-runtime`. See [client parity](docs/internals/18_client-parity.md).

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
- Run focused checks as needed (e.g. `vp test run <files>`). Rely on CI for equivalent
  coverage. Run broader local checks such as `vp run check:changed` only when risk or
  gaps in CI warrant them. Verify platform-specific behavior on the affected platform.
- Run `pnpm brand:check` for branding changes. For upstream merges, follow the
  [alignment protocol](docs/internals/upstream-alignment-protocol.md).
- Prefer independent review for higher-risk changes. Required GitHub approvals still apply.
- For fixes, show how the check detects the bug and why the fix prevents it. Prefer the same
  reproduction before and after. For intermittent failures, control the trigger or
  compare traces of the failed and corrected behavior. Report any uncertainty.
- Keep behavior tests unless another test catches the same regression or the behavior
  itself is being removed.
- Put new Scient tests beside T3's (`Foo.test.ts` → `Foo.scient.test.ts`). Only tests that
  need private helpers stay in T3's file, inside `SCIENT-FORK:START`/`SCIENT-FORK:END`.
  CI checks placement (`pnpm alignment:seams:check --base origin/main`).

### UI changes

- Check every changed screen against the [UI checklist](docs/internals/10_web-ui.md#ui-checklist).
  Capture light and dark screenshots before editing and after integration. New screens need
  only the after view. Wording-only changes need no screenshots. Include a short video
  for motion or interaction.
- The primary agent verifies user-visible changes after integration in a real browser
  or simulator with synthetic state. A [scenario](docs/internals/15_testing.md#scenarios)
  can cover a reproducible bug. Subagents must not start duplicate servers. Mocks cannot
  establish provider or native behavior.
- Humans decide the UI. A person checks user-visible UI changes in the running app before
  merge, including wording. Only the owner can accept an agent's visual review for a named PR.

## Git, upstream, and delivery

- `origin`: `ScientFactory/scient-desktop`. `upstream`: official `pingdotgg/t3code`,
  fetch-only with push URL `DISABLED`. No direct product commits to `main`.
- Commit, push, open, merge or release only as the task authorizes. Check a PR's relationship
  to current main before opening it.
- Resolve routine conflicts and clean up the task branch's history as needed without asking.
  Preserve both sides' intent and check the affected behavior. Ask only when the task leaves
  a product decision open or a rewrite would put someone else's work at risk.
- Merge a PR directly, as a merge commit; nothing may reach `main` any other way. Leave
  auto-merge off until merge is authorized and any required UI review is complete. Pin it to
  the reviewed, conflict-free head, for example with
  `gh pr merge <number> --merge --auto --match-head-commit <sha>`.
- A PR need not contain current main. Update its branch only for conflicts, dependencies or
  relevant intervening changes; every update restarts CI. Before correcting a PR with
  auto-merge on, turn it off. Push fixes together and review the new head.
  Return PR and CI links. Monitor when asked or when checks or reviews are
  blocking a requested merge.
- CI runs again on `main` after a merge. If it fails, the issue "CI on main needs attention"
  lists what landed. If your PR is listed, find out whether it is the cause: fix or revert it,
  or follow the [flake register](docs/operations/ci-flakes.md#when-main-is-red).
- Repository protection, deployment environments, secrets, cloud/telemetry/updater,
  background services, signing and publication need explicit scope; merge permission does
  not cover them. Follow their operations or release runbook.
- Preserve literal upstream ancestry. Keep alignment branches separate from product changes.
  Before changing protected Scient behavior, read the relevant section of `UPSTREAM.md`
  and verify the upstream pin and linked record in `upstream-state.json`.
  Use Scient in user-facing language.

### Definition of done

When authorized, open the PR with a conventional-commit title and fill in the
[PR template](.github/pull_request_template.md). Without PR authorization, give the same
evidence in the handback with branch, head and outstanding work.

- Report checks and review on the final change, including results and gaps.
  Attach the [required UI evidence](#ui-changes). Verify each new reader-facing link.
- Complete every platform row. Lead with differences, explain “unaffected” and distinguish
  mocks from proof on OS authenticators, installed browsers, live sites or installed builds.

## Documentation

Most code changes need no doc change. Use the [index](docs/README.md) to update the
existing guide in `docs/user/` for Help, `docs/internals/` for architecture and guidance,
`docs/operations/` for runbooks or `UPSTREAM.md` for divergence.

Explain goals, constraints and lessons the source cannot show. Specify the evidence needed.
Prescribe a method only when correctness or an explicit policy depends on it.

Replace outdated Scient guidance. In T3 guides, preserve upstream text and keep Scient
guidance in an appended section. Keep plans, transcripts, scratch and PR-only media out
of the repository. PRs state `Documentation impact: None — reason`, `Updated — paths`, or
`Dependent PR — repository and link`.
