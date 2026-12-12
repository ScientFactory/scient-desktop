# Contributing to Scient Desktop

Follow [AGENTS.md](AGENTS.md) for code, verification and delivery. Product direction,
live-data migration, cloud or mobile enablement, signing and distribution need explicit approval.

## Developer setup

Clone `https://github.com/ScientFactory/scient-desktop.git` (on Windows use
`git clone -c core.longpaths=true https://github.com/ScientFactory/scient-desktop.git`).
Read [Scient setup](docs/operations/00_development.md#scient) before using the T3 instructions
in that guide.

For an isolated desktop app, follow the [quickstart](docs/operations/local-dev-app.md#contributor-quickstart)
and the [macOS](docs/operations/local-dev-app.md#daily-commands) or
[Windows](docs/operations/local-dev-app-windows.md) instructions. Keep the app running
during review. Never share keys or copy your installed profile into a worktree.

## Pull requests

- Keep to one problem. Use a conventional-commit title and fill in the
  [template](.github/pull_request_template.md), including all three platform rows.
- Follow the [UI checks](AGENTS.md#ui-changes).
  Wording-only changes need no screenshots. A human checks user-visible UI before merge
  unless the owner accepts an agent's visual review for that PR.
- Follow the [documentation rules](AGENTS.md#documentation). Keep [T3 merges](UPSTREAM.md)
  on dedicated branches separate from product changes.
