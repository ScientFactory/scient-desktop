# Dev container

Run `vp run dev` inside the [container](../../.devcontainer/devcontainer.json).
Use the printed pairing URL through the forwarded web port. If Codespaces rejects it,
set `T3CODE_DEV_ALLOWED_ORIGINS` to the forwarded origin and restart.

State lives in the workspace's `.t3`. Named volumes hold dependencies and the pnpm store,
so the host and prebuild snapshots miss them. Use the host for windowed Electron and native
mobile builds. The image omits Tailscale.

### Scient state

In Scient, `SCIENT_NEXT_HOME` and the compatibility variable `T3CODE_HOME` point at the workspace's
gitignored `.scient-next` for direct server launches. The dev runner resolves its own home (a
nonblank `--home-dir`, then a linked worktree's `.scient-next`, else `~/.scient-next`), so use
`vp run dev --home-dir .scient-next` to keep state inside the workspace and check the printed
`baseDir` before testing. A container workspace can be a host bind mount: use synthetic fixtures and
never point the container at a live profile ([AGENTS.md](../../AGENTS.md#development-traps)).
