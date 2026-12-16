# Scient Desktop

[Scient](https://scientfactory.com/) is a desktop AI workspace for research and
development built by [ScientFactory](https://scientfactory.com/about/). Open a
project folder and work with AI agents on the papers, data, code and drafts
already in it.

**[Download Scient for macOS, Windows or Linux](https://scientfactory.com/about/#downloads)**
· [Getting started](https://scientfactory.com/docs/getting-started/)
· [Connect an AI provider](https://scientfactory.com/docs/providers/)

## Try a project

- [Compare three papers](https://scientfactory.com/guides/literature-review/) and check a claim against the original pages.
- [Run an analysis in Python](https://scientfactory.com/guides/data-analysis/) and see how one observation changes the result.
- [Write up the result in LaTeX](https://scientfactory.com/guides/scientific-writing/) and check the compiled PDF.

## Development and releases

This repository is the active Scient Desktop application and the sole source of
current desktop releases. It preserves the official T3 history while keeping
Scient-owned product behavior behind explicit seams. Release machinery does
not itself authorize publication: every release still requires an exact-tree
promotion, green source CI, native packaging and signing proof, and an explicit
publishing run.

Production packages use the canonical Scient installation identity. Existing
installations keep their `scient-next` data directory as a compatibility value;
the directory name is not current product branding and must not be changed by a
repository rename. Development builds remain independently named and isolated.

The exact donor base, safety envelope, verification, limitations, and rollback
are recorded in the
[D4 bootstrap record](docs/internals/scient-next-d4-bootstrap.md).
Contributor boundaries are in [AGENTS.md](AGENTS.md), and the continuing T3
relationship is in [UPSTREAM.md](UPSTREAM.md).

Maintainers can run the isolated **Scient (Dev)** application with
`pnpm dev:app`. The canonical installation, lifecycle, feature-worktree, and
recovery procedure is the
[local dev app runbook](docs/operations/local-dev-app.md). This development app
is never a publication source. Its identity, state, and protocol remain
separate from production.

## Scient persistence

Scient's native migration entry point is the versioned
[`orchestration-v2/scient-fork/scientMigrator.ts`](apps/server/src/orchestration-v2/scient-fork/scientMigrator.ts)
runner. Its ordered, transactional migrations use the separate `scient_schema_migrations` ledger;
they never consume or renumber the inherited T3 `effect_sql_migrations` ledger.
Immutable historical migrations remain compatibility owners, not live execution authorities.

V2 seeds its database from the original V1 database once, then reads retained historical facts
through import/recovery services. Current forks use V2 events, projections and outbox provisioning,
not the retired V1 lineage reactor. See
[legacy migration and recovery](docs/internals/scient-legacy-orchestration-migration.md) and
[Scient fork architecture](docs/internals/scient-fork-divergence.md) for these boundaries.

Use the maintained [development and verification guidance](docs/operations/00_development.md) and
[agent verification rules](AGENTS.md#verification), rather than commands for removed V1 suites.

The remainder of this README is inherited T3 product documentation. It remains
useful for understanding the host platform but does not describe Scient's
current public product or release status.

---

# T3 Code (inherited host documentation)

T3 Code is an "agent harness control surface". It enables control of the agents on your machine with a best-in-class mobile app ([iOS](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824), [Android](https://play.google.com/store/apps/details?id=com.t3tools.t3code)), [web app](https://app.t3.codes) and [Electron-based desktop app](https://t3.codes).

Works with your subscriptions on Claude Code, Codex, Cursor, Grok Build, OpenCode, Google Antigravity, and fx. If they're set up on your computer, T3 Code can control them.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork and build the editor that you want.

## Installation

> [!WARNING]
> T3 Code currently supports Codex, Claude, Cursor, Grok Build, OpenCode, Antigravity, and fx. Install and authenticate at least one provider before use:
>
> - Codex: install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`
> - Claude: install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login --claudeai`
> - Cursor: install [Cursor CLI](https://cursor.com/cli) and run `agent login`
> - Grok Build: install [Grok Build CLI](https://x.ai/cli) and run `grok login`
> - OpenCode: install [OpenCode](https://opencode.ai) and run `opencode auth login`
> - Antigravity: enable it in Settings, then use **Install Antigravity** and **Sign in with Google**. No CLI is required.
> - fx: install [fx](https://fx.sh) and run `fx login` on the machine running the T3 Code server ([setup guide](./docs/user/providers-fx.md))

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

Then run `t3` to start the server and open the local web app. `t3 service install` keeps it running in the background, `t3 update` moves to a newer release, and `t3 --help` has the full reference.

To try it once without installing, run `npx t3@latest`. It offers to install the `t3` command for you.

### Desktop app

Install the latest version of the desktop app from [GitHub Releases](https://github.com/pingdotgg/t3code/releases), or from your favorite package registry:

#### Windows (`winget`)

```bash
winget install T3Tools.T3Code
```

#### Windows (`scoop`)

```bash
scoop install extras/t3code
```

#### macOS (Homebrew)

```bash
brew install --cask t3-code
```

## Some notes

We are very very early in this project. Expect bugs.

We are (mostly) not accepting contributions yet. Small fixes may be considered. Big features will not be.

## Documentation

Full docs live in [docs/](./docs). There's no docs site yet.

- [Install and first run](./docs/user/install.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Keyboard shortcuts](./docs/user/keybindings.md)
- [Project settings](./docs/user/project-settings.md)
- [Appearance preferences](./docs/user/appearance.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Connect Claude Code, Codex, ChatGPT and other agents over MCP](./docs/user/outside-agents.md)
- [Keeping app and server in sync](./docs/user/updating.md)
- [Source control integrations](./docs/user/source-control.md)
- Multiple accounts: [Codex](./docs/user/providers-codex.md) · [Claude](./docs/user/providers-claude.md)
- [Run T3 Code as a background service](./docs/user/background-service.md)

Building from source? Start at [docs/internals/01_architecture.md](./docs/internals/01_architecture.md).

## If you REALLY want to contribute still.... read this first

### Install `vp`

T3 Code uses Vite+ so you'll need to install the global `vp` command-line tool.

#### macOS / Linux

```bash
curl -fsSL https://vite.plus | bash
```

#### Windows

```bash
irm https://vite.plus/ps1 | iex
```

Checkout their getting started guide for more information: https://viteplus.dev/guide/

### Install dependencies

```bash
vp i
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening an issue or PR.

Need support? Join the [Discord](https://discord.gg/jn4EGJjrvv).
