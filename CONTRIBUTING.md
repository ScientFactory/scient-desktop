# Contributing to Scient Desktop

See [AGENTS.md](AGENTS.md) for engineering guidance. Product direction,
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
- Show how you [verified the change](AGENTS.md#verification) and what remains
  unproven. CI can cover the broader checks it already runs.
- For user-visible changes, include the [UI evidence and review](AGENTS.md#ui-changes).
  Wording-only changes still need review even though screenshots are optional.
- Follow the [documentation rules](AGENTS.md#documentation). Keep [T3 merges](UPSTREAM.md)
  on dedicated branches separate from product changes.
