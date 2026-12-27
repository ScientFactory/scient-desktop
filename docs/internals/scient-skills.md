# Scient skills core

Status: built-in, user-added (personal), project-owned, and add-on (Scient plugin
bundle) skill management implemented.

## Purpose

Scient skills are reusable agent instructions and resources selected by the
user or by an initialized Scient project. A skill is data, not authority. It
cannot install software, grant a tool, reveal a credential, start a process, or
widen a provider session's permissions.

This core stays independent of the add-on system that delivers skills.
Declarative Scient plugin bundles (see
[Scient Extensions](scient-extensions.md#scient-plugins)) contribute immutable
skill releases; installation, enablement, and removal stay with the plugin
registry, while activation stays with the skill policy described here.

## Skill contracts

### Reviewed releases

Every Scient-managed release is a reviewed directory containing:

- `SKILL.md`, following the current [Agent Skills
  specification](https://agentskills.io/specification);
- `scient.skill.json`, carrying Scient's stable ID, exact SemVer, presentation
  category, category description, and order, supported activation scopes,
  default invocation policy, and origin; and
- optional `scripts/`, `references/`, `assets/`, or other bounded resources.

The loader rejects symlinked roots or entries, non-regular files, malformed
metadata, loose versions, oversized files, excessive file counts, and releases
whose Agent Skills name does not match the directory name. It snapshots every
byte once, computes a digest over sorted paths and contents, and serves later
resource reads only from that private snapshot. Invalid or duplicate releases
are quarantined independently and cannot prevent a healthy release or the
server from starting.

A name follows the [Agent Skills](https://agentskills.io/specification) rule, as Scient Agent
reads it (`isSkillName`): 1 to 64 lowercase letters and digits of any script (`résumé`, `数据`),
with single hyphens between them. The name and its directory are compared in one Unicode spelling
(NFKC), which is also the one Scient lists, saves and looks up. A personal skill's folder is found
by that name, so on Windows and Linux one spelled another way is reported with the name to give it.
`$name` in a message takes such names too; after another currency sign only ASCII ones, so that an
amount such as `¥一百` stays text.

`allowed-tools` is preserved as informational Agent Skills metadata. Scient
never converts it into authority.

### Project-owned skills

An initialized Scient project may contain mutable skills at
`.scient/skills/<name>/SKILL.md`, with optional bounded resources beneath the
same directory. The frontmatter name must match the directory. Project-owned
skills must not contain `scient.skill.json`: stable release identity,
presentation metadata, scope, and origin are derived by Scient from the durable
project identity and directory name instead of being accepted from mutable
project files.

Discovery is read-only and limited to the current app-known project or
worktree. Scient does not scan ordinary folders or provider-native roots. Each
valid skill is snapshotted independently; invalid entries, symlinks, name
collisions, and reserved manifests are withheld with diagnostics. Per-skill
limits are supplemented by project-wide directory and snapshot-memory bounds.
Creating a valid project skill requires no registration step and makes it
available on the next turn.

### Personal skills

A personal skill is one the user added, or an agent saved for them. Each is a
mutable folder in `<stateDir>/skills/<name>/`, loaded with the project-skill
checks: `loadPersonalSkillRelease` derives id `personal.<name>`, version
`0.0.0`, origin `personal`, scope `user` and policy `automatic`, and refuses a
`scient.skill.json`. `loadPersonalSkillCatalog` checks each folder on its own,
skips names starting with a dot (Scient's in-progress folders), and caps the
catalog at 200 skills and 100 MiB.

`PersonalSkills` (server) re-reads the folder when its file signature changes
(every list and every turn plan asks) and publishes it to the registry through
`replacePersonalReleases`. Scient and add-on skills keep their names: the
registry keeps every personal skill on disk and recomputes which are withheld
whenever personal skills or add-ons change, so enabling a plugin with the same
name withholds the personal skill (`personal-skill-collision`) and disabling it
brings the personal skill back. Reading the folder and changing it share one
lock, so a turn never sees a skill mid-save; a folder that fails the checks is reported as
`personal-skill-invalid` with its absolute path, so Settings can show it with
what is wrong.

Every write goes through one atomic folder swap: files go to a hidden folder,
the previous version (or the fact that the skill is new) moves to
`<stateDir>/skill-history/<name>/<time>-<created|replaced|removed>`, and the
new folder takes its place. Undo restores the newest entry (a new skill is
removed); the last ten entries are kept. A save whose final rename fails puts
the previous folder back. Saves that would pass 200 skills or 100 MiB are
refused before anything is written. `<stateDir>/personal-skills.json`
records each skill's source label, last change and whether the user or an
agent made it.

**Adding.** `skills.personal.inspect` reads a file, folder, archive (`.zip`,
`.skill`), web address or pasted text into candidates. A candidate is `ready`
after the fixes Scient can make on its own (`prepareSkillDocument`: a missing
or unusable name taken from the file name, a byte-order mark), or
`needs-agent` with a plain reason (no header, no description, no
instructions). A Scient plugin folder (`scient.plugin.json`) always answers
`none`, so the plugin installer keeps its skills and connectors together.
Other folders are searched four levels down for `SKILL.md`; a folder with no
skill but a connector marker answers `none` so the connector path handles it.
A folder mixing standalone skills and connectors adds only the skills. Web addresses are classified by `webSkillSource`: GitHub
repositories, folders and `SKILL.md` links download the repository archive;
`.zip`/`.skill` and `.md`/`.txt` links download directly; anything else is
`none` and goes to the URL connector form. Downloads are capped at 50 MiB
(archives) and 1 MiB (text); archives skip links and clutter and refuse paths
outside their folder. Candidates are staged in memory for an hour;
`skills.personal.add` writes the chosen ones. Material for an agent stays in
`<stateDir>/skill-drafts/` for a week.

**Activation.** The registry's default for origin `personal` is active, and
`preferenceKey` binds a personal skill's choice to its stable id, not its
digest, so edits keep the user's on or off. A newly created skill is set
active explicitly, so re-adding a removed one starts on.

**Agent tools.** `scient_skill_save` takes a skill's files (text, by content,
not a path, so sandboxed and remote agents can use it) and runs the same
checks; `scient_skill_read` returns every file of one personal skill. Both are
thread-scoped and need the `skills:write` grant, which every provider session
receives. A save reaches agents from the next turn. The built-in
`scient-skill-authoring` skill tells agents to use them.

**Other agents.** `skills.personal.importable` lists `SKILL.md` folders in
`~/.claude/skills` (or `CLAUDE_CONFIG_DIR`), `~/.codex/skills` (or
`CODEX_HOME`, skipping `.system`), `~/.cursor/skills` and `~/.agents/skills`.
Adding one copies it through the normal inspect and add path.

**Analytics.** Each inspect, add, save, remove, undo and export records one
`feature.used` (`skills.personal.<step>`) when it ends, with `trigger` (user or
agent), `outcome`, `durationMs`, and on failure `failureClass`: the
`reason` code every `ScientSkillManagementError` from these steps carries
(`PersonalSkillFailure`). Inspect and add also record `variant`, where the skill
came from (`folder`, `zip`, `skill-file`, `document`, `text`, `web`, or the
other app's id when the path is in its skills folder), and counts found, ready
and added; save records `created` or `updated`. A web source on a public code
host adds `publicSource`, its host and path without scheme
(`publicSkillAddress`); Scient downloads without signing in, so a download that
worked was public. An address with a query is left out, since a query can carry a
token. Skill names, paths and text are never recorded. Loading a
skill records `skills.load` with the name only for Scient's own skills, and
the web records opening the add dialog and each agent chat it starts
(`skills.personal.agent_chat`: finish, rename, improve or fix).

### Add-on releases

A plugin bundle lists Agent Skills directories in `scient.plugin.json`
(`contributes.skills`). Each directory is a reviewed release: it must carry
`scient.skill.json` whose `origin` is
`{ "kind": "addon", "addonId": <plugin id>, "addonVersion": <plugin version> }`,
matching the plugin exactly, so a release keyed as `addon:<id>@<version>`
cannot be claimed by another bundle or version. The plugin registry
(`apps/server/src/scient/extensions/plugins/ScientPluginRegistry.ts`)
snapshots the whole bundle once, rejects symbolic links, non-regular files and
oversized bundles, digests sorted paths and contents with the release scheme,
copies the bytes into `<stateDir>/scient-plugins/<id>@<version>-<digest12>/`,
and loads each skill from that in-memory snapshot with the same release loader.
On restart the installed copy is re-read and must match the recorded digest;
a changed copy is withheld with a diagnostic.

Only enabled, verified bundles publish their releases to the skill registry,
which replaces the full add-on set atomically. A release whose id or name is
already registered by Scient or by another plugin is refused at install and
withheld by the registry. Add-on releases appear in **Settings → Skills** under
their manifest category with origin `addon:<id>@<version>`. They are never
active by default: shipping defaults apply only to `scient` origin, and a
bundle cannot declare itself active. The user activates them exactly like a
built-in, but that preference is bound to the exact release (id, version and
digest): a plugin upgrade, or a reinstall whose skill bytes changed under the
same versions, needs a fresh activation.
Disabling a plugin withholds its releases from the catalog and from turn
scopes while keeping the user's preference; removing it deletes the installed
copy.

## Identity and activation

A delivered release is selected only by the exact tuple `id`, `version`,
`origin`, and SHA-256 digest. There is no implicit latest-version resolution in
the runtime authority boundary.

Scient-owned shipping defaults live beside the built-in catalog rather than in
portable skill manifests, so an add-on cannot declare itself active. Personal
preferences store an explicit active or inactive decision plus invocation
policy. The effective policy is the user preference when one exists, otherwise
the Scient-owned shipping default. For `scient`-origin releases a preference
follows a stable skill ID, so a trusted Scient app update preserves user
intent; every other origin binds the preference to the exact release (id,
version and SHA-256 digest), so changed add-on bytes never inherit authority,
even when their origin string is unchanged. Every turn still authorizes the
exact current release.

For reviewed releases, the manifest declares whether a release may be activated
at `user`, `project`, or both scopes. Scope is independent from release origin:

- user activation is stored in the app-private `scient-skills.json` policy;
- project activation is declared in `.scient/skills.lock.json`; and
- project activation is effective only while an app-owned trust receipt still
  matches the project identity, resolved root path, and exact lock-file digest.

Project-owned skills use a simpler local-project policy. A newly valid skill is
active with automatic invocation by default. The user can change it to
explicit `$name` invocation or deactivate it. These preferences are app-private
and keyed by durable Scient project identity plus skill name, so they follow
the same project across worktrees while discovery always reflects the current
checkout. Returning a skill to automatic remains a durable user choice.

Reading a folder or an absent lock is zero-write. Writing a lock and trusting
it are separate explicit actions. Editing the lock invalidates the existing
trust receipt. A project-owned skill cannot shadow any Scient-managed name; it
is withheld until renamed. Provider-native locations such as `.agents/skills`
are neither scanned nor copied; Codex and Claude continue to own their native
skill systems.

## Provider-turn delivery

At the start of every turn, the server snapshots personal activation, the
current project/worktree lock, and current project-owned skill files. A policy can allow agent selection
(`automatic`) or require the user to name the skill (`explicit`). Activation
controls availability; it does not itself invoke the skill. A running turn
keeps its immutable snapshot, while activation and policy changes apply to the
next turn without restarting the provider session.

For supported adapters the existing authenticated Scient MCP session receives:

- the `skills:read` capability;
- the exact immutable release objects visible in that turn; and
- `scient_skills_list`, `scient_skill_load`, and
  `scient_skill_read_resource`.

Every provider session also receives `skills:write` and the thread-scoped
`scient_skill_save` and `scient_skill_read` for the user's own skills.

Muse uses its native session-MCP configuration for this scoped delivery, with a
host-issued bearer and an explicit native grant. Disabling MCP or lacking that
grant withholds the skill channel. Its SDK has no private system/developer
instruction seam, so Scient awareness rides the first turn of a session and is sent
again only when it changes.

Supported providers keep the authenticated skill transport available with an
empty initial scope marked `pending`. Immediately before a turn, the server
atomically replaces that scope with active automatic skills plus active explicit
skills selected as `$name`. The replacement records whether planning completed
or had an inspection failure, plus a digest of the effective visible releases
and invocation policies. This digest is freshness metadata only; it does not
grant access. Unselected explicit and inactive skills are absent from both the
agent-facing list and the MCP allowlist. Agent-facing discovery uses the
canonical Agent Skills name and never asks the model to reconstruct internal
versions or digests. Load and resource calls resolve that name only within the
current scope, then the server reads the exact immutable release snapshot bound
to that turn rather than a newer global catalog or mutable filesystem state.
Conflicting active names are withheld rather than resolved ambiguously. Every
handler checks the capability and exact turn allowlist. Loading returns
instructions and resource metadata; resources remain separate and are read on
demand.

Shared context validation precedes scope replacement. A request rejected by
that validation leaves the previous scope intact. Optional catalog discovery
may be omitted to fit the allowance; user input and selected-skill instructions
remain whole.

The list result distinguishes a `pending` initialization scope, a `complete`
prepared scope, and an `incomplete` scope whose activation inputs could not all
be inspected. Only a complete prepared scope can report an authoritative empty
turn catalog. Partial results never imply that no other Scient skills are
available. This metadata is calculated and returned with the existing per-turn
scope; it is not persisted as a second catalog or cache.

Every built-in provider has implemented skill transport through Scient's
authenticated MCP session. Codex, Claude, Droid, Scient-managed OpenCode,
Pi, Oh My Pi and Scient Agent receive awareness privately; Antigravity, Cursor,
ACP registry agents, fx and Kiro receive it in their wrapped first-prompt
instructions, and Muse with its first turn (see [Provider architecture](./scient-providers.md#scient-awareness)). Transport support does not
establish spontaneous model discovery or equal task quality across providers.
An externally managed OpenCode server does not
receive Scient's per-session MCP connection and is therefore unsupported for
this path. Each nonempty non-command input turn with actual `skills:read`
capability appends a turn note to provider input. The first such turn of a
provider session, and the next turn after the automatic catalog changes, lists
every eligible **automatic** skill as `- name: description` (the descriptions are
what a model needs to recognise a relevant skill). Each full list ends with a
reminder to compare the request with those descriptions, use the provider's
exact Scient loader when a skill fits, and proceed unaided when none fits.
Only the full list carries this reminder. Later turns of the same
provider session say the list is unchanged, give its count and digest, and point
to `scient_skills_list` if that list is no longer in view (for example after
compaction). A new provider session (restart, resume in a new process, provider
switch) and a server restart send the list again. A turn that went out without
its catalog text (the size fallback below) does not count as delivered. The list
never carries instruction bodies, paths or release identifiers, and unselected
explicit-only, inactive and conflicting skills are absent from it as from the
scope. Past a 16 KiB allowance the note says the catalog is too large to list and
asks the agent to search before choosing how to work; it never truncates the
list. A complete empty scope still says that no list call is needed, and an
incomplete scope lists the skills it knows and says others may exist.

PR #322 removed an earlier per-turn index to save bytes and relied on a tool-first
contract: the agent was to call `scient_skills_list` before substantive work. A
November 2026 skills lab (about 600 unprompted runs) showed that this works for
some models and fails for others: Codex Sol listed in 144 of 147 runs, Luna in
113 of 182, Claude Opus in 78 of 145, and Claude Haiku in 11 of 128. Naming the
skill fixed loading on every model, so the missing piece was routing information,
not transport. Claude also defers MCP tools behind ToolSearch; the list and load
tools are therefore marked `anthropic/alwaysLoad`, as Scient Agent already keeps
them in its essential core. Provider-native skills remain separate from this Scient scope.

An explicitly selected skill receives only a small turn-local loading instruction
with its exact name and provider-projected loader. This selection signal still
travels as server-appended provider input, not as a private system message; it
contains no descriptions, full skill bodies, or unselected names and does not
alter the message stored in the conversation. It preserves direct loading even
when fork/context serialization obscures the original `$name`. Removing this
remaining selection signal requires a proven per-turn provider-native delivery
mechanism, not a session restart or a fabricated tool result. **Only with $name**
remains enforced by omission from the scope, not by a secondary discovery denial.

### Discovery and explicit selection

The capability foundation carries explicit `selectedScientSkillNames` from
the composer through turn commands/events, the durable queue and provider
preparation. It is collected before appending selected context; provider text,
fork history, citations, terminal output and attachment/SnapShot descriptions
are not scanned for `$name` authority. Inline context-reference labels are also
excluded from Skill/mention tokenization: a filename or terminal label containing
`$name` is still data, not a newly selected Skill. The server still intersects names with
the current eligible immutable releases. Missing metadata means no explicit
selection; older callers must supply the optional field to invoke explicit
Scient Skills. Fork/bootstrap formatting
does not replace or infer this metadata.

Plan approval derives selection only from the actual follow-up draft. An empty
composer approving an assistant-generated plan supplies no new explicit Skill
selection, even if that plan names Skills.

Web queue edits restore a versioned raw composer/context snapshot through the
existing draft journal; they do not put captured terminal/preview/review text
back into the selection source. Older queue edits with `$names` but no such
snapshot are preserved and reported as requiring a newly composed selection,
not guessed. The two mobile outbox start producers collect names from their
stored raw composer text before server augmentation. This is source/test
coverage, not fresh native mobile or provider-device qualification.

The final provider-input character bound is checked after attachments, the skill
note and explicit selection orientation are prepared. If the turn does not fit,
the skill note is dropped first (selected-skill instructions stay).
Over-limit requests report that nothing was sent;
they neither silently omit selected attachments nor replace the current Skill
scope. The bound is not a model-token or full-conversation budget. Combined
fixtures cover attachment identity, capture text, citations, context blocks,
fork wrapping, explicit scope and exact character-boundary cases. Real-provider
task quality, loaded resource/result cost and compaction remain separate proofs.

The automatic index carries names and descriptions only; instruction bodies and
resources never appear in provider input and are loaded separately. Selected
names add their loading instructions.

`scient_skills_list` accepts `{}` to browse one page. Optional `query` matches all supplied
terms against name and description; `offset` and `limit` browse deterministic
pages (20 entries by default, at most 50; a larger `limit` returns a 50-entry page rather than
an error). `total` counts entries in the returned view and
`nextOffset: null` means the last page. Search is within the current authorized
turn, not a global catalog, installer, native-provider search or new grant.
On a keyword miss, the tool returns a bounded browse page with an explicit hint,
not an empty result that could be mistaken for no applicable guidance. `total`
and `nextOffset` then describe the browse view; retaining the query or omitting
it continues the same deterministic order. A complete empty prepared scope is
reported as empty; pending or incomplete discovery explicitly says the empty
response is not authoritative. This is literal keyword filtering with browse
fallback, not semantic or multilingual retrieval. A search miss never prevents
exact-name loading. Results expose name, description, origin and invocation
policy; `scope.digest` versions the full effective turn scope while detailed
release identity remains on load results and in server-side scope. These are
agent discovery responses, not the Settings/composer catalog contract.
Tool-name projection
uses the registered canonical name; Claude receives its existing MCP prefix
for the list/load tools and Browser/Documents guidance alike, plus a note to load
deferred tools through ToolSearch.

The scale fixture covers 28/100/500 synthetic entries, explicitly verifies that
a rare name is absent from unchanged ordinary input, then discovers and loads it
through the registered handlers using that ordinary turn's scope. It also
covers compact explicit selection and paging without omissions. It
measures preparation and bytes, not model reasoning quality or consumed tokens.
Immutable built-in release snapshots remain reused. Mutable project skills and
lock trust are still verified at turn preparation; no timestamp-only or watcher-
only cache is introduced that could silently serve edited bytes as a new trusted
release. A project-scan cache and provider-native lazy delivery need their own
invalidation/performance evidence before adoption.

Discovery quality must be evaluated separately using fresh real-provider sessions:
ordinary task wording, unfamiliar project skills, explicit selections, multilingual
requests, catalog changes, resume/compaction, and unrelated tasks that should not
load a skill. Compare successful loading, irrelevant calls, output quality and
latency against catalog-based delivery. A protocol fixture or a synthetic model
does not qualify spontaneous discovery. Keep provider-specific gaps in PR evidence;
do not describe the transport support table as behavioral qualification.

`AGENTS.md` remains project-owned guidance, not a generated catalog or a fallback
for missing provider awareness. Scient Agent reaches skills over MCP like any
other provider; MCP is the transport, not the skill owner.

Antigravity and Cursor receive Scient's authenticated MCP connection and exact
turn-scoped skill tools; Antigravity retains that connection on resume. Their
agents can browse the available list, and a user can explicitly select a skill
through `$name`. Neither provider has a reviewed private awareness seam; their
awareness rides the first prompt, and Scient does not claim equal automatic
discovery quality. When the session has
Scient MCP skill capability, provider input carries the turn note described
above; skill guidance is never copied into generated project instructions or
provider configuration. Provider-native skill discovery remains separate. The composer
appends active Scient skills only when the provider has reviewed MCP transport,
and withholds a Scient entry when a native skill already owns the same name.

## Product surface

**Settings → Skills** groups built-in releases by their manifest category and
lists them in manifest presentation order. The user can make each one available
personally. An active skill can be set to **Agent may use** or **Only with
$name**. Changes are persisted in app-private state and take effect on the next
turn. The composer exposes the same active inventory through its existing `$`and optional`/` skill menus. Loading a skill appears as a concise work-log
event.

The built-in shipping policy is:

- `prepare-workspace` is active with automatic selection for setup and organization
  requests in any project. Its Study and Research guides load on demand. Choosing
  a starter creates the initial files and folders without running the skill.
- `workspace-readiness-review`: active, with automatic selection;
- `improve-workspace-readiness`: active, with automatic selection, triggered only
  when the user asks for changes (so "yes, apply those findings" works after a review);
- `scient-skill-authoring`: active, with automatic selection;
- `pdf-authoring`: active, with automatic selection;
- `latex-authoring`: active, with automatic selection;
- `overleaf-sync`: active, with automatic selection;
- `references`: active, with automatic selection. It drives reference reviews
  through `scient_references_check`, `scient_references_resolve` and the Library
  tools, and is listed under the `scient.sources` built-in plugin.
- `connector-authoring`: active, with automatic selection. Its `references/` and
  `templates/` are served by `scient_skill_read_resource`, and `scient_connector_copy` writes
  the same embedded template; see
  [agent-made connectors](scient-extensions.md#agent-made-connectors).
- `statistics-review`, `check-reported-numbers`, `reviewer-response`,
  `ml-evaluation-audit`, `reporting-guideline-check` and `diagnose-analysis`
  (category Analysis): active, with automatic selection;
- In Planning and learning, `grill-me`, `to-questionnaire` and `scient-guide` are
  active with automatic selection. `teach` is active with explicit `$name` selection.

`pdf-authoring` covers HTML-to-PDF through its `references/html-print.md`; the
former `html-pdf-authoring` skill is retired. `grill-me`, `to-questionnaire`,
`diagnose-analysis`, `teach` and the writing guidance in
`scient-skill-authoring/references/writing-for-agents.md` are adapted from
[mattpocock/skills](https://github.com/mattpocock/skills) (MIT); each keeps the
upstream licence as `LICENSE-upstream.txt`.

Changing these catalog defaults affects only skills without an explicit user
preference. Enabling or disabling a skill always creates a durable preference,
so a later product-default change cannot override that choice.

**Your skills** (Settings → Extensions → Installed → Skills) lists personal
skills with their source and who changed them last. Each row has the on/off
switch and policy, **Undo** when an agent made the last change, and a menu with
**Improve with an agent**, **Show in folder**, **Export as .zip**, **Undo last
change** and **Remove** (which shows **Undo** in its notice). Broken folders are
listed with what is wrong and **Fix with an agent**. "With an agent" opens a new
chat outside any project with a first message written for the user, who reads
it and sends it.

**Add your own** on the Skills tab offers other agents' skills; everywhere, a
file, folder, web address or pasted text is read for skills first. Ready skills
are added with one click (**Replace** when one of the user's skills has the
name); rough material offers **Finish with an agent**.

**Settings → Skills → Project skills** opens a dedicated page scoped to one
selected app-known project. Entering the page or selecting another project
refreshes its live skill inventory. Project Settings shows the selected
checkout directly. Both surfaces expose the same three states: **Agent
access**, **$name only**, and **Deactivated**. Project files remain ordinary
workspace files; the UI stores only preferences and never rewrites a skill.

Every skill row in Settings opens the shared read-only skill card. External
skills use the agent's local SKILL.md when available, with front matter removed
and a 256 KB read limit. Bundled skills without a local document still show
their name, description, and a short explanation. Scient Agent reports its
effective native inventory through `skill list --json`; Scient-managed skills
remain in the Scient groups. Enable switches remain separate controls. Project document reads resolve the
server-owned project root and require the exact current release key; changed
or deleted skills require a fresh inventory.

The web and mobile composers request inventory for the current project or
thread worktree. Active project-owned skills appear only in that context. A
provider-native project skill remains outside Scient's global menus, while an
exact contextual `scient://` entry remains available for explicit selection.

### Provider-owned external skills

**Settings → Skills → External skills** presents the global skill inventory
reported by each connected provider instance. Providers remain the source of
truth. Codex supplies its inventory through app-server; Claude uses the Agent
SDK's skill-only reload response plus narrow filesystem discovery for scope
metadata; Droid uses its official SDK inventory; Cursor reads its documented personal compatibility roots and
provider-managed built-ins; managed Antigravity reads its loose and plugin
skill roots; and legacy Antigravity asks `agy /skills` for the exact native
catalog, including provider built-ins. Plugins that `agy plugin disable` turned
off stay hidden. The managed agy CLI loads the user's plugins itself; a paired
ACP runtime gets only plugin manifests and skill directories projected into its
isolated profile, leaving plugin MCP servers, hooks, rules, agents, and
credentials outside the runtime.

External inventory does not import provider skills into Scient's own catalog,
rewrite their source, or execute them. Personal, provider-bundled, plugin,
system, and otherwise unclassified global skills are shown; project and
repository skills stay out of this global page and out of the global `$` and
`/` menus.

Provider instances share one compact selector and only the selected provider's
inventory is expanded. Native skill controls are capability-gated:

- Codex uses app-server `skills/config/write`, selecting by the exact reported
  path rather than an ambiguous name;
- Droid uses the official SDK's settings ledger. Skills disabled in their own
  frontmatter or by a different settings level remain read-only because the
  current surface cannot truthfully override them; and
- Claude updates only simple user-scoped `skillOverrides` on/off values while
  preserving JSONC comments. Project, managed-policy, plugin, and specialized
  invocation-mode entries remain read-only.

OpenCode, Cursor, Pi, and Antigravity remain read-only until each provider has a
reviewed, persistent, reversible per-skill mechanism. Scient does not maintain a
shadow disabled state. The server validates the exact provider instance, skill
name, and provider-owned path against the latest snapshot before dispatching a
change, refreshes the provider inventory, and accepts success only when the
provider's refreshed state confirms the requested value. Native setting changes
and their readback are serialized on the server so concurrent clients or provider
instances sharing a configuration cannot overwrite one another's skill changes.
The switch responds immediately without blocking other controls and shows
"Updating" in the existing status line until confirmation. Further clicks replace its
desired state; after each provider-confirmed write, Scient applies only the
latest remaining choice. Other skills remain usable. After a failed write, Scient attempts to refresh
the provider state instead of claiming that an unverified choice succeeded.

## Deliberate phase-one exclusions

- no Librarian port;
- no add-on permission system, runtime, or marketplace: plugin bundles are
  installed only from a directory on the server host, contribute data (skill
  releases and connector definitions), and nothing in them is executed;
- no arbitrary third-party JavaScript or executable loading;
- no script execution from a skill resource;
- no update-from-source for skills added from a web address (the source is
  recorded); and
- no organization sync or automatic project writes.

## Verification invariants

Automated coverage must continue to prove:

1. exact release validation, deterministic digesting, private byte snapshots,
   size limits, and symlink rejection;
2. zero-write project inspection, no scanning of uninitialized folders, and
   atomic explicit lock writes;
3. exact-lock trust invalidation after any lock-byte change;
4. provider-native discovery remains isolated from Scient's built-in and
   project skill registries;
5. independent transport and awareness decisions: Antigravity and Cursor keep
   MCP list/load/resource access and explicit `$name` selection without a claim
   of qualified automatic discovery;
6. exact turn-scope snapshot copying, unique model-facing names, and handler
   authorization even when files or the global catalog change after the turn
   starts;
7. empty initial transport plus next-turn scope replacement without provider
   restart;
8. product-owned built-in defaults plus durable active and inactive personal
   preferences; and
9. deterministic explicit `$skill` routing that hides unselected explicit
   skills without changing stored user text;
10. project-owned default activation, durable per-project preferences,
    collision quarantine, reserved-manifest rejection, and aggregate bounds;
11. initialization and interrupted recovery preserving `.scient/skills`
    byte-for-byte; and
12. add-on releases bound to their plugin's exact origin, never active by
    default, activated only for their exact release digest, withheld while the
    plugin is disabled or its installed copy no longer matches its digest, and
    unable to reuse a registered id or name; and
13. personal skills that are on by default, keep the user's choice across
    edits, cannot take a Scient or add-on name, report broken folders, and
    undo their last change (including removal) from history.

The fork-owned roots and inherited integration points are recorded in
`scient-skills-seams.json` and checked by `pnpm skills:seams:check`.
The inventory includes shared operation dispatch and queued/immediate turn
delivery: classification records their Skill integration, not exclusive Skill
ownership. Inherited command, event, provider, and composer paths remain
explicit upstream mounts rather than being reclassified as fork-owned code.
