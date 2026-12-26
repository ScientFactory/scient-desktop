# T3 alignment through fac3d473ed6 on 2026-12-25

## Boundary

- Owned base: `70717f682bee79bc4ea0ce7c055cef51522152ee`.
- Previous official boundary: `07972e481983581b43f4036485981a8e95c46e80`.
- Frozen official target: `fac3d473ed6b5ae6ec8ae4960838fdfbffe8cdbc`, no tag at the target (nearest reachable: `v0.1.18-nightly.20261224.6746`).
- Range: 205 official commits, 937 incoming paths, 443 same-path overlaps with Scient, 153 initially unmerged paths.
- Literal integration merge: `8bd5db4fb1bc7cbd7e08bd9c1d649c7d0f7cf1db`, tree `54fa3b8ad8b117234a455b0c9018b501ed106184`; parents are the owned base and the frozen official target.

Branch `codex/t3-sync-fac3d473ed6-20261225`, Scient PR #1658. Only origin receives pushes.
The upstream push URL is `DISABLED`. The upstream pointer stays fixed at the target.

## User changes

- GitHub Copilot is a built-in provider with sign-in, usage and model choice, off until
  someone turns it on. It replaces the "coming soon" entry.
- Bitbucket Data Center joins the source control hosts.
- Sharing & access follows the settings filter, and its switches change every
  environment in scope.
- Mobile can add text generators and usage sources, hide and order models, import an ACP
  agent's own sessions, and update every provider at once.
- Storage cleanup frees installed packages in a worktree it keeps. A Codex conversation
  can make audio clips. HTML previews have the reply selection menu.

## Composition and fork footprint

- **Database.** T3's migration 182 is Scient 192 (`192_WorkflowStepMessage`).
- **Providers.** Take T3's sequenced snapshot source. Scient's overlays run before a
  snapshot is committed and `ScientProviderReload` uses T3's instance synchronization.
  Copilot takes its shown text, MCP server name and connectors through driver options
  composed in `CopilotDriverComposition.ts`.
- **Stop and delegated work.** Take T3's `canStopNativeSubagent` and add Oh My Pi and
  Scient Agent. Remove Scient's own copy. T3 now skips finished delegated children on
  Stop. A child with an open question or a result the parent never got still counts as
  work, because Scient settles it there. Take T3's rule that a workspace continuation
  is dropped once its run has ended, and that a steer with nothing to steer starts a turn.
- **Queue edits.** An edit reads only pending runs and their messages. The whole
  conversation's attachments are read only when a pending message has files.
- **Settings.** Take T3's shared link and access modules. Scient's account switch and
  host-owned Scient Connect are small hooks on them.
- **Preview.** Keep Scient's record of who acted last. T3's address bar signal feeds it.
  T3's mini player layout is taken. Its control bar measuring is not wired because
  Scient's control chip overlays the page.
- **Chat.** Take T3's thread lifecycle handling and drop `useActiveRunStop`.
- **File comments.** T3 now drops a comment when a reload changes the code it quotes. Scient
  applies a reload to the open editor in place, so the same rule runs there too, in
  `dropChangedFileComments.ts`.
- **Storage cleanup.** Scient frees only installed packages in a kept worktree. Tagged
  build caches stay, inside Scient's guarded removal.
- **Pull request tools.** Take T3's branch target, including its default to the latest
  created pull request. Scient refused that default when a branch name existed in two
  repositories, with no owner decision. Keep the `url` input.
- **Host tools.** A lazily loaded adapter now takes Scient's tools unless its driver says
  it cannot. Copilot had not opted in, so its first live conversation had none. Ten
  drivers no longer need their own flag.
- **Scient Connect.** The new switches for several environments use the choice the computer's
  own server keeps, so Off reaches one that is still connecting. While that computer has not
  answered, the change waits instead of unlinking around it. The phone apps still read only
  the tunnel, as before.
- **Custom models.** ACP agents list saved custom models again. They were missing on the
  web before this merge.
- **Keyboard.** Ctrl+Tab still moves between right panel tabs. T3's late defaults that
  gave it to threads are not added.
- **Agent access.** Decision A stands. The gateway, its OAuth client and the command relay
  stay unmounted, and Tools stays out of the settings navigation. Usage access that nobody
  answered for counts as allowed, for Copilot too. No new limits on agents.
- **Delivery.** Take T3's parallel light checks in the Lint job and add the brand
  check. The typed format and lint step and `release.yml` stay Scient's.

## Catalogs

T3's strings were reused with the product name changed. The Hebrew entries were written
for this merge.

## Replaced T3 areas

- 22f4e759750, port: `macGuide.ts` declares the page language.
- 780205d0c7c, mini player layout taken. Control bar measuring does not apply to
  Scient's overlaid control chip.

## Help pages

- b76bd8b5cb0, added `providers-copilot.md` and updated `install.md`, `managed-policy.md`, `permission-modes.md`, `providers.md` and `tools.md`. `faq.md` and `subagents.md` do not exist here, and `providers-acp.md` has no list of built-in providers to extend.
- e9754a4dd64, updated `install.md` and `providers-copilot.md` for sign-in and sign-out.
- 68ad1269c9d, updated `providers-copilot.md` and `usage.md`.
- e2a2620b4bc, updated `source-control.md` for Bitbucket Data Center.
- 6c175f2dd20, updated `background-service.md`.
- 27c5eb91c0d, updated `composer.md` for HTML previews.
- e7dfcf9f5fe, updated `composer.md` for the mobile model list.
- ba148309d80, not needed: a comma in a heading.
- 0b332e66183, updated `project-settings.md` for installed packages only.
- 40df9a63c7f, updated `providers-acp.md` for native sessions on mobile.
- f4b9d9a3f13, updated `providers-claude.md` for scheduled task compaction.
- 8223d27a9db, updated `providers-codex.md` for audio clips.
- 4b537877100 and a8f3f4c6b94, updated `remote-access.md`.
- 8d5a44d5aae, updated `text-generation.md` for mobile.
- 20bf2085eed, updated `thread-sidebar.md` for merged threads an agent holds open.
- 147bda08a5d, 5ca8d2fc149 and ab6ef70322b, updated `updating.md`, with a section for the refused update.
- 9276d62a112 and 9dc2ec137e4, updated `usage.md`.

## Verification and publication

- On macOS arm64 all 65 workspace type checks, lint, Knip, branding, catalogs, seams and
  formatting passed. The web unit projects and the package, mobile and desktop suites
  passed. Windows, Linux, physical mobile devices and live Copilot accounts were not
  exercised locally.
- See PR #1658 for review evidence, the running-app check and hosted results.
- No release, signing, manual deployment, telemetry change or mobile publication is
  authorized by this record. Main pushes trigger the existing Scient Connect workflow.
  Check the deployment and service health after landing.
