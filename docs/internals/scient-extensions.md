# Scient Extensions

Status: implemented. User guide: [Extensions and connected services](../user/extensions.md).
Companion feature: **Accounts** (see [Secrets integration](#secrets-integration)).

## Purpose

One place where a user sees and manages everything that extends what Scient and
its agents can do, regardless of who owns it:

| Layer                                                                 | Owner                                | Who can use it                                                                                |
| --------------------------------------------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------- |
| Scient connectors and Scient plugins (Agent Plugins packages)         | Scient                               | All agents, subject to connector transport support; plugin hooks only in agents that run them |
| Claude Code-format shared plugins                                     | The installing agent's plugin system | Claude Code and Scient Agent                                                                  |
| Account apps: Codex store apps, ChatGPT apps and claude.ai connectors | The provider account                 | Codex, Scient Agent or Claude, each through its own sign-in                                   |
| Codex plugins (skills and MCP servers)                                | Codex's plugin system                | Codex, and Scient Agent when its build loads them                                             |

Discover prefers Scient's connector where it is the same service as an agent
store's entry (`storeMatches`: the curated catalog's `agentStores` mapping, or a
matching name or website). Home shelves suppress only the connector and
account service rows actually visible above them. A category's store list
checks the full category. Google's account apps remain in the account layer.
Scient does not add Google's official MCP servers.

Store headings name the marketplace. The labels beside them identify available
agents. Shelves and categories check the visible entries after filtering.
A shelf with only a link shows the agents for the full store. Suggestions
wait for the home grid to load or fail before appearing.
Headings use the same compatibility rules as plugin rows, including the
shared-home fallback for older servers that omit paths. The full Codex Store
says “some plugins” even for readers of local plugins only. Its shelves check
remote support for remote listings and leave bundled plugins to Codex. Antigravity
plugins run in Antigravity.

A service several agents' stores list (Stripe in Claude's, Codex's and
Antigravity's) is one row on a category page, in the first store's section
(`areStoreTwins`: the same name once case and punctuation go, and the same site
domain when both entries give a website). Its store page adds **Your agents**
(`StoreEntryAgents`): the twins become one service's store routes, so each
agent's row adds its own store's copy.

**Account services** (`apps/web/src/scient/extensions/accountServices.ts`) are
services Scient lists once and connects to every agent from one page, whichever
way each agent reaches them. Gmail, Google Calendar, Google Drive, Outlook Email,
Outlook Calendar, Microsoft Teams, SharePoint, Zoom, Figma and Readwise map to a
ChatGPT app id and a claude.ai connector name; iMessage, Telegram and Boltz have
no account app and name
store entries instead (`stores.claude`, a Claude Code `<plugin>@<marketplace>`
id; `stores.codex`, a Codex app-server plugin id). Each shows as one row, in
Discover's categories and search and, once any agent has its account app, in
Installed. Every other ChatGPT app an agent reports is a service too
(`accountServicesFrom`), installed when an agent holds a row for it or reaches
it through its account (`installedAccountServices`). A store plugin an agent
added stays in Installed as that agent's plugin.

`accountServiceRoutes` gives each agent one route: its account app when the
service has one for that agent, else the service's plugin from that agent's
store, else none. Each route's state comes from the agent's own inventory:

- Scient Agent: its `chatgpt` server rows (`chatgpt`), or Claude's plugins it
  loads (`claude-store`; a version that cannot load them is `update`).
- Claude: its `claudeai` rows (`claude`), or its installed plugins (`claude-store`).
- Codex: its plugins' apps (`chatgpt`), or its installed plugins (`codex-store`). A
  Scient Agent signed in to the same ChatGPT email also speaks for Codex's apps,
  since apps belong to the account.

Account app routes are `connected` or a step away (`connect`, `sign-in`).
Store routes are `add`, `added` or `off`, never `connected`: a plugin's own
sign-in, if any, happens in chat and is not visible here. A route without an
inventory yet is `checking`, and `unavailable` once nothing more is waited for.
A page that scans the inventory waits for its scan. Pages opened without
`loadProviderInventory` (Discover, categories, a store's full list) scan nothing:
the server reads each agent when the change feed is subscribed and reports only
what it read, so a failed read is silent. There `useAgentCheckWaits` gives each
agent that lacks its plugins or its servers one wait in `agentCheckWaits`, from
when it first shows up that way, for 40 seconds (`AGENT_CHECK_WAIT_MS`, above the
server's longest read). **Check again** starts a new wait, which its own failure
ends at once; a check that answers without the missing field leaves it to end at
its time. A wait that ended shows `unavailable` until the agent reports, and an
agent that reported is forgotten. An account route that is `unavailable` keeps a
link to its ChatGPT or claude.ai page: the account's apps are unknown, not absent.
The page does not run a check of its own on opening: that would repeat the
server's read on every first visit. "Works with" lists the agents that have the service
(connected or added), with the step each other agent still needs.
The Discover row's **Connect**, the same whether or not an agent has the service, opens
these routes in a card (`ConnectService.tsx`), the same list as the service's page,
so the person picks the agent before anything opens or installs. The row, not the
card, holds the state, so a sign-in finished after the card closed is still noticed.
A store plugin's row opens the same card. Its installs name the agent whose store listed it
(`routeListing`), since another home's marketplace can share the name and hold another plugin.
An `add` installs in place through `useStoreInstall`, the store pages' own install,
so a Claude plugin for Scient Agent goes into a Claude instance.

Links are never guessed. ChatGPT pages are built exactly as Codex builds its
install links (`chatgpt.com/apps/<name with each other character as ->/<app id>`).
claude.ai links come only from `claudeConnectors.json`: each connector's "Add to
Claude" address (`claude.ai/directory/<id>`) from Anthropic's public directory,
refreshed with `node scripts/generate-claude-connectors.mjs`. A ChatGPT app with
no claude.ai connector of the same name (or an alias, such as Outlook to
Microsoft 365) gets no Claude route at all. Returning, or adding a plugin,
refreshes the agents' inventories. `isAccountServiceStoreEntry` identifies
store listings covered by a service. Adding a service is a data change in
that file.

The library is a **projection**, never a new owner. Each entry is read from its
owning system, and every change is dispatched back to that owner and re-read
before the UI updates. The UI never predicts success.

## Agent tool loading

Scient Agent 0.1.4 and later on OMP 18.18 or later, and supported stock OMP releases from 18.18,
keep a small Scient core loaded: Compute, paper retrieval, messaging, HTML rendering,
thread inspection and management, delegation, secrets and skill discovery. Other Scient
and connector tools use `xd://` devices before OMP 19.1.0. From 19.1.0 the session's
command catalog lists them while bash is active. When Scient Agent groups tools by service,
read the advertised `help://services/<key>` link for the exact commands. Runtimes
below the discovery threshold receive all schemas directly.
Each service's description is the first line of its MCP server's `instructions`. Scient's
own server sends `scientMcpInstructions`, which names only the domains the session is granted;
Codex also shows it for its namespace.

Pi's `tool_search` finds only tools that are not loaded yet. On completion gateways the
bridge loads every schema, so its guidance says that loaded tools are called directly
and that an empty search does not mean a capability is missing.

Custom-model connections to OpenRouter carry Scient's app headers (`HTTP-Referer`,
`X-OpenRouter-Title`). OMP adds its own headers only for its built-in `openrouter`
provider.

## Product surface

**Settings → Extensions** (`/settings/extensions`). "Connections" already means
environments, and the browser and devices have their own pages, so none of those
names is reused. Every page reads one environment, chosen by the settings scope picker
("Tools on …"); actions go to that environment and are gated on settings write
access.

- **Discover** (`/settings/extensions`) — the curated catalog's sections, each
  showing a preview with its title linking to the category page (a field section shows its
  account services, less any whose `categoryPageOnly` names it, then its catalog preview, cut to
  whole two-column rows of at most eight; Most used shows everything), then the
  built-in Scient plugins, marketplace shelves and a link to the full registry.
  The shelves mix everyday work, research and development. Each shows up
  to six suggestions, with the marketplace link available even when every
  suggestion is already visible. Store headings open searchable, paged
  store pages. Search replaces the
  sections with one grid: matching installed connectors and plugins first, then
  curated matches, then registry matches as they arrive (see
  [Discover](#discover-curated-catalog-and-mcp-registry)). A slow or failing
  registry never holds back the other rows.
- **Category** (`/settings/extensions/category/<category>`) — every browsable
  curated entry in one category, the account services in it, and the agents'
  store entries for it. Browsing (Discover home and category pages) lists only
  servers run by the service or by Anthropic for it (`listedWhenBrowsing`);
  community servers and MCP Registry listings are reached only by searching.
- **All MCP servers** (`/settings/extensions/all`) — the MCP Registry, paged,
  with its own search; curated servers appear here in their curated shape.
- **Add your own** — one button in the top bar of Discover and Installed (and a
  link under Discover search results) opens one dialog for everything outside
  the catalog: a connector file or folder, a Scient plugin folder
  (`inspectLocal` answers `kind: "plugin"`), a server another app runs, a pasted
  `https://` address (handed to the URL form), or **Run a command…** (connectors tab only). The
  import list leaves out servers that cannot start here (program not found, or
  Codex `env_vars` that are neither in the environment nor keys).
- **Installed** (`/settings/extensions/installed`) — one **Yours** table:
  Scient's connectors and installed bundles, account apps (one row per service,
  naming every agent that has it), then each agent's plugins and own MCP
  servers. **Built into Scient** follows. A unique machine-wide Codex plugin
  with one matching app and the same name as the service folds into the service
  row. **Manage plugin** opens that installation. Shared plugins appear once.
  Servers represented by an app or plugin stay out of the list unless needed
  for sign-in. Codex's `codex_apps` gateway adds no row. Type is Connector, App,
  Plugin, MCP server or Built in. A **Works with** filter narrows the table to
  what one of the person's agents can use, honouring a connector's chosen
  agents. The table shows 24 rows with a header toggle to show the rest.
- **Detail pages** (`/settings/extensions/item/…`) — one per connector, catalog
  or registry entry, Scient plugin, provider plugin and provider MCP server. The
  header carries the entry's identity and its primary action (Add, Remove,
  Uninstall, or who manages it). Below it, cards:
  - **Connection** (connectors) — status with Sign in (Sign in again in its menu), Test, the
    Use with agents switch, Agents (all agents or selected agents) and
    Projects (all projects or selected projects). A connector's
    optional `agents` list is stored on its record; delivery skips other agents
    with `agent-deselected`, and the proxy re-checks the session's agent on
    every request. Discover's **Connect** asks for the agents first when more than one
    takes connectors.
  - **Tools** (connectors) — listed only on request ("See tools" runs Test);
    the result belongs to the connector's current sign-in generation and is
    discarded when it changes.
  - **Apps**, **MCP servers**, and **Skills** (plugins) — counted contents read on
    demand from the owning agent or local plugin. Skills show five rows before
    expanding; clicking one opens the same Markdown skill card as Settings → Skills.
    “Try now” opens a draft with the composer's skill token when that agent can use it.
    Remote plugins without a local copy show skill metadata until installation.
    Local documents stay within the resolved plugin root and are limited to 256 KB;
    listings include at most 200 skills. Commands, agents and hook events appear when present.
    Other contributed parts remain under **Includes**.
  - **About** — provenance and facts the entry actually has; rows without data
    are omitted.
- **Works with** — the existing line and popover express audience:
  “Works with all your agents”, “Works with Claude and Scient Agent”, “Codex
  only”, or “Claude only”. The popover includes unavailable agents and their
  reasons. A shared plugin installed directly in Scient Agent remains usable
  there when importing Claude Code's plugins is off. A standalone Claude MCP
  server stays with Claude unless it is identified as plugin-provided.

The extensions change feed also advances when provider instances are added,
removed or change driver or name (not on health refreshes), so compatibility
follows the live provider list. Each event's `providerStoreRevision` advances
only for provider-store changes, provider support or native inventory changes
and instance replacements; provider-store pages and the agents' inventory
re-read on it alone, and fall back to `revision` from servers without it.

External skills (`/settings/skills/external`) remain where they are; the
provider-plugins section links each provider's skills page.

In a thread, a compact **extensions receipt** shows what the current provider
session actually received: delivered connectors and skipped ones with reasons
("needs sign-in", "transport unsupported by this agent", "disabled for this
project", "name collides with native server").

The six built-in plugins use local SVGs keyed by plugin ID. Bundles cannot
claim these icons by name. For services and store entries, a bundled brand
match takes precedence over the provider's inline image across shelves, stores,
Installed, details and avatars. Normalization removes a leading
`claude.ai ` and marketplace suffix, replaces hyphens and underscores with spaces,
and folds case and whitespace. Only exact names and explicit aliases match.
For listings with generic names such as Data or Sales, the source list can specify
`codexRemoteId`. These tiles match only that exact ID in `openai-curated-remote`
and never enter the shared name lookup. A name alone cannot supply these tiles
to avatars or chat links. Images stay outside provider snapshots and reach
clients through the read-only
`extensions.brandIcon` RPC (up to 50 names of 200 characters), cached for an hour
in the client. Antigravity and Codex can also supply store images. Codex downloads
use strict egress to `files.openai.com` or `chatgpt.com/images/ecosystem/apps/`,
a 64 KiB limit and matching PNG, JPEG,
WebP or SVG signatures; SVG additionally requires `image/svg+xml`.

The checked-in source list is `scripts/scient-extension-brands.json`. Run
`pnpm --dir scripts extensions:icons:generate` to rebuild the pack and aliases
from its recorded sources and license notes. To rebuild only selected artwork, run
`node scripts/generate-extension-brand-icons.mjs --only=figma,boltz`, then format
the source list with `vp fmt scripts/scient-extension-brands.json`. Aliases for
curated keys outside the list are preserved. The optical audit and failure logs
cover the selected keys for that run. The generator creates opaque 256×256 WebP tiles
at quality 90, with a 25 KiB per-icon and 4 MB combined JSON budget. Raster inputs
below 128 pixels on either side are rejected; SVG inputs are rendered at high
resolution. Brand tiles retain their backgrounds; transparent marks are trimmed
and centred at 70% on an opaque brand background or white. Recorded sources are
pinned during regeneration; discovery only supplies uncatalogued brands.

The generator writes `.logs/extension-brand-icons.html` and
`.logs/extension-owner-examples.html` for visual review on light and dark
backgrounds at row, large and round avatar sizes. Review every icon before
committing; record rejected marks with `omitted` in the source list. Images fill
the frame without padding when opaque. Runtime inline images use one cached,
local canvas corner sample per URL; transparent marks retain white backing and
padding. Generic and personal
skills packs without artwork use the plug symbol; their inventory is `brandIcons/excluded.json`.
The official vendor marks identify third-party services without affiliation or
endorsement. The source URLs are development inputs only.

## Connected services

### Model

A connector is a remote MCP server reached over Streamable HTTP, or a program
Scient runs locally ([local connectors](#local-connectors)). Scient owns the
vendor credential; agents never receive it.

```text
agent (native MCP client)
  │  Authorization: Bearer <Scient MCP session token>
  ▼
Scient server  /mcp/connectors/<connectorId>
  │  1. resolve session token → thread, provider instance, delivered connector set
  │  2. live grant check (connector connected + enabled for user + allowed for project)
  │  3. swap credential (OAuth access token or bound secret header)
  ▼
vendor MCP endpoint (https)
```

- One endpoint per connector, so each provider shows the vendor's own server name
  and tool names, and provider-native approval applies per server. Connector tools
  are not in the list of Scient's own tools that start pre-approved. An ACP agent's
  MCP approval request does not name its server, so it follows T3's rule for every
  server: only a mode that requires approval asks.
- The same per-session bearer that authenticates `/mcp` authenticates connector
  endpoints. No new agent-facing secret exists.
- Vendor tokens never cross the agent boundary: requests forward only
  allow-listed MCP headers; responses never carry upstream `WWW-Authenticate`.
  A lost upstream grant is reported to the agent as a JSON-RPC error that says
  to reconnect in Settings, never as HTTP 401 (which would make the provider
  start OAuth against Scient).

### Persistent state

`<stateDir>/scient-extensions.json` (versioned schema, formats 2–5,
atomic write; unreadable entries preserved and written back; a failed load
never overwrites the file). The file is written in the oldest format that keeps
what it holds, so an older build refuses a file it would misread: 3 once a
connector names its agents, 4 with account labels or project choices, 5 with
extra request headers. The reader refuses a file over 4 MiB, so every
write is checked first: a change whose complete encoded file (preserved
entries included) would exceed 4 MiB fails with `limit-reached` and nothing
changes, and a format-1 migration that would exceed it is kept in memory
without rewriting the file. Inputs are bounded too: names 200 characters,
descriptions 1000, URLs 2048.

```ts
ConnectorRecord {
  connectorId: string;            // stable random id
  serverName: string;             // unique MCP server name delivered to agents
  accountLabel?: string;          // label for a distinct hosted account
  displayName: string;
  url: string;                    // canonical https endpoint (RFC 8707 resource)
  source: { type: "registry"; name: string; version: string } | { type: "url" } | { type: "plugin"; pluginId: string }
        | { type: "local"; registry?: { name: string; version: string } };
  auth:
    | { type: "none" }
    | { type: "oauth"; credentialRef: SecretRef }       // tokens + client registration
    | { type: "header"; headerName: string; secretRef: SecretRef; scheme?: "Bearer" };
  status: "connected" | "needs-auth";
  enabled: boolean;               // the person's on/off, never changed by a plugin
  suspended?: boolean;            // its plugin cannot use it now; summaries show both as `enabled`
  pluginUrl?: string;             // the address its plugin last declared, which `url` may not be
  authRevision: number;           // credential or local discovery generation, originally 0
  availability: GrantScope;       // which projects receive it (shared with Secrets)
  createdAt; updatedAt;
  local?: { kind: LocalConnectorKind; directory; owned; settings; keys; signIn?;
            startWithEveryChat?: boolean };
}
GrantScope = { type: "all-projects" } | { type: "projects"; projectIds: ProjectId[] }
```

`GrantScope` is the one availability model across Secrets and Extensions
(defined in `packages/contracts/src/scient/secrets.ts`). An empty `projectIds`
list means no project. Updates go through `extensions.connectors.update`
(`availability`); every project id must exist and not be deleted, and ids are
deduplicated (first occurrence kept) before saving.

Format 1 kept `projectPolicy: "all-projects" | "selected-projects"` per
connector plus separate `{ connectorId, projectId, enabled }` selection
records. It is migrated on load and saved as format 2 at once: `all-projects`
stays all projects; `selected-projects` becomes the projects whose selection
was enabled (deduplicated, in file order); the selection records are dropped.
If that first save fails, the migrated state is kept in memory and used, and
it is written by the next successful mutation; the format 1 file is left as
it was until then. A Scient that predates format 2 refuses the file rather
than overwriting it.

`authRevision` (also on `ConnectorSummary`) is a non-negative integer that only
increases. It advances whenever the credential behind the connector changes:
every successful sign-in (even to the same issuer, scopes and client, since it
may be another account), a sign-in probe that finds the server no longer needs
auth, and a loss of the grant (a move out of `connected` into needs-auth or
needs-credential, for example a refresh failure, revocation or an unusable
stored credential). If OAuth storage was unavailable during agent discovery,
the next eligible delivery that can read it advances the revision once so the
agent discards its empty tool list. Recovery from a false missing-sign-in
report also advances the revision. Local connectors reuse this revision for
tool changes and explicit restarts, including setup changes, never for a saved
list that is only out of date. Otherwise token refresh of the same grant,
enable/disable, renames, availability changes and Test leave it unchanged. Clients key anything derived
from the credential, such as a Test tool list, on `connectorId + authRevision`
and drop results captured under an older revision. Adding the field did not
change the file format: a record without it decodes as 0.

Credential material (OAuth tokens, client registration, PKCE verifier for
pending flows lives only in memory) is stored through the credential port
described in [Secrets integration](#secrets-integration).

### OAuth

Implemented with `@modelcontextprotocol/sdk` `auth()` and an `OAuthClientProvider`
backed by the credential port, following MCP authorization 2025-11-25:

1. Unauthenticated `initialize` probe. 2xx with a valid result → `auth: none`.
   401 → parse `WWW-Authenticate` (`resource_metadata`, `scope`). An SSE answer
   is read with the proxy's own SSE parser (same line endings and event bound).
   A server that refuses `initialize` is asked `server/discover`, so one that speaks
   only MCP 2026-07-28 can be added.
   Only a response envelope answers the probe (its id, no `method`, and a
   `result` or `error`); a server request that reuses the id is skipped.
   If an open hosted connector later answers 401, Scient offers this same
   sign-in on the existing connector. Its name, projects and agents stay in
   place. Startup and Undo also repair older records marked as missing a key
   despite having no configured credential.
   A service may answer the handshake without sign-in and still refuse a tool
   call or a stream. The probe then says nothing about its sign-in, so the
   refused answer's `WWW-Authenticate` hints are saved with the connector
   (`auth.challenge`, empty when it gave none) and every sign-in starts from
   them; with none, sign-in starts from the service's own address. Without a
   saved challenge an open probe means no sign-in is needed. Rules:
   - Only the address that was asked: `ConnectorOutbound` marks an answer that
     a followed redirect brought (`cameAfterRedirect`), and such an answer
     still asks for sign-in but leaves no challenge. A saved move drops it.
   - Hints go on to discovery and into the sign-in page's address, so one
     that repeats a header marked as a key, plain or encoded, is dropped
     before it is stored, and again when a header save marks a key. An issuer
     may grant the scope it was asked for, so the scopes a sign-in is shown
     with (`auth.scopes`) drop such a scope too, at the callback and at a
     header save.
   - While a challenge is kept, an open handshake does not connect it again,
     whatever a header save changes: a save never compares typed values with
     saved ones. The summary says `refusedCall` while it has no sign-in, and
     the person's **Try without sign-in** (`ConnectorUpdateInput.withoutSignIn`,
     alone in its update) checks the handshake once and, if it still asks for
     no sign-in, uses the connector without one. No call is repeated.
   - An open probe's answer is applied only to the record that was probed
     (same revision, address and sign-in state), so a sign-in, a header change
     or a move that lands during the probe is never undone by it.
   - Sign in follows hints only while the connector is still the record it
     probed. It checks revision and address before discovery starts and again
     before it returns the sign-in page's address; overtaken, it says the
     connector changed and drops only that sign-in.
   - Connecting without sign-in (Try without sign-in, an open probe at Sign
     in, the check after a header save) is saved under the lifecycle lock a
     callback saves its grant under, and voids every sign-in begun before it:
     one still starting, a pending callback, and a callback already
     exchanging its code (`ConnectorOAuthFlows.voidConnector`). A refusal
     after that asks anew.
2. RFC 9728 protected-resource metadata → RFC 8414/OIDC AS discovery.
   When neither exists and the sign-in can't start, the error says the service
   has no sign-in Scient can find and names the other routes (a request header,
   or adding it again with an API key): a 401 with no metadata is usually a
   server that takes a key.
3. Client registration priority: pre-registered client (user-supplied client id,
   optional secret bound from Secrets) → DCR. CIMD is supported by the SDK and
   is enabled only once a Scient-controlled HTTPS client metadata document is
   deployed (`scientfactory.com`); until then it is not advertised.
4. PKCE S256 and RFC 8707 `resource` on authorization and token requests.
5. Pending authorization keyed by a 32-byte `state`, single-claim, 10-minute TTL,
   at most 16 pending. RFC 9207: a callback's `iss` must name the server the sign-in was
   sent to, and must be there if that server's metadata promises it.
6. Refresh: single-flight per connector, 60 s leeway, one forced refresh after an
   upstream 401, `invalid_grant`/`invalid_client`/`unauthorized_client` mark
   `needs-auth`; transient failures keep the connection. Once the refresh holds
   the lock, cancelling the request cannot interrupt rotation or its save.
   Removal still aborts the exchange and fences the save. Rotated refresh tokens
   are kept in memory if persisting fails. A failed read of the saved sign-in
   because storage is unavailable leaves the connection intact, including
   during Undo. Once the vault opens, a record that fails decryption or
   decoding requires a new sign-in. Older versions
   could mark an unreadable sign-in as missing. Only that specific error can
   clear after a successful scheduled renewal for the same grant or a
   successful Test. Other sign-in requests still require the person.
7. Disconnect commits removal first. The person's or an agent's removal keeps the grant for
   Undo (see Removed connectors); plugin uninstall and a failed authoring rollback revoke at once,
   best-effort under RFC 7009.

**Redirect URI (local and remote).** The callback is served by the Scient server
at `<origin>/oauth/connectors/callback`, where `<origin>` is the server origin
_as reached by the client that started the flow_ (loopback for a local desktop,
the forwarded loopback port for desktop-over-SSH, the Tailscale/relay HTTPS
origin otherwise). The client passes its origin when starting sign-in; the
server accepts only `http://127.0.0.1|localhost|[::1]:<port>` or `https://…`
origins. The browser that completes sign-in is on the same machine as the
client, so the callback is always reachable without a desktop-side relay. The
`state` is the only authority on the callback; the PKCE verifier never leaves
the server, so a leaked code is useless. DCR registrations are stored per
`(issuer, redirect_uri)` and re-registered when the origin changes (this avoids
Synara's port-change breakage). A registration is reused, and a new one kept,
only when the metadata names as issuer the server it was fetched for (RFC 8414
§3.3, ignoring a trailing slash). The service chooses that server, and the SDK
does not compare the two, so a claimed issuer alone would send one server's
client secret to another server's token endpoint. A server whose metadata
names another issuer, or that publishes none (its token endpoint is then only
guessed from its origin), still signs in, with a new registration each time.
Both are compatibility exceptions: RFC 8414 asks for exact equality and for
mismatched metadata to be rejected.

### Outbound safety

All connector egress (probe, discovery, token, registration, revocation, proxy)
uses one policy:

- `https` to public hosts. The exception is the exact origin a user or agent
  typed (`url` source; never the registry, a plugin, or the Scient catalog,
  whose strict `catalog` source takes its address from the server's catalog).
  Its class is pinned on the server before the first request and stored as
  `addressClass`: `loopback` for `localhost` or a loopback literal, `private`
  for an RFC 1918, `100.64/10` or ULA literal or a name whose every answer was
  private or loopback, and `public` otherwise. A private or loopback origin may
  use plain http. A record without a class is strict, except loopback syntax,
  which keeps its exact origin.
- Each socket lookup rechecks the answers against that class (no rebinding
  window), so a public name never flips private and a private name that starts
  resolving public is refused. Link-local, cloud metadata (`169.254.169.254`,
  `fd00:ec2::254`) and other special-use ranges are refused even when typed.
  IPv6 public space is `2000::/3` minus special-use blocks; mapped and 6to4
  addresses are judged by their embedded IPv4 address.
- URLs a connector supplies (metadata, authorization, token, redirects) get no
  exception, except that a classified loopback connector's own OAuth flow may
  use another port on the same host and scheme. MCP traffic and redirects never
  do, and the browser's authorization page passes the same rule.
- Only unauthenticated metadata `GET`s follow redirects (each hop re-checked).
  Credentialed or body-carrying requests (probe, token, registration,
  revocation, proxied MCP) never follow one, so no credential, code, verifier,
  refresh token or client secret is replayed to another origin.
  A proxied bare `GET` (no session, resume, cookie, auth or custom header)
  follows only same-origin 307/308. Any other request answered by a same-origin
  307/308 to a new path, with the request's own query and no user info or
  fragment, fails as `ConnectorMoved` (origin and path only, never followed,
  dropped when it contains a credential that was sent): `movedTo` on Add's
  error and on Test's result, text for an agent's call. Only the person saves
  it (`ConnectorUpdateInput.url`, same origin, record query kept); nothing is
  sent there on save, and a sign-in whose RFC 8707 resource does not cover the
  new address needs a new sign-in, so its token never goes there.
- Request ≤ 8 MiB (as in T3), response ≤ 32 MiB, and at most 32
  upstream exchanges per connector. A full connector answers busy instead
  of queueing. The request scope owns the permit, for a hosted service and a
  local program alike, until the body ends or the request is cancelled, even
  before the first body read.
- A hosted tool call has 30 minutes in all and is cut after 5 minutes with no
  upstream body bytes, before headers too. A GET stream has a 30-minute lease,
  then ends so the client reconnects. Any other request keeps a 5-minute
  deadline. The clocks start when the exchange takes its permit, so auth,
  refresh and replay spend the same budget; `ConnectorExchangeDeadline` aborts
  the exchange, which frees its permit. A cut before headers is the usual
  shaped error; a cut JSON answer becomes a JSON-RPC error with the agent's id;
  a cut SSE answer gets one correlated error event only while the agent's
  request is unanswered, otherwise it just ends (logged). The message never
  says the call had no effect. A local program's exchange is not on these
  clocks.

### Proxy

`POST|GET|DELETE /mcp/connectors/:connectorId`, mounted beside `/mcp` and outside
environment auth (the MCP session token is the authority, as for `/mcp`).

- Forwards `content-type`, `accept`, `mcp-protocol-version`, `mcp-method`, `mcp-name`,
  `mcp-param-*`, `last-event-id`; drops everything else including `authorization`, `cookie`.
- MCP 2026-07-28 (`ConnectorModern.ts`) has no handshake or session. A request speaks it when its
  `_meta` names a protocol version, and only such a request is treated so: a session id is
  ignored, `subscriptions/listen` gets a stream's 30 minutes, and Scient's own answers take that
  version's shape. The proxy does not translate between versions, so an older agent finds a server
  that speaks only this one empty, with the reason. Only Scient's own Test and tool reads
  translate (`makeDualEraFetch`), because their SDK client knows only the older versions.
- Agents learn from `server/discover` which version to use and remember it by address. Such a
  request therefore gets the service's own 400, 404, 405, 415 or 422 back, with its JSON-RPC error
  if it sent one, credentials hidden. Scient keeps the latest verdict for the connector's current
  address (the record's `modern`; a move forgets it) and uses it in every delivery and every answer it
  writes itself:
  a service not seen to speak the new version answers `server/discover` with method not found, and
  the agent starts a handshake. A modern connector's proxy address ends in `?mcp=2026-07-28`, so an
  agent never applies to it what it remembered of the older one. A chat whose service goes back to
  an older version is re-issued; one whose service becomes modern keeps running.
- `mcp-session-id` is proxy-owned: the agent receives an opaque id bound to the
  connector and to the Scient provider session that opened it, and only that
  session can use or terminate it. Vendor session ids never reach the agent.
- Buffers the request body (POST bodies are single JSON-RPC messages, ≤ 8 MiB)
  so it can be replayed once after a refresh. Responses are redacted by a
  token-level JSON rewriter that builds no objects: every token is copied byte
  for byte, and only a string (value or key) carrying a credential Scient
  applied becomes `"[redacted by Scient]"`. Any nonempty credential
  counts, however short, as a substring anywhere (inside words too); a very
  short one can garble output, which is the user's choice. Strings are checked
  after JSON unescaping, tolerant percent decoding (up to three rounds, plain and
  form; text still encoded after the third round is withheld as unchecked) and
  base64/base64url decoding, of the plain and each percent-decoded form, at
  every alignment (runs found by a linear scan). Base64's decoded bytes are not
  decoded again. The marker itself is not checked, but text that splits a
  credential around a copy of it is. JSON-RPC framing stays: the envelope's
  keys, those of its `error`, and `"2.0"`. What cannot be replaced and keep its
  shape refuses the message: a tainted number, `method` name, or a second key
  in one object that would also become the marker.
  A message's top-level `id` is never altered: kept exactly when it equals an id
  the agent sent in this exchange, otherwise the message is refused. Refusals
  are Scient JSON-RPC errors carrying the agent's request id exactly as the
  agent wrote it (never a re-serialized number). Untainted JSON is
  unchanged, including exact numbers and any key name; nesting beyond 512
  levels is refused.
- SSE is parsed line by line per the specification (CRLF, CR, LF or mixed,
  across chunks) and re-rendered event by event, each complete event released at
  once and bounded by its own 4 MiB of raw upstream bytes (terminators
  included). Data is redacted as JSON; empty data (resumption priming) passes as
  is. A credential-bearing `event` or `id` is dropped, `retry` passes only as an
  integer up to 600 000 ms, and upstream comments are never echoed: they only
  let Scient send its own `: keepalive`, at most once per second and only when
  nothing else was sent in that second. A success body or event that is not
  verifiable JSON is replaced by a Scient JSON-RPC error (ending the stream).
  Response headers are rebuilt by Scient: content type, a protocol version only
  when it is a known MCP version (2024-11-05, 2025-03-26, 2025-06-18,
  2025-11-25, 2026-07-28), and the proxy session id; nothing else is forwarded.
- Scient holds and applies credentials of any nonempty length (entered keys,
  the Basic password half, bound keys, issued access and refresh tokens, DCR
  and user client secrets, borrowed tokens, local keys and cookies) and hides
  each one as above. An empty entered value or Basic password half is refused.
- Only MCP results pass through, and the errors named above. 202/204, a 405 to `GET` or `DELETE`, and session 404 keep their
  status with server-owned bodies; every other upstream status or content type
  becomes a server-owned error, so vendor error text never reaches the agent.
- On upstream 401 with OAuth: one forced refresh, then the buffered request is
  replayed once. A refused replay marks the connector needs-auth only if the
  refused grant still owns it (checked under the lifecycle lock), and every
  credential-loss status change applies only to the auth revision it was
  observed under, so a late failure of an old grant never touches a newer
  sign-in. A refresh reads the current record under the lifecycle lock and
  publishes any loss (session dropped from memory and storage, needs-auth) for
  that record, because the grant it refreshes is the current one even when the
  request started before the latest sign-in.
- Each `tools/call` is recorded as a use of the connector's credential (thread,
  provider session, tool name, outcome at response headers).
- Refusals: a missing or unknown bearer gets 401 without `resource_metadata`
  (as for `/mcp`); a connector not delivered to the session gets 403; a lost
  grant, a disabled connector, an ineligible plugin connector or a deselected
  project gets a JSON-RPC error (code `-32001`) for `POST` and 403 for
  `GET`/`DELETE`.

A connector's extra headers (`ConnectorRecord.headers`) go with every request to its
address, its probe and its test, never to a sign-in server. The record keeps their names;
values are one connector-owned vault entry (`kind: "header"`), deleted with the connector.
Those marked as keys join the redaction set. `credentialFor` merges them under the sign-in
or key, so an extra header never replaces it, and a refreshed sign-in's retry sends them again.
`Authorization` is always the key: Add moves it there. A name is an HTTP token of at most 64
characters (`CONNECTOR_HEADER_NAME` in the contract): the forms, the contract and the runtime
apply that one rule, so a form refuses a name before it sends anything. No redirect carries
them. Changing them
cuts running calls and sessions, since they can name another tenant; it is saved on its own,
never with other changes. Saved values are read only for a header sent without a value, so
unreadable ones can still be replaced. After the save a connector that it left not connected is
checked once with the new headers, unless the record has changed since (a call may use them
before the check, and its refusal stands): a key connector as Test does, which connects it when the
service answers or records the refusal again, and one that never signed in by its handshake,
which connects it without a sign-in if the headers open it (not one whose call was refused:
see Try without sign-in above). The save stands either way, and
a check that could not be made becomes the connector's error, for both kinds: a timeout, a
busy or non-MCP answer, or a move (its new address is left out when it repeats a header key).
A connector that has them is never taken for a duplicate of another
connection to its address. State with headers has format 5, which older builds refuse to load
or write, so none drops them.

### Lifecycle fencing

Refresh, sign-in commit and disconnect for one connector run under one
lifecycle lock. Each sign-in mints a grant id that refreshes keep; a refresh
commits with compare-and-swap on the version it read and never overwrites a
different grant (its tokens are revoked instead). Disconnect tombstones the
connector and aborts its in-flight work before committing the removal; work
that finishes afterwards cannot send, persist or keep a grant, and anything it
obtained is revoked. A credential read outside the lock fills the in-memory
grant cache only if no sign-in, refresh or drop was published while it ran, so
a stale read never restores an older account. Connector state, secret
creation, replacement and removal are synced (data, then directory entry)
before they are acknowledged; a sync failure fails the operation, and only
platforms that cannot sync a directory (Windows) skip that step. A removal also
purges preserved duplicate entries with the same id so they never become live
after a restart.

### Removed connectors

Decision 9: the person's and agents' removals keep the connector for 30 days. The removal and its
`removed` entry (the record, `removedAt`, `removedBy`) commit in one write, so the connector's own
vault entry is never orphaned; Accounts and Source Control credentials were never its to delete.
The fence above still applies at once: sign-ins, streams and delivery end with the removal. Undo
(`extensions.connectors.undo`) checks the deadline itself, under the lifecycle lock, refuses a
destination connected again since (no newer install is overwritten) and a connector whose plugin is
off, needs repair or no longer has it, for a local connector as for a hosted one,
then restores the record with its on/off state, a new `authRevision` and no session from before.
Its status is what its stored sign-in or key still supports. The sweep runs at startup and daily:
under the same lock it marks the entry `cleanup: "pending"`, deletes the vault entry, revokes the
OAuth session best-effort unless the same service is connected again (some services end the whole
grant), then drops the entry. A failed delete leaves it pending for the next sweep, and Undo of a
pending entry finishes the cleanup instead. Plugin uninstall cleans up that plugin's entries at
once, and retries what it could not delete. Older builds ignore `removed`; a downgraded build that saves the file drops it, leaving the
vault entries unreferenced. A local connector's entry lists it; its folder comes back from
connector history as before.

### Grants and delivery

At MCP credential issuance (`ProviderSessionManager.prepareMcpSession`) the server
computes the **delivered connector set** for the session:

```
connected ∧ enabled
∧ (availability.type = all-projects ∨ projectId ∈ availability.projectIds)
∧ project has not chosen another account of the service
∧ agent is allowed to use this connector
∧ adapter supports remote HTTP MCP for this session
```

The set is stored on the registry scope (`connectorIds`) and in
`McpProviderSessionConfig.connectors: { connectorId, serverName, displayName, url }[]`.
Credential reuse requires an equal connector set (same ids, names and order); a
changed set re-issues, which matches the existing behavior for capability changes.
Drivers without a reviewed delivery path skip every connector as
`transport-unsupported` (`apps/server/src/scient/extensions/ConnectorProviderSupport.ts`).

The proxy rechecks access on each request. While a hosted call or stream
is open, every saved change rechecks its connector, project, chosen account,
agent and sign-in generation. Turning the connector off, replacing its sign-in
or taking access away ends only the affected exchanges. This also covers
agent tool calls made through Test. A rename or a refresh of the same grant
leaves them running. An unanswered call reports that its outcome is unknown
because stopping the relay cannot undo work at the service. Adding a connector
reaches sessions issued afterwards.

Adapters map the list into their native formats:

| Adapter                                       | Delivery                                                                                                                                                                                                                                                    |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude                                        | additional `mcpServers` record entries (`type: "http"`)                                                                                                                                                                                                     |
| Codex                                         | additional `config.mcp_servers.<name>` entries with `http_headers`                                                                                                                                                                                          |
| Cursor                                        | additional `mcpServers` record entries                                                                                                                                                                                                                      |
| OpenCode                                      | one `mcp.add` remote entry per connector                                                                                                                                                                                                                    |
| ACP (Droid, Antigravity, fx, registry agents) | one stdio bridge entry per connector, exactly like Scient's own entry, even when the agent advertises `mcpCapabilities.http` (some ACP agents, e.g. codex-acp and pi-acp, silently drop http servers, and a receipt must never claim a delivery that fails) |
| Pi                                            | JSON list in the extension bootstrap; extension registers each server's tools as `<server>__<tool>`                                                                                                                                                         |
| OMP                                           | bootstrap list; extension registers each server's tools as `<server>__<tool>`                                                                                                                                                                               |

Settings servers reach agents through the same per-thread resolution as the
others (`resolveAgentTools`: project settings, then the thread's own switches,
switched-off servers dropped, `${NAME}` values filled in).
`settingsServerReachesDriver` (`packages/shared/src/settingsServerDelivery.ts`)
decides which servers a driver takes; Installed's Works with filter and the
connector planner both read it, and the planner reserves those servers' names
(a same-name connector is skipped as `name-collision`) and connection identities
only for a driver that takes them. Claude, Codex, Cursor and OpenCode take every
server natively; ACP agents take stdio servers, and HTTP ones only once the agent
negotiates HTTP MCP. Scient Agent and OMP get theirs in the private bootstrap
beside the connectors. The extension reaches an HTTP server directly with that
server's own headers, never the session bearer, and starts a stdio server itself
(its arguments as given, its variables added to OMP's environment, JSON-RPC one
message per line), ending it with the OMP process. It cannot sign in, so a server
with OAuth settings is not sent. Its tools are named like a connector's. The
bootstrap is read once per OMP process, so a settings change reaches a running
Scient Agent session only when that session starts again. Pi takes the same
servers, filtered and filled in by the same code, through its Scient extension:
the launch puts them in `T3_MCP_SETTINGS_SERVERS` only when Scient's MCP is on,
and the extension removes that variable as it reads it, so commands Pi runs never
inherit the keys. Unlike OMP's 0600 file, the values sit in Pi's launch
environment until then. The extension reaches HTTP servers with their own headers
and starts stdio servers as OMP's does, and the list also applies from the next
Pi process. Muse takes HTTP servers natively in its session configuration,
each optional and with its own headers, never the thread's bearer; a server
with OAuth settings is left out because Muse cannot sign in. Muse gets no stdio
servers: its session wire for one carries no arguments, requires an absolute
command path and sits behind experimental admission, so Scient does not promise
it.

Pi and OMP register connector tools under names every supported model API
accepts (`^[A-Za-z_][A-Za-z0-9_-]{0,63}$`): the tool name's other characters
become `_`, a leading digit gains a `_` prefix, and a name that is too long or
already taken becomes its first 55 characters plus `_` and 8 hex digits of
SHA-256(`<server>\0<tool>`). Calls use the original tool name.

Desktop selects the discovery guidance from the verified OMP runtime version
for both providers. Scient Agent reports its underlying OMP version through
`--runtime-info`. Its additional product version gate covers mounted-tool
restoration in revived subagents. The extension reads the selection from
`SCIENT_AGENT_CONNECTOR_LOAD_MODE` and keeps the same registrations on reload.
On device runtimes, use `read` for the schema and `write` for JSON arguments.
On command runtimes, use bash to run `<command> --help` and then
`<command> <args>` or `<command> -j '<json>'`. Disabling tool commands or
running without bash exposes the enabled tools directly.

Claude and Codex format connectors with T3's formatter for settings servers
(`connectorMcpServers`). Installed also lists the environment's
`settings.mcpServers`, which `takesSettingsServers` shows only for the agents
that receive them. Nothing in the app adds one: Add makes a connector, and so does Add beside a
server in Settings → Tools' "Found in your agents" (`AddAgentServerDialog`). New ones come only
from `settings.json` or an agent asked to edit those settings.
Settings servers have no Scient egress rules: they reach whatever address or
command the user typed, as in T3. Each change there sends the entry the client
saw (`mcpServersExpected`), and the server
refuses it inside the settings write lock (`mcp-server-changed`) when that entry
has changed. Otherwise an old copy could pair a new key with an old address. A
server whose config lacks `mcpServersExpected` ignores the check, so its rows
are read-only, as is a row whose server a managed policy locks in whole or in
part. Edit opens the one-line form when only the address or command can change;
a server with headers, sign-in settings or environment values opens the full
form, which keeps saved secrets unless retyped. T3's forms sign its gateway out
before they move or remove an HTTP server. Scient doesn't mount that gateway
(`UPSTREAM.md`, Decision A), so the sign-out only refuses a stale edit and
otherwise succeeds.

**Moving a settings server** (`SettingsServerMove`, `extensions.settingsServers.move`).
Only a person can request a move. It requires both settings write and providers manage.
The dialog and server compare agent reach by instance. The request lists the agents shown as
potentially gaining access. A change to that list or a loss such as external OpenCode blocks
the move. Tool names and approvals can change even with the same server name.

Managed settings, a project override, a thread switch (including archived threads), a name
collision, an equivalent settings service or a saved project choice block the move. Commands
run in the project folder with Scient’s environment. Refuse keys, substitutions and values the
launcher could trim. Hosted keys stay in the connector vault. Refuse a configured sign-in app
with a key, a pinned issuer or token endpoint, or a service that accepts an anonymous probe.

Under the connector write lock, save the new connector off without publishing it. Check
the complete source including keys and repeat eligibility checks inside the settings write
guard. Turn the original off, then publish the connector with the original enabled state.
Failure discards the staged record and its files and keys without an Undo entry. Restore the
original only if it still matches the entry just saved. A process crash between turning the
original off and enabling the connector can leave both off. The original and its keys remain
in settings. Remove the connector and turn the original on to go back. Undo preserves a free
name and refuses to restore a moved server over its replacement.

Reserved server names: `scient`, `t3-code`, `t3_code`, `t3code`. Connector names
are `[a-z0-9_-]{1,48}`, unique, and suffixed `_2`, `_3` on collision. Planning
skips a connector whose name the provider instance last reported as one of its
native servers (a conservative check: the report may come from another
workspace). Claude's native servers depend on the workspace, so the Claude
adapter also asks the live CLI (`mcpServerStatus`) before it registers
anything; a connector whose name a configured server already uses is left
unregistered and the credential's receipt moves it to skipped with
`name-collision`, so a user's own server is never replaced. If the CLI cannot
list its servers within 10 s, every connector is withheld for that query and
skipped with `native-servers-unknown` (fail closed: naming a plugin's server
in `setMcpServers` would replace it). Each query starts through
`McpProviderSessionConfig.beginConnectorRegistration`, which the issuing server
runtime binds to its own receipt store and credential and which hands out a
per-credential sequence before anything is awaited. Once `setMcpServers`
returns, the query reports its settled outcome: connectors it withheld, plus
connectors the CLI listed errors for (or every connector when registration
rejected, timed out or was interrupted) as `registration-failed`. The receipt
keeps the report of the query that started last, across every session sharing
the credential, so a later query that registers a connector returns it to
delivered and an older query that settles late cannot overwrite it. The
sequence and the latest accepted outcome live in the credential's tracker,
created once when the credential is issued, so replacing or evicting the
thread's receipt never resets them: when the manager records a receipt for a
reused credential it applies that outcome in the same step, so the receipt
never shows a withheld connector as delivered.

A session without an MCP injection channel (for example an external OpenCode
server) records a receipt with no deliveries and every eligible connector
skipped as `transport-unsupported`, replacing any earlier session's receipt.

### Local connectors

A local connector is a connector whose source is `local`: an MCP server Scient
runs as a stdio program on the server host. Everything above (delivery,
availability, enablement, receipts, the proxy and its redaction, Test) applies
unchanged; only the upstream differs. `forward` hands a local record's exchange to
`LocalConnectorProcesses` instead of `fetch`, which serves the program as
Streamable HTTP:

- Each agent gets a private session. The proxy binds its id to the provider
  session as it does for hosted connectors. The host keeps the original
  handshake in memory for the life of the session, up to 4,096 bindings.
- On a miss, `initialize` starts the program. Once initialized, Scient requests
  the tool list even if the agent only probes capabilities and disconnects.
  Only the real handshake and a successful, complete, nonempty, unpaged list
  can be reused. Setup and sign-in placeholders, Test and authoring checks
  never supply a list. Programs with capabilities beyond tools (including
  logging and resources) or observed requests to the client run eagerly.
- On a hit the host answers the handshake, ping and first-page tool discovery
  from the saved results. The first call or other request starts the program,
  replays the handshake and refreshes discovery. Calls go to the program even
  if the name is absent. A changed list prompts listening agents to list again
  and advances the delivery revision for the next provider setup. An agent that
  never lists again hears of it in its next tool result.
- `LocalConnectorCatalogs` keeps owner-only files under
  `<stateDir>/connector-catalogs/<connectorId>/`, separate from connector state.
  Agents share entries for the same working folder, protocol and client
  capabilities. A keyed fingerprint covers the platform, executable, arguments,
  manifest and file stamp, source, settings, account, keys and session values.
  The host rejects results that credential redaction would change. Writes
  replace files atomically under the host's lock. A revision check fences
  delayed replies after invalidation. Entries expire after four hours or a
  shorter server TTL. A changed launch, list change notice, startup failure,
  Restart, setup edit, Turn off or Remove invalidates discovery. A program that
  stopped or could not start invalidates it without the change notice: a chat
  answered from memory starts no copy until its own next request. Only the digest
  of each list stays on disk, until a list is saved over it or the connector is
  cleared, and those chats stay on record, so a later tool change or Restart
  still advances the revision and reaches them, also after a start that failed
  in between. When the
  saved list is unusable, the program starts and its real list is compared with
  the old one: only a different list counts as a tool change, and the order of
  the tools does not.
- **Start with every chat** in Edit setup sets `local.startWithEveryChat`.
  When absent it defaults to the manifest's
  `_meta["com.scientfactory.scient"].startWithEveryChat`, otherwise false.
  Older builds can read the record and already start every program eagerly.
- A request's response goes to the POST that carried it, as SSE. Other server
  messages go to the oldest open POST stream, else the GET stream, else a backlog of
  100 replayed to the next GET. Non-JSON stdout lines are dropped; a line over 32 MiB
  stops the program.
- An agent that lists its tools again on `notifications/tools/list_changed` (by
  `clientInfo`: Claude Code, OpenCode, and Codex 0.174 or later, whose
  `mcp_tool_list_changed` feature Scient turns on for threads with connectors) waits at most 4 s
  for the program's own answer to `initialize` or `tools/list`, counted from its
  request, or from the end of a restart the request waited for. If discovery takes too long, Scient gives a tools-only handshake
  and an empty list. It holds the agent's other messages until the program
  accepts the handshake and sends `list_changed` once it answers. A late tool
  list is kept for the agent's next `tools/list`. The program can negotiate an
  older supported MCP version on stdio. On a miss every other agent, including Test, waits for the real handshake.
- Restart, setup changes, a crash or 30 minutes without requests (swept every
  minute) stop the process tree. Copies set to start with every chat skip the idle sweep.
  A revoked provider session stops every copy its agent opened, those included
  and all together (`endProviderSession`, from the session registry's `onRevoke`),
  and a request of that session still on its way opens nothing (the host
  remembers the last 4,096 ended sessions); an expired one stops none, since it
  can be revived. A request whose own session was closed while it waited in the
  host starts nothing. Up to 8 processes per connector and 32 total
  can run. The host stops the least recently used idle process to make room.
  After any of these, the first tool result includes a warning that the
  previous program's in-memory state was lost. Clients that ignore server
  notifications still see it.
- The next request in that session starts one new process, even when several
  calls arrive together. Scient resolves the current setup and replays
  `initialize` and the agent's `notifications/initialized` before sending calls.
  Agents that list tools again are then told to, since setup or an update can
  change them; Scient adds `listChanged` to the program's handshake for them.
- Launch preparation and `initialize` each have 5 minutes, because a first `npx`
  or `uvx` start downloads its packages before it can answer. A restart right
  after a new sign-in has 30 seconds. On failure, waiting requests get the reason
  and the next request tries again.
- When a process stops during a call, Scient reports that the outcome is unknown
  so the agent can check whether the action took effect. It never repeats that
  call. Aborting a POST cancels outstanding requests in the program with
  `notifications/cancelled` and drops calls still waiting for startup.
- `DELETE`, Remove, Turn off and loss of a grant end the affected sessions.
  Shutdown closes all remaining sessions and their process trees.
- A failure to start or a crash is recorded as `lastError` with the program's last
  stderr line, key values removed; the first successful answer clears it.
  `ConnectorSummary.local.running` counts running processes and the change feed
  advances when one starts or stops.

**Every local connector is a folder with an MCP Bundle `manifest.json`**
(`LocalConnectors`). Scient reads the manifest each time it starts the program
(cached by modification time), so editing the folder and choosing Restart applies
the change. The record keeps the startup choice, folder, whether Scient made it (`owned`,
removed with the connector), plain answers (`settings`) and linked keys (`keys`):

- `local-bundle`: a `.mcpb`, `.dxt` or `.zip` file is unpacked into
  `<stateDir>/connectors/<name>-<id>` (links and entries outside the folder refused,
  executable bits kept, 2 GiB and 100,000 entries at most); a folder with
  `manifest.json` is used in place.
- `local-command`, `local-package` (a registry entry's `localPackage`: npm via
  `npx -y`, PyPI via `uvx`, recorded with `source.registry`) and `local-import` (a
  stdio server from Claude Desktop, Claude Code's `~/.claude.json` including its
  per-folder servers, Codex's `config.toml`, Cursor's `mcp.json`, or a project's or
  chosen folder's `.mcp.json`; `${NAME}` in its variables is filled in, and one that is
  unset becomes a question) get a generated manifest (type `binary`, author
  "Added in Scient") in Scient's connectors folder. Plain variables are written as
  they are; key-like ones (`*KEY`, `*TOKEN`, `*SECRET`, `*PASSWORD`, …) and declared
  package variables become `user_config` questions. An imported server keeps its
  folder as `_meta["com.scientfactory.scient"].workingDirectory`. A typed command, and an
  imported one a coding agent runs without a folder of its own, get `project`.
- `local-import` of a web address becomes a hosted connector instead (`importedRemoteInput`):
  `${NAME}` references are filled in, an `Authorization` header or its only key header
  becomes the connector's key, and the rest its extra headers. A key inside the address is
  refused, since addresses are not secret. References read the environment programs get, without
  Scient's own variables. `isImportedKey` decides what is hidden: by a variable's or header's
  name, by the name it refers to, or by a value that is a token or a URL with a password.
  `extensions.connectors.importable` lists importable servers by name and command;
  variable values stay on the server, and Add reads the source again.
- `extensions.connectors.inspectLocal` returns a bundle's name, questions and any
  reason it cannot run here, or the servers of a folder's `.mcp.json`.

The program runs in its own folder unless the manifest's Scient `_meta` names
`project` (the thread's worktree, else its project folder) or an absolute folder.
It gets the user's environment without Scient's internal variables
(`agentProcessEnvironment`, as agents get it). `${__dirname}`, `${HOME}`,
`${DESKTOP}`, `${DOCUMENTS}`, `${DOWNLOADS}`, `${/}` and `${user_config.*}` are filled
at start; a whole-argument multi-value setting becomes one argument per value; `uv`
bundles default to `uv run --project <dir> <entry>`; `platform_overrides` for the
host replace `command` and `args` and merge `env`. Node bundles run on Scient's own
executable with `ELECTRON_RUN_AS_NODE=1` (system `node` for a single-executable
server); other commands resolve on PATH, and Windows `.cmd`/`.bat` shims run through
`cmd.exe` with escaped arguments (`resolveSpawnCommand`). A missing program fails Add
with a plain reason ("Needs uv …").

**Keys are Accounts API-key accounts linked to the connector**, never copies.
`settings` holds plain answers; `keys` maps a `sensitive` question to an
`account:<id>:token` ref. Add and setup take a chosen account, or save a pasted value
as a new account (or as the new value of the account that key already uses); an
unanswered key links an existing account whose `envName` matches. At start each key
resolves through `AccountsService.resolveBound` with the `local-connector` consumer
(no site; Off switches and the account's project scope apply against the thread's
project; uses appear in Accounts activity). Values reach the program only through its
environment: a manifest that puts a key in `args` is refused at Add. Every nonempty
value joins the proxy's redaction set. After an Accounts change, each process
checks its own keys against its project's current access on the next request.
A changed value replaces that process. A removed key starts the setup answerer,
which stays available across follow-up requests. Removing a connector keeps its
Accounts keys.

**Needs setup.** A missing required answer or key (or a linked key Accounts refuses)
does not block Add or delivery. `ConnectorSummary.local.missing` names what is
missing and the row shows Needs setup; Test returns `needs-setup`. Until it is set up,
a session starts Scient's setup answerer (`<stateDir>/connectors/.scient-setup.mjs`
on Scient's Node) instead of the program: it lists the manifest's declared tools
and answers every call with what is missing and to call `scient_connector_setup`.
`extensions.connectors.update` with `localSetup` (the page's Edit setup) and the
agent tool `scient_connector_setup` save answers and keys and restart the
connector. A setting sent empty is cleared; one left out is kept. The agent's
next request in the same session reaches the newly
configured program. `scient_connector_setup` saves plain answers the agent
collected in chat; each missing key goes through `scient_account_add`'s private
secret card, or links a matching saved key without one; `replaceKeys` asks again for
a key the program rejected.

The record keeps `url` as `scient-local:<connectorId>` (unique, never fetched). Older
Scient versions cannot decode `source.type: "local"`, so they preserve such records
verbatim instead of treating them as remote connectors.

### Agent-made connectors

Agents build, fix and improve local connectors with three tools in the Accounts toolkit
(`LocalConnectorAuthoring`), next to `scient_connector_setup` and the tools for any connector
(below):

- `scient_connector_copy` writes an installed connector's folder, or the template from the
  built-in `connector-authoring` skill, into `connectors/<slug>/` of the calling thread's folder.
  Scient does the writing, so sandboxed agents can edit the result. A taken name gets the next
  free one (`name-2`). A `connectors` folder that is a link, or a target whose real path leaves
  the thread's folder, is refused. For an installed connector it also returns the status,
  `lastError` and the log tail.
- `scient_connector_check` starts a folder's manifest outside any record, with the launcher
  installed connectors use. It can borrow an installed connector's settings, keys and sign-in, or
  use a named sign-in. It lists the tools, runs the sample `calls`, and stops the program. Missing
  keys or a missing sign-in are reported, and the program still starts. A malformed Scient `_meta`
  block is a problem, never a silent default.
- `scient_connector_save` checks again, then either adds the folder as the user's own connector
  (owned, on, all projects) or swaps it into an existing one. A vendor's bundle (`owned: false`)
  becomes the user's own copy (`forkedFrom`). Settings, keys and the sign-in link are kept, and
  the connector restarts.

**Package code.** Copying an npm or PyPI package connector (a generated `npx -y pkg@v` or
`uvx pkg==v` manifest) also brings its code in (`PackageSource`), with the tool that runs it:
`npm install` puts the package in `package/` and its dependencies in `node_modules/`;
`uv pip install --no-deps --target` puts a PyPI package (with its `.dist-info`) in `package/`,
its `Requires-Dist` go to `pyproject.toml` (`package = false`), and `server.py` calls its console
script. The manifest is rewritten to run from the folder with the same arguments and setup:
`node` on Scient's own Node, or `uv run --project`. `.venv` and `__pycache__` are left out of
copies, saves and exports, since uv makes them again and a moved `.venv` no longer runs. The
copy's `source` says where to edit, or why the code isn't there (no npm or uv). Measured:
`@mcp-z/mcp-gmail` 2.3.3 is 4,465 files and 49 MB with its dependencies, inside the
20,000-file and 200 MB folder limits; `mcp-server-fetch` is 25 files. A copied command that runs
a script outside its folder names that script in `source`.

**Any connector.** Three more tools (`ConnectorAgentControl`) work on hosted and local
connectors alike through the calls the Extensions page makes:

- `scient_connector_list {query?}`: each connector's server name, kind (hosted or local), on or
  off, status (`ready`, `needs-setup`, `needs-sign-in`, `error`, `off`), last error (one line)
  and what is missing. With `query`, up to 10 Discover entries (Scient's picks, then the
  Registry) with whether an agent can add each, or why not.
- `scient_connector_add {from}`: a Discover or Registry name, an https MCP address, or a
  `.mcpb`/`.zip` path, through `connectors.add` (on, all projects), then the connector test for
  its tools, using what the chat's project may use. A hosted entry that needs an API key or the
  user's own OAuth app asks for it in the private secret card, as `scient_connector_setup` does:
  the key becomes an Accounts key bound to the connector, the app's client ID and secret go to
  the connector; nothing passes through the chat. Entries that need an address or GitHub's
  Source Control account are refused with that reason. A local add records `changedBy: agent`.
- `scient_connector_control {connector, action}`: refused for a connector the chat's project
  doesn't receive (delivery's rule). `on`/`off` and `restart` through `connectors.update`;
  `remove` through `connectors.remove` as the agent's (Removed connectors); `sign-in` for a hosted OAuth connector starts `startSignIn` with Scient's
  own loopback origin and opens the authorization page as the user's own tab in the chat's
  browser (no agent holds it, so there is nothing to take over), or returns the link when the
  chat has no browser. A local connector's sign-in points
  at `scient_account_sign_in` with its linked account.

`scient_connector_check {connector, calls?}` without a folder runs `connectors.test` on the
installed connector, hosted ones too, with the chat's project, so a sign-in or key scoped to another
project counts as missing, and makes the `calls` through the same client. A connector reaches a
provider session only when the session starts, so this is how an agent uses one it added or saved
in the same chat; the add, save and `on` messages say so. Both checks pass every returned field (tool names, descriptions,
parameter schemas, call results, errors, logs) through `ConnectorRedaction.redactText` with the
program's keys (however short) and session cookies, in any encoding; a cut never shows part of
a credential, because the word it splits is left out.

**History.** `FolderHistory`, shared with personal skills, swaps a folder in one step, with
rollback, and keeps 10 entries per connector, fewer when they pass 100 MB together (the newest
always stays, never with a gap), in
`<stateDir>/connector-history/<connectorId>/` (`created`, `replaced`, `removed`; a removal keeps
the record so it can come back). `extensions.connectors.undo` restores the newest entry.
Undoing a connector's creation is not offered, because Remove keeps a copy and has its own Undo.
Undo links the sign-in again for the manifest it restores. Save, Undo, remove, copy and export
of one connector, and setup through `connectors.update`, take a per-connector lock, so they
never interleave.
Summaries carry `changedBy`, `updatedAt`, `forkedFrom` and whether Undo is possible.
`extensions.connectors.export` returns a local connector as `.mcpb`.

**Logs.** `ConnectorLogs` keeps the last 16 KB of each local connector's stderr in
`<stateDir>/connector-logs/<connectorId>.log`, across restarts, with keys and cookies removed.
It is deleted with the connector.

**Studying a site.** `preview_network` lists a tab's recent requests and shows one request's
headers and bodies. Its masking is defence in depth, not the boundary, because an agent can
already run `preview_evaluate` in the same tab. What it guarantees: no value Scient knows is
secret for the tab, of 4 characters or more, appears in any URL, header or body it returns.
Those values are the tab's cookies for the listed addresses, the Cookie, Authorization and
Set-Cookie values of its kept requests, and its password fields. Each request keeps the values
learned when it was recorded, and a listing covers exactly the requests it returns. Each value
is searched for as written raw, percent- or form-encoded, JSON-escaped, as HTML references
(decimal, hex or any named one), and as standard or URL-safe base64 at each alignment, with no
minimum length. The output is searched for these forms and never decoded. Values of 1 to 3
characters are not hidden: hiding "en" or "1" everywhere would garble pages and protect nothing.
Best effort: values named like secrets, and unknown token-looking values, are hidden by parsing
HTML and XML (with CDATA and `srcset`), multipart, forms, and JSON (and JSON inside JSON strings
or `data-` attributes, one level deep). A format Scient cannot parse is left out.

Bodies are read from the browser only through the tab's own CDP session, never with
Playwright's `response.body()`, which may fetch the address again in full when a body comes back
as no text. The session counts each request's decoded bytes (`Network.dataReceived`, final at
`loadingFinished`); the page's own numbers are never used. Only the main frame's answers are
matched: a subframe in its own process or a service worker is counted on another session.
Playwright reports a dedicated worker's answers as the main frame's, and its bytes are counted on
the worker's own session: once a page has had a dedicated worker, all its bodies are left out.
Only requests the session saw from their start have a count, and a count still loading is never
dropped to make room. As an answer arrives, the requests with its method, address and status are
pinned; once they settle, those that failed before any answer (a page cancelling a request and
asking again) are dropped, and exactly one must remain: it is then the answer's own. Its count is settled once the
answer finishes and kept with the request, and the body is read by that request's id with
`Network.getResponseBody`, which answers with exactly that body (empty is empty) or an error. Only documents and XHR/fetch answers are read: the browser keeps those as received, while a script, style or image comes from its cache, which a later load of the address can replace with a larger body.
None, or more than one, and the body is left out. Text comes back as UTF-8, up to 3 bytes per
counted byte, so every read reserves and is capped at 3 × its count, within 24 MB at once, the
same for bodies read as they arrive and for an agent's request. A left-out GET body's note,
masked like any other output, names the rule that left it out and tells the agent to fetch it in
the page with `preview_evaluate`, streaming and stopping at 1 MiB; other methods are never
repeated. Headers named like secrets are hidden, except the HTTP/2 pseudo-headers `:authority`,
`:method`, `:scheme`, `:status` and `:protocol`; `:path` is masked as the URL is.

The work is linear. Bodies are cut to their output limit before masking (32 KB shown, 1 MB saved
to a file), the tokenizers use no recursion, and nesting past the limits leaves the body out with
a note. Known values are found by one Aho-Corasick automaton per written form, so the work does
not depend on how long the values are. Each masking call also has a fixed budget of 32 million
character comparisons; past it the body is left out as too costly to mask, never shown unmasked.
Reading the tab's cookies and password fields waits at most 300 ms and is reused for 3 seconds,
and an empty list returns at once.

### Signed-in connectors

A manifest's `_meta["com.scientfactory.scient"].signIn: { site }` (https, or `http://localhost`
and `http://127.0.0.1`) means the program needs the user signed in to that site. Setup and
`scient_connector_setup` link an Accounts website sign-in for the site (`local.signIn`), or list
it as missing. At each start, `connectorSessions` reads the site's current cookies from the
sign-in's browser profile in a hidden tab, writes them as owner-only files under
`<secretsDir>/connector-sessions/<connectorId>/`, and passes these environment variables:

- `SCIENT_SIGN_IN_SITE`
- `SCIENT_SIGN_IN_COOKIES` (JSON)
- `SCIENT_SIGN_IN_COOKIES_TXT` (Netscape)
- `SCIENT_SIGN_IN_USER_AGENT`

The program never gets the password. Every response event is checked against the connector's
current credentials, so cookies from a new sign-in during a call are covered too, and earlier
values stay. Keys and cookie values of any length are redacted wherever they appear, in the
encodings the proxy checks. Every exchange checks the sign-in again: whether it exists, covers the site,
is on, has global agent access and is in the project's scope. If not, the running copies stop and
the session files are deleted. A university's own sign-in service stays in the browser.

**Expiry.** A tool result whose text starts with `SCIENT_SIGN_IN_EXPIRED` makes the process host:

1. Let the session's other calls finish on the old process, for up to 30 s.
2. Sign in again (`guardedSignIn` with the unattended `connector` caller: saved password and
   authenticator code; at most once per 2 minutes per sign-in).
3. Use a newer session the profile already holds, if there is one.
4. Rewrite the files and start a fresh process inside the same agent session, replaying the
   handshake.
5. Retry only the calls that reported expiry, once.

A call cut off by the swap returns an "outcome unknown" error and is never replayed. If the
old process stops while it waits (the agent closes it, the program exits, the sign-in is revoked), no
new process starts. When the
site needs the person, the agent is told to sign in, and the connector shows Needs sign-in with a
Sign in button.

**Write-back.** A site that rotates its session cookie on each answer would cost a new sign-in
after every restart. A manifest's `signIn.writeBack { cookie, path?, reads }` names that one cookie
and the fixed paths of its reads. The program sends `scient/readWithWebsiteSession { operation,
query? }` on stdout; the host answers it on stdin and the agent never sees either message.

Scient then makes the GET itself, through `readWithWebsiteSession`:

- The read goes to the exact origin. It follows no redirect, takes no caller headers, and sends
  the profile's cookies and user agent.
- Only that slot's rotation or deletion goes back into the profile, under the rules of
  `decideWriteBack` (`packages/shared/src/scientCookieWriteBack.ts`):
  - The slot must be host-only, Secure and HttpOnly at that path, and sent with this request (the
    jar is read for the GET's own URL).
  - Only headers for exactly that slot count (a header without Path takes the request's
    directory); a same-name cookie elsewhere is another cookie.
  - No new slot is made, and Secure, HttpOnly and SameSite are never loosened.
  - A signed-out answer may only delete.
- Writes are serialized per profile, from the sign-out fence noted first to the commit, and one
  profile, resolved once, serves the cookies, the checks and the write-back. Right before the GET
  the row is read again, must be in that profile, and its grant, version and the fence are checked
  in one locked step, so a sign-out during the jar read sends nothing.
- After the GET, and at the commit, `unlessSignedOutSince` checks the grant, the row's version and
  the fence in one locked step. A change meanwhile, a fenced commit included, discards the answer
  before the program sees it. A session Scient's own sign-in made is published the same way.
- The browser operation `accountWriteCookie` writes only while the slot is still that Secure,
  HttpOnly cookie with the SameSite and value Scient sent, then reads it back.
- The body is streamed and the read cancelled past 4 MB; a bodiless answer (204) keeps its
  status and headers.
- The answer gives the program status, content type, body and one of `ok`, `signed-out`,
  `forbidden` or `unreachable`. It carries no headers or cookie values. Only `signed-out` leads to a
  new sign-in.
- Writes apply on the computer that made the read; copies to other computers keep their own
  rules.

**Service tokens.** A site whose API takes a token it mints from the signed-in session (Moodle's
mobile launch, Panopto's embed) needs no stored key. `signIn.tokens { <name>: { path, pattern,
decode?, separator?, part? } }` names the minting page on the site; `{nonce}` in the path becomes
fresh random hex. The program asks `scient/serviceToken { name, renew? }`. Scient makes the same
read as above (with write-back when `writeBack` names a cookie), then takes the pattern's first
group from the redirect's `Location` (first 8 KB) or the body (first 1 MB), with a 100 ms bound on
the match (`serviceTokens.ts`). It decodes base64 and picks
a part when the recipe asks, and accepts one printable line only. The token is kept in memory per connector and name, for one sign-in, session and recipe; a new
sign-in or an edited recipe mints anew, as does `renew`. Before the mint Scient notes the sign-out
fence, a digest of the profile's cookies for the minting page's own address (so a slot at a deeper
path counts) but the rotating slot, and the slot's own value. Every delivery, kept or new, needs the link to allow it, no sign-out since (asked again after
the jar is read), the same digest, and the same slot value or one Scient's own read rotated it to
and saw land (`rotatedTo`). A sign-out or a
withdrawn link refuses. Another session in the profile mints anew, and a session replaced during
the mint refuses that token. The token joins the connector's redacted values at once: its answers,
its error output and its exit message are all checked against the live set. A
signed-out or unreachable answer comes back as that outcome, never as a token. Nothing in the
code knows a site.

**Development candidates** can trust a local test site's certificate: the desktop app reads SPKI
hashes from `server-browser/dev-trusted-spki.txt` in its own state folder, only when
`VITE_DEV_SERVER_URL` is set and the app is not packaged.

### Receipts

```ts
ExtensionDeliveryReceipt {
  threadId; providerInstanceId; providerSessionId; issuedAt;
  delivered: { connectorId; serverName }[];
  skipped: { connectorId; serverName; reason: "needs-auth" | "needs-credential" | "disabled"
             | "project-deselected" | "transport-unsupported" | "name-collision"
             | "native-servers-unknown" | "registration-failed" | "plugin-in-agent" }[];
}
```

Published per thread over the existing environment RPC stream and shown in the
thread header. `plugin-in-agent` marks a matching native plugin server (see [Delivery](#delivery-by-component)).

## Provider plugins and provider MCP servers

Published inside provider snapshots exactly like `ServerProviderSkill`:

```ts
ServerProviderPlugin { id; name; displayName?; description?; version?; marketplace?;
                       source: "local" | "remote"; installed; enabled;
                       canUninstall?; components?: string[] }
ServerProviderMcpServer { name; status: "connected" | "failed" | "needs-auth" | "pending" | "disabled" | "unknown";
                          authStatus?; pluginId?; toolCount?; scope?; error? }
```

- **Codex**: `plugin/installed` and paged `mcpServerStatus/list`, enriched outside
  health checks. App summaries combine `app/installed` with targeted `app/read`
  requests. The first machine listing can publish before app details arrive.
  Up to four plugin detail reads run concurrently per listing.
  The store keeps one browsing client per provider. Codex returns the whole directory
  in one `plugin/list` response, over 24,000 plugins and 200 MB in December 2026.
  `CodexCatalogStream.ts` drops each plugin's unused search keywords as they arrive, so the
  rest fits the client's 128 MiB message limit. Scient indexes compact summaries, reads full details
  on demand and projects only the requested page. When remote listings share a native
  ID, store links distinguish them by remote ID. An installed copy keeps its native ID.
  Catalogs expire after an hour. Installed membership refreshes after 30 seconds or
  an inventory refresh. Installed plugin pages can load without the directory.
  Explicit refreshes share a temporary Codex process for the remote download, which
  can take minutes. Browsing continues on the last complete catalog. A successful
  refresh replaces it after checking the account and installed list. Account changes
  and successful refreshes discard cached details and skill documents.
  Icon downloads do not serialize plugin and skill reads.
  Local logos and skill documents stay inside the real plugin source directory
  and are capped at 256 KB. Skill reads fail visibly after 15 seconds.
  Antigravity preserves Google's official and partner feed order in the full store.
  Its Discover shelf alone leads with Scient's picks (`StorePicks.ts`). On the shelf and in the
  full Claude Code store, the server orders official plugins by Anthropic's public unique install
  counts. A page's `order` says what leads it, for the shelf's label. Other sources keep their positions. Only the fixed public statistics
  file is requested, with no account data, query or plugin names. A missing
  count leaves that plugin after counted entries in manifest order. If the
  file fails to load within three seconds, use the last counts or manifest order.
  The first page rechecks after an hour on success or 30 seconds on failure.
  Cursors retain their original order across refreshes. The server keeps the
  four most recent rankings. After a restart it can recover a ranking from
  the unchanged public file. If the original ranking is gone the page asks
  for a refresh. Refresh retries all open pages even if their cursors stay
  the same. When the first page changes, the UI follows the new cursors to
  reload as many pages as were open.
  Searches and category filters skip the statistics read.
  Uncloned shared plugins show inline declarations
  until installation makes their remaining contents available. Uninstall and
  MCP OAuth retain the existing admit/mutate/verify path.
- **Claude**: live session plugins/MCP status are combined with an on-demand,
  promptless account connector probe. The probe disables hooks and user settings,
  sets `ENABLE_CLAUDEAI_MCP_SERVERS=true`, and deliberately omits
  `strictMcpConfig`. It polls once per second until nonempty `claudeai` results
  repeat, with a 15-second deadline, then closes. No model call is made. The
  ordinary health probe keeps account connectors disabled. Extensions opening,
  Refresh, and return from sign-in trigger the account inventory; background
  refreshes are throttled to ten minutes. Sign-in opens claude.ai's connector
  settings. Local installed plugin metadata comes from the selected Claude home.
- **Scient Agent**: bounded `plugin list --json` through the exact configured
  executable and isolated root. When `--runtime-info` lists `mcp` in `hostCommands`,
  `mcp list` reports the servers a conversation would load with their live status and
  replaces the configured rows; it omits disabled servers, so `disabled` rows and other
  sources' rows (ChatGPT apps) stay. An older agent, or a failed listing, falls back to
  `<root>/agent/mcp.json` and plugin MCP files, which prove a server is configured, not
  connected. **Sign in** runs `mcp login <name>` with `SCIENT_AGENT_HOST_PAGES=1`: the
  process prints the authorization page and holds the browser callback, in the sign-in's
  scope, until it reports the outcome; the agent stores the credential and the inventory
  re-reads. An older agent's rows offer no **Sign in**.
  Enable, disable, and uninstall are re-read and verified. Foreign Claude installs are read-only
  from this section. No configuration, environment, or credentials from an MCP
  definition are projected into the UI.
- **Scient Agent's ChatGPT apps**: the apps its own ChatGPT sign-in has
  connected, from `apps --json` through the same executable, root and gate.
  The command runs only when `--runtime-info` lists it in `hostCommands`; an
  older agent would read the word as a prompt. Rows carry scope `chatgpt`,
  the tool count and the app's `chatgpt.com/apps/<slug>/<id>` page, and read
  "Scient Agent only" with the reason "Uses Scient Agent's own ChatGPT account".
  A signed-out agent reports none. The agent calls ChatGPT's apps server
  (`chatgpt.com/backend-api/ps/mcp`, the one the Codex apps use) itself; Scient
  never holds the token. Conversations, and not title or other one-off runs,
  start with `SCIENT_AGENT_CHATGPT_APPS=all`: the agent then registers every
  connected app's `<app>__<tool>` tools for discovery, leaving out ChatGPT's own `connector_openai_*` features. **Add more on
  ChatGPT** opens `chatgpt.com/apps`. When the same service is also a delivered
  Scient connector, the agent currently receives both.

### Sign-in from a chat notice

- **MCP servers (Codex, Claude)**: upstream's notice sign-in (`provider.mcpSignIn.*`).
  `complete` without a callback address waits up to five minutes for Codex's
  `mcpServer/oauthLogin/completed`, which Codex sends when a browser on its
  computer reached its own callback page; the dialog starts that wait when it
  opens the page, only on a connection the desktop app proves is on the agent's
  computer, and keeps the paste field for every setup. Claude reports no
  finished sign-in, so without an address it succeeds only when the server
  already shows as connected. A finished or already-valid sign-in refreshes the
  provider instance, so this section stops showing needs-sign-in.
- **Codex homes**: chat and this inventory start app-servers of the same
  instance with the same `CODEX_HOME`, the instance's effective (shadow) home, so
  a chat sign-in is visible here. Read from Scient's code; Codex's own storage was
  not checked against its source. Codex keeps MCP OAuth credentials in the OS
  keyring by default, which does not depend on the home; with file storage they
  live in `CODEX_HOME/.credentials.json`, which a shadow home links to the shared
  home only if the file existed when the shadow home was built. Two instances
  sharing a home can then disagree until each signs in.
- **Antigravity plugins** (`scient/antigravity/pluginSignIn.ts`,
  `pluginAuthManifest.ts`): a plugin's failed tool call prints a
  `<plugin-card catalog-id="…">` and a sign-in link whose loopback redirect the
  running agy process serves. Every URL whose `redirect_uri` is loopback is
  scrubbed from tool snapshots and from every streamed channel before anything
  projects it, whether or not a notice follows, together with the `state` and
  `code_challenge` of any challenge seen. A stream holds a possible partial URL,
  secret or card (bounded) until that stream ends: a tool's output with its call,
  a reply or thought at the prompt's end, never at another tool's update. A challenge needs exactly one
  well-formed card and one URL in the tool's result, never in its input; streamed
  output counts once its call ends. It earns a notice only from a plain shell run
  (no pipes, chaining, redirection or substitution) of a CLI that the installed
  plugin's `auth.json` lists under `providers.*.clis`, read bounded from
  `~/.gemini/config/plugins/<slug>/`, whose `plugin.json` name equals the card's
  `catalog-id`, and whose `oauth2.authorizeUrl` and `oauth2.clientId` match the
  page's origin, path and `client_id`. The command name is the same evidence
  agy itself uses to hand the plugin its Google token (`delivery: env` for the
  bare CLI), so a different program by that name already gets the token from
  agy; the action adds no reach beyond it. The page must also be HTTPS with no
  userinfo or fragment, one `state`, and one `redirect_uri` that is HTTP loopback
  with a port of 1024 or above and path `/callback`. Partner plugins that sign in
  through MCP OAuth declare no CLI, so they get no button until their challenge
  is captured. The page stays server-side for ten minutes, bound to the session,
  the agent process (an exit or replacement retires it) and the thread that
  showed the notice; a newer challenge for the plugin replaces it. A
  model-repeated card on its own line is dropped while the attempt is live.
  `scient.pluginSignIn.open` (providers-manage grant) returns the page only on a
  click from a connection the desktop app proves is on the agent's computer
  (`scient/sameHost.ts`); the next successful run of one of the plugin's CLIs
  raises a signed-in notice.

### Shared plugins source

Scient Agent always uses Claude Code's plugins, and Codex's when its build can;
there is no desktop switch. The ordinary Scient Agent process factory and
plugin commands inject `SCIENT_AGENT_ENABLE_SOURCES=claude-plugins,codex-plugins`
once runtime identity proves Scient Agent 0.1.3 or newer; a build without Codex
plugin discovery ignores the id it does not know. Identity checks precede
injection. The agent unions these sources with its own enabled sources for
discovery; its `disabledProviders` remains controlling. No settings overlay
replaces arrays. The desktop inventory checks that switch through `config get …
--json` and honors Claude's user/project/local plugin enablement layers.

The `codex-plugins` source loads the skills and MCP servers of the Codex plugins
installed and enabled in `~/.codex/config.toml`, except OpenAI's host-coupled
ones. Each check of an enabled, installed Scient Agent reads `--runtime-info`
once (`scientAgentCapabilities`): `hostCommands` containing `apps` means it runs
ChatGPT apps, and `enableSources` containing `codex-plugins`, unless the agent's
`disabledProviders` names it, sets the provider's `usesCodexPlugins`;
`hostEnvironment` containing `SCIENT_AGENT_CODEX_REMOTE_PLUGINS` as well sets
`usesCodexRemotePlugins`. A failed read keeps what the same build last reported,
also when the whole check failed before it saw a version.

Codex keeps the plugins it installs from OpenAI's online catalogs
(`openai-curated-remote`, `created-by-me-remote` and the `workspace-*`
marketplaces; `isCodexRemoteCatalogPlugin`) with the ChatGPT account, not in
`config.toml`, and only Codex can read that account's list. When a session for
a Scient Agent with `usesCodexRemotePlugins` is prepared,
`scientAgentCodexRemotePlugins` asks every Codex instance with the same
`pluginHomes.codex` (`listPluginRoots`, which may answer from the last listing,
as plugin keys do) for those that are installed, turned on and unpacked in its
cache, and joins the lists: accounts sharing a home share its cache. The MCP
session carries them as `codexRemotePlugins`, and the OMP adapter sets
`SCIENT_AGENT_CODEX_REMOTE_PLUGINS` (a JSON list of ids) on the agent process,
replacing any inherited value; the agent loads them from Codex's cache like the
plugins `config.toml` lists, even when there is no `config.toml`. An instance
that cannot list them within 10 s is left out. Removing one uses its catalog id
from a complete `plugin/installed` listing, and fails rather than fall back to
its `name@marketplace` id, which Codex would accept without removing it. Their
`codex` audience carries
`remoteCatalog`, so it reaches only Scient Agents with `usesCodexRemotePlugins`.

Plugins reach an agent only through the home it reads. Claude instances report
`pluginHomes.claude` (their resolved Claude home); Scient Agent reports
`pluginHomes.claude` (its `CLAUDE_CONFIG_DIR` or `~/.claude`) and, while it loads
Codex's plugins, `pluginHomes.codex` (its `CODEX_HOME`, expanded like Codex's own
home and passed on resolved, or `~/.codex`); Codex instances report their shared
home as `pluginHomes.codex`. A Claude Code plugin's
`shared` audience and a Codex plugin's `codex` audience carry the owner's
`pluginHome`, and reach only agents reading the same home (an unknown home on
either side counts as the same). `storeInstallTarget` sends Scient Agent's Add
for a Claude Code plugin to the Claude instance reading its home, else to Scient
Agent's own installer, and for a Codex plugin to the Codex instance whose home it
reads; with no such Codex, Scient Agent gets no Codex route. Plugins from the
`openai-bundled` marketplace (by their `<name>@openai-bundled` id), where all of
OpenAI's host-coupled plugins live, stay Codex only; this under-claims bundled
plugins that would load. A Codex store entry built on a ChatGPT app keeps the
app's account audience.

Claude plugins' source home is `CLAUDE_CONFIG_DIR`, resolved on the server host, or the
server user's `.claude` directory. It is not a union of every configured Claude
profile. Existing sessions may need the agent's normal reload/restart procedure
before newly installed hooks or modules become active.

The shared shelf reads Claude's `plugins/known_marketplaces.json` and local
`.claude-plugin/marketplace.json` clones, together with Scient Agent's
`marketplaces.json` catalog paths. Reads are local, at most 4 MiB per metadata
file, 64 marketplaces per source, 10,000 entries per catalog, and 20,000 entries
in a combined listing. There is no per-entry discovery network request.
Includes comes from the cloned or installed plugin directory. Review metadata
is optional: only a completed `listings[].checks.review` matching the plugin's
repository and path in `plugin-directory-cache-v2.json` produces “Reviewed by
Anthropic” or “Reviewed by a partner”. Missing, unreadable, or unmatched review
metadata produces no review claim.

Installation uses an enabled Claude Code instance when available. For a store
configured only in Scient Agent, the action obtains that source from the live
owner, asks Claude Code to add it, re-reads Claude's marketplace registry, then
installs. Conflicting marketplace names are refused. Otherwise it uses Scient
Agent's own plugin CLI. Scient Agent's official Claude store is never added
implicitly: Discover offers “Add Claude Code's store”, backed by
`plugin marketplace add anthropics/claude-plugins-official` and a verifying read.
Hooks, local MCP servers, and extension modules are installable through their
native owner, as approved for this shared layer. Native installer restrictions
still apply, such as Scient Agent's unsupported npm marketplace source.

### Provider store RPCs and Codex cache

`extensions.providerStore.search { instanceId, query?, cursor?, limit?, preview?,
refresh? }` returns at most 50 entries. `extensions.providerStore.entry {
instanceId, entryId }` reads one detail page. Both are read-authorized. They
reuse the provider generation's optional store seam; they do not add store
contents to provider snapshots. Store and detail routes are
`/settings/extensions/store/<instanceId>` and
`/settings/extensions/item/store/<instanceId>/<entryId>`.

Each Codex instance owns one server-side `plugin/list` cache, refreshed after
one hour of use or on Refresh. Only filtered pages cross the client boundary.
The home preview lists Codex's available, uninstalled featured listings. The full store
leads with eligible featured listings in the order Codex supplies, then keeps
the rest in directory order. Ambiguous featured IDs stay in the directory
without promotion. Text searches skip curation. An API
key or other non-ChatGPT account receives a sign-in explanation instead.
Account changes invalidate the catalog and pending app sign-ins. A partial
marketplace response is refused rather than cached as complete.

Signed `files.openai.com` logos are fetched only for visible entries, through
`ConnectorOutbound`'s strict outbound policy, without redirects. Images are
limited to 64 KiB, checked for PNG/JPEG/WebP signatures, converted to
`ExtensionIconDataUri`, and cached (256 entries, one hour). A page's icon work
has a five-second budget; a slow icon leaves the usual fallback tile. Signed
logo URLs never reach the renderer.

### Antigravity Marketplace

An Antigravity instance whose resolved runtime is the agy CLI exposes Google's
two public catalogs (`antigravity-plugins-official` and
`antigravity-plugins-partners`, fixed `www.gstatic.com` feeds, no sign-in).
Each feed is fetched without redirects, capped at 4 MiB, schema-decoded and
cached for ten minutes; a failed feed is a `sourceFailures` entry while the
other stays listed. Partner entries carry `publisherType: "third-party"` and
show a developer notice before Add. Discover categories come from a reviewed
per-plugin map, then the feed's own category and keywords.

Add first runs agy's own `agy plugin install <name>@<catalog>`, which records
the catalog as the plugin's `source`, keeps it updated and refuses a folder
another source holds (verified on agy 1.5.12). It needs agy's own sign-in, not
Scient's per-instance profile. Whatever the command reported, Scient then reads
agy's raw list: the name listed with that catalog as `source` is an Add, any
other copy of the name is refused, and only an absent name falls back. The
fallback downloads the entry's gstatic archive (64 MiB cap), checks the feed's
SHA-256 before opening it, unpacks it without links, special files, escaping or
colliding names, keeps executable bits, checks `plugin.json`'s name and version,
re-reads agy's raw list as the last step before `agy plugin install
<staging-dir>` (which replaces a same-name folder), and runs it with a minimal
environment. A receipt in `<stateDir>/antigravity-plugins/receipts.json` records
name, catalog, version, source, digest, folder and the installed copy's identity
(folder device, inode, birth time and `plugin.json` digest), written only when
that digest equals the staged one and the folder was born after the install
began (where the system records birth times). agy has no no-replace directory
install, so a same-name install by another program in the moment between that
last list and the install can still be replaced; the named route has no such
window. Writes to one plugin folder, its receipts
included, take one permit shared by every instance using that folder.

An installed copy is the catalog entry when agy's `source` names the catalog or
a receipt matches that exact copy; it then carries the entry's id and Marketplace
Remove acts on it. A copy with no recorded origin (`source` null or
`antigravity`) whose `plugin.json` has the same name and the catalog's
repository, author or description shows as added but keeps its own
`antigravity:<name>` id, so only Installed removes it. Installed state,
enable/disable and Remove use `agy plugin list --json`, `enable|disable` and
`uninstall`. A catalog outage keeps Installed and Remove; an unreadable listing
pauses Add and Remove. A paired-harness instance lists the catalogs with Add disabled and says why.

Live check (agy 1.5.12, 2026-11-22): a plugin MCP server that needs a sign-in
(Canva's) does not load in `agy acp` or `agy -p`, which log "Not reloading plugin
MCP servers: cannot get the signed-in user"; agy signs those in only in its
interactive `/plugin` manager, which Scient cannot drive. Skills and CLI plugins
that sign in through `auth.json` (Google's) work in Scient chats. An installed
plugin listing MCP servers therefore says where its connection signs in, and its
service row does not claim the connection works.

`providerPlugins.act` accepts `install` (entry id, with an optional source
instance for shared stores), `add-official-store`, and the existing lifecycle
operations. Codex installation calls `plugin/install { pluginName,
remoteMarketplaceName }` (or the local marketplace path), then verifies the
owner's installed listing before publishing. Results carry `appsNeedingAuth`
and `authPolicy`. Connection buttons use `openAuthorizationPage` with validated
ChatGPT app URLs. `ON_USE` says “Connects the first time Codex uses it”; plan,
admin, and installation-policy restrictions disable the action with a reason.

`app/list` is paged with cursor-cycle and page limits. `app/list/updated` causes
an authoritative re-read and invalidates active store queries; window focus
re-checks connection state. Installed snapshots carry only the installed apps'
connection summaries. The store app-server lease closes after 60 seconds once
in-flight bounded work settles, or immediately with its provider scope. A later
query opens a fresh lease and re-reads state. Commands have time/output bounds;
retirement interrupts mutations and only the same generation can verify them.
All client mutations use the destination environment's settings grant.

### Focused probes

Tests next to the extensions owners cover the source/version gate with a real
synthetic executable, promptless connector stabilization with a controlled
clock, native plugin mutation verification, standalone MCP privacy, project
source overrides, local catalog parsing and review provenance, preferred-owner
installation, the large paged Codex cache, app notifications, icon limits,
account changes, and policy refusals. The Extensions browser suite covers the
verified install → connect → connected transition and the audience popover.
Live provider installs, account sign-in, and desktop smoke remain separate
qualification steps; mocked protocol tests do not establish them.

## Scient plugins

Scient's plugin package format is [Agent Plugins](https://agent-plugins.org)
(spec 1.0.0 and 1.1.0): a folder whose root `plugin.json` names an
`https://agent-plugins.org/schemas/<version>/plugin.schema.json` `$schema`. A
single install supplies the supported components to eligible sessions.

| Package part                 | In Scient's layer                                                       |
| ---------------------------- | ----------------------------------------------------------------------- |
| `skills/<name>/SKILL.md`     | Add-on skills, on by default, delivered like other Scient skills        |
| `mcp.json` `streamable-http` | Plugin-owned hosted connectors, never signed in by installing           |
| `mcp.json` `stdio`           | Plugin-owned [local connectors](#local-connectors) run from the package |
| `mcp.json` `sse`             | Listed as unsupported in the package notes                              |
| `hooks.json` (1.1.0)         | Available to compatible Scient Agent sessions                           |

### Validation

`AgentPluginPackage.ts` follows the spec's failure boundaries. A problem with
`plugin.json` rejects the plugin: no Agent Plugins `$schema`, a version Scient
does not read, a `name` outside `^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$` (1 to 64
characters, no `--` or `..`), a wrongly typed field, or (from 1.1.0) a malformed `extensions`.
Unknown fields, and 1.1.0 fields in a 1.0.0 manifest, are reported and ignored.
A component file whose `$schema` names another version than `plugin.json`'s
(§10.1), or that is malformed, turns off only that component. A bad server, hook
event or handler is skipped. So is a server whose name is blank: the spec does not
rule it out, but a connector and the name agents call it by need one. The installed
copy keeps the package's `mcp.json` as it is, and a build before this skip reads the
blank key as a server and can then not list Extensions: remove such a plugin before
going back to that build. Every
non-fatal problem is shown on the plugin's
page as a note, sent as `AgentPluginNote` data that the page words in the reader's
language. The spec limits neither the size of `plugin.json` nor the number of
servers, so only the package limits below apply. Servers follow the spec's rules:
a stdio `command` is one bare program or a contained `./` path (`.` and `..` are
resolved first, as for a `cwd` or a hook's command, so `./lib/../server` is
contained); `env` must not set
`PLUGIN_ROOT` or `PLUGIN_DATA` (§9.2: such a server is invalid; on Windows,
where names ignore case, other spellings are replaced); `cwd` is `./…`, `${PLUGIN_ROOT}…` or `${PLUGIN_DATA}…`; remote URLs
are https (http only on loopback) without userinfo or fragment, and header names
must not repeat case-insensitively. Reading the plugins an agent has installed
gives their manifests and hooks the same per-file limit as an install. A skill that is not a valid Agent Skill, or
carries a reserved `scient.skill.json`, is left out with a note. A skill whose
name is in use waits for that name to become available. The plugin page says
who has the name. Scient's own skills come first, then plugins that
brought the name first, then the person's skills, then waiting ones by install time
(`yieldedSkills` in the record). Updates and repairs preserve the original priority.
Legacy bundles still reject new conflicts.

### Storage, PLUGIN_ROOT and PLUGIN_DATA

The folder is read once into memory with the snapshot rules below, under
package limits (25,000 entries, 20,000 files, 32 levels, 100 MiB per file,
200 MiB in all, like local connector folders). There is no limit on the number of
packages. A link inside the folder is copied as what it leads to; one that leads outside,
to nothing or back to a folder above it is left out with a note, and only an unreadable
`plugin.json` refuses the package. The copy is digested, and staged into its own
version folder, `<stateDir>/scient-plugins/<name>@<digest12>/`. A version folder is
never moved or replaced: servers and hooks run from it, Windows refuses to rename a
folder in use, and elsewhere the program would lose its files. An installed copy equals
its source: an install, repair or reinstall uses a folder again only when its whole
tree is the source's, byte for byte, with nothing added. Otherwise the copy goes
beside it with a `-<8 hex>` suffix, because a hook can run any file it finds there.
`PLUGIN_ROOT` therefore changes with an update.

- **Crash safety.** The saved record names the folder. Until the record is
  replaced it names the old, untouched folder; afterwards the new, complete one.
- **Old folders.** Reconciliation points each retained local connector at the new
  folder (`followPlugin`). Folders no record names, after an update or a removal,
  are deleted at the next start, never while Scient runs: a server or a session's
  hooks may still use them. A folder stays longer while a connector could not be
  moved off it.
- **Loading.** The record keeps the SHA-256 of `plugin.json`. Loading requires that
  digest and reads only the components, with the skill files the install listed,
  so files a program writes into its own folder (`__pycache__`, `.venv`, `uv.lock`)
  change nothing. Everything is compared again only when a package is installed or
  repaired.
- **Edits to the installed copy.** An edited `mcp.json`, `hooks.json` or skill file
  takes effect at the next start; a file added to an installed skill is not read. An
  edited stdio server keeps its connector. A server taken out of `mcp.json` is no longer
  delivered: its connector is turned off, the page says so, and it comes back with the
  file. A server added there, or a hosted one with a new address, needs the package
  added again. A changed `plugin.json` withholds the whole copy until it is repaired.
- **Same name.** An installation has an established maker (`maker`): each author and
  repository that any of its versions named, whatever the latest one says. A package
  updates it without a question only if it has the same maker, has identical content,
  or neither ever named a maker and both come from the same `source`
  (`isSamePackage`). Two makers are the same by repository, or by author where one of
  them names no repository. An author and a repository can't be compared, so a package
  that names only one is not the same as one that names only the other. A maker that
  disappears is not the same either: the same folder or agent never outweighs a maker.
  `source` is the folder it was installed from (`folder:<real path>`) or the agent that
  has it (`agent:<instance>:<plugin id>`). A record from before `source` was kept has
  none, so an anonymous package that changed since then asks once.
- **How makers compare.** The author is the stated name, or the email when the name is
  blank. Repositories, and only they, compare without scheme, `git+`, `.git`, a
  trailing slash or case. A value too long to keep as text is kept as a SHA-256 in a
  field of its own (`authorSha256`, `repositorySha256`), which no stated text can
  equal. One that an earlier version cut short equals nothing. An earlier-format bundle
  never updates an Agent Plugins package.
- **Replace.** Any other package of the name needs confirmation. The refusal carries
  `sameNamePlugin`. After confirmation, the client sends its `revision` back as
  `replace`. The registry checks that the same installation and incoming package are
  still present under the write permit. A mismatch stops the install. A match commits
  the new package with its own installation, data folder and connector ids in one
  write, and that write lists what the old one still has to give up (`retired`).
- **Skill choices.** The skill policy finds a package's choices by plugin id, which two
  plugins can share. Each installation has a random `owner` id, kept by updates and by
  adding the same plugin again after Remove. `pluginOwners` in `scient-skills.json`
  says once per plugin name whose the choices in use are. Those of a removed
  installation are parked beside them, each with its owner (`parkedPluginSkills`). At
  start and after every commit, `settlePluginChoices` puts in use those of the
  installation that has the name now, parks those of a removed one, and drops the rest,
  in memory at once. If the file cannot be written, a diagnostic says so and Scient
  retries. Until then the file still names the other owner, so a restart comes to the
  same answer. The policy checks its size before it writes: the reader refuses a file
  over 1 MiB. A file that can't be read is replaced only when a choice is saved, and is
  then kept beside the new one as `scient-skills.json.unreadable-<id>`.

Files keep their execute bit (written `0700`, other files `0600`). `PLUGIN_DATA` is
`<stateDir>/scient-plugin-data/<name>/` (`<name>@<8 hex>` for a replacement or when a
folder of that name already exists on a fresh install), created at install and again before a server
starts if missing, kept across updates and removed with the plugin.
A stdio server becomes a local connector whose launch has the package's paths
made absolute, `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` expanded once in `args`,
`env` and `cwd`, `cwd` defaulting to the package root, and `PLUGIN_ROOT` and
`PLUGIN_DATA` in its environment. The generated connector treats these fields
literally. At launch the resolved working directory must stay under its selected
package or data root. Desktop supplies this same data directory to Scient Agent
for the package's hooks. A server whose program is not installed is still added; the
connector's `missingProgram` says what to install.

A hosted server's address counts as typed by the user, so `http` on this computer and
a private address work, with the address class pinned at install. Fixed headers are
stored with the connector and sent with every request, except those that belong to the
connection or that Scient or a sign-in sets. The spec calls them visible package data,
so they are not kept as secrets. A person's own request headers win over them and stay
through updates. A hosted server starts connected. Scient checks in the
background, and at the first 401 in a session, and offers sign-in if the server asks
for it. The install neither waits for that check nor fails on it. Two servers with one
address become one connector. A connector is one server's: if the person gave it
the address of another server in the package, an update makes it that server's, with
its sign-in and settings, and the first server gets its own. If a server disappears from the installed
`mcp.json`, the next startup withholds that connector and explains why on the
plugin page.

Each server is keyed by its normalized URL, or by `stdio:<name>:<sha256>` of its
definition. An update keeps a connector whose key is unchanged, with its
sign-in; this also carries a hosted connector across the move from a
`scient.plugin.json` bundle to an Agent Plugins package of the same id. A server
that moved, to another launch or address, or from one kind to the other, keeps its
connector by name: the id, on/off state, agents, projects, each project's choice of
account, plain headers and the name agents know stay. `followPlugin` gives it the new
place after the commit, in one write that reads the record as it is then, so a change
the person makes meanwhile counts. A sign-in, key or secret header was given for the
old address and is deleted, never sent to the new one. Until a connector is where the
installed version declares it, `PluginConnectorEligibility` withholds it, unless the
person gave it that address. `matchServers` does the matching: each connector and each
server once, live connectors before others, by address and then by name.

#### What the person chose

Every server of an installation has one connector id for good (`OwnedConnector`), also
while its connector is gone. What the person chose is in the connector store under that
id, in exactly one form: a live connector, a `removed` one that Undo can bring back, or
a `kept` one with no sign-in or key. `scient-plugins.json` holds no copy of a choice.

The registry only says which server each id is for. It commits its own record first and
`reconcile` then brings the connectors in line, at every change and every start:

- One that no installed plugin has now moves to `kept` (`releaseFromPlugin`). That one
  write of the connector store copies the record as it is at that moment. A change that
  was saved before it is in the copy, whatever the registry was doing, so no lock spans
  the two files.
- One that is back takes up what is kept under its id (`addFromPlugin`). Projects that
  chose it still do, because the id is the same.
- Only `forgetFromPlugin` deletes choices. It runs for a plugin that another maker's
  replaced after a confirmation, and for ids that no record names.
- While the connector store can't be read, no connector, choice or sign-in is cleaned
  up. The connectors are not delivered, a diagnostic says so, and their clean-up follows
  once it can be read. Folders that no installed plugin uses are still removed.

A connector's `enabled`, `availability` and `agents` are the person's; no step of a
plugin writes them. `suspended` is the plugin's: off, unverified, or without the server.
Both must allow it for a connector to be used. Records from before `suspended` have one
switch for both; the registry's `held`, or the plugin being off, tells them apart once,
in the write that adds `suspended`.

A server the person removed stays removed through updates and through Remove and adding
the plugin again. Installing the version they have once more asks for it back
(`pending.despite`).

Vault entries that a change drops are listed in that same write
(`credentialsToDelete`). One that can't be deleted stays listed and is tried again at
the next change and start.

An earlier version could note one connector for two servers. It stays with the server it
is at. A connector of that plugin that no server is known to own is `doubtful`: kept,
never delivered and named in a diagnostic, until the person removes it or the plugin.

`uninstalled` lists removed plugins with their maker, source and connector ids. The
oldest entries go first when the whole of `scient-plugins.json`, installed plugins
included, would pass 1 MiB, and their choices with them.

`PluginInstallation.sequences.test.ts` checks these rules after every step of generated
sequences of plugin changes, settings changes and failed writes. A failure prints the
shortest sequence that breaks a rule. Its header says how to run more of them.

There is no limit on the number of connectors. All of them share one saved state of
4 MiB; a server that no longer fits is left out with a note, and the rest of the
package installs.

### Earlier `scient.plugin.json` bundles

Scient still installs and updates `scient.plugins/v1alpha1` bundles. They use
`ScientPluginManifest.ts`, exact SemVer, `scient.skill.json` add-on origins and
hosted HTTPS connectors. Their records omit `format` and refer to
`<id>@<version>-<digest12>` copies. Their skills keep the earlier activation policy.

### Delivery by component

- Every agent, including Scient Agent, receives eligible skills and connectors
  through the existing skill and connector services. Enabled native skill names
  come from the workspace inventory when available. A plugin name alone never
  suppresses components. A native server matches the same server in the Scient copy
  when the agent's plugin row carries the same package identity (`agentPlugin`, read
  from the plugin's folder). Agents name it differently: Claude
  `plugin:<plugin>:<server>`, Scient Agent `<plugin>[@<market>]:<server>`, Codex the
  server's own name with the plugin in `pluginId`. An explicit
  workspace disable overrides a machine server attributed to that plugin.
  A retained hosted connector remembers its exact package server names so an
  older native copy can match it after a rename. The current package takes
  precedence when it reuses a name. Missing inventory cannot prove a duplicate.
- The registry publishes verified enabled packages to `AgentPluginRouting`.
  Only packages with hooks and a compatible version are sent to Scient Agent.
  Its runtime info must list `hooks` in `agentPlugins.components` and
  `SCIENT_AGENT_PLUGIN_DATA_DIRS` in `hostEnvironment`. The variable maps
  absolute package roots to absolute data directories. The mapping loads
  hooks only. Desktop never passes the package as `--plugin-dir`.
- Before reusing an idle owner, the adapter compares its launch snapshot with
  current roots, digests and data paths, including an initially empty set.
  Each comparison reads the agent's `agentPlugins` again. After a restart a
  session can start before the first check of the agent; the provider status
  cache restores `agentPlugins` with the version it was read from, and a session
  that started without it is replaced once the check reports hook support. The
  driver starts from the same saved status, so a first runtime-info read that fails
  keeps what that version reported, and working hooks are not taken away. Support
  is tied to a known version: saved or read while the version was unknown, it is
  neither restored nor remembered, because two unknown versions need not be one build.
  The existing replacement path waits for active and background work to finish.
  Independent native installations remain under the provider's control.
- Hook events are kept by format. A provider row's `hookEvents` are those in Claude
  Code's `hooks/hooks.json`; its `agentPlugin.hookEvents` are the package's root
  `hooks.json`. Only the second kind counts for Scient Agent. `agent-plugins` in the
  agent's `disabledProviders` turns them off there.
- **Hook support** reports capabilities. The composer warns about a possible
  change in hooks when the selected agent changes. Neither is a run log. The plugin page
  says that a server or background task can keep an old session, and its hooks, running.

### Add to Scient

A provider plugin with a local Agent Plugins package offers **Add to Scient**.
The install RPC resolves `{ instanceId, pluginId, cwd? }` through the provider's
listing and uses the same installer. Codex's listing rows carry no folder, so its
folder comes from `listPluginRoots` for the same instance, workspace and id. The
contents RPC reads `agentPlugin` for the page from that same folder, listed fresh
so a version upgraded outside Scient is the one compared
(`PluginContents.ts`), not from Codex's store, which answers for the machine and
finds no folder for a cached package without skills. When the store does not list
the plugin, as for one installed in a workspace only, the folder's contents are
shown. When Scient has the package already, the button is
**Update in Scient**, shown only if the agent's copy has a newer version. **Scient copy**
describes the installed copy's switch. An online entry without a folder cannot be copied.

### Helper sessions run without plugin hooks

Sessions Scient starts for itself (titles, commit messages, probes, sign-in,
plugin commands) must not run the person's hooks. Scient Agent helpers get the
host switch `SCIENT_AGENT_DISABLE_PLUGIN_HOOKS=1`, which builds that support it list
in runtime-info `hostEnvironment`; it is set without reading that list, since an
older build ignores it and the first probe runs before runtime info is read.
Conversations and live voice never get it. Claude helpers
already pass `disableAllHooks`, Codex helpers `features.hooks=false`. Antigravity
text generation keeps refusing to run while global hooks or MCP config exist
(`AntigravityConfig.ts`). Droid has no switch.

### Snapshot and lifecycle

- **Reading a folder.** The requested root is `lstat`ed and its device/inode is
  carried into the walk: its canonical path must name that same directory, and
  the requested path must still name it afterwards. Each directory must be a real
  directory whose `realpath` is its expected path and whose device/inode is
  unchanged before and after it is listed and after each of its files is read;
  each file is opened with `O_NOFOLLOW | O_NONBLOCK`, its descriptor must be the
  same singly linked regular inode that was listed, and it is read with a bounded
  loop. For Agent Plugins, Scient copies the contents of symbolic links that resolve
  inside the package. Links that leave the package, break or form a cycle are
  omitted with a note. The manifest must resolve inside the package. Earlier
  bundles reject all symbolic links. Both formats reject hard links, FIFOs
  and other special files. The scan skips `.git` and `.DS_Store` and stops on
  cancellation. Earlier bundles keep their data-only limits (2,000 entries, 1,000
  files, 16 levels, 5 MiB per file, 20 MiB in all).

  **Accepted residual window (concurrent writer).** Node has no `openat`, so
  these are pathname checks around each read, not race-free containment. A
  process that can rename directories inside the selected folder while Scient
  reads it can, after an intermediate directory's last check, replace that
  directory with a link to an outside directory, keep it replaced while one
  child is `lstat`ed, opened and read (the listed and opened inode then both
  belong to the same outside, singly linked file), and restore the original
  before the post-read directory check. Every check passes and the snapshot
  holds that outside file's bytes, which are then digested and installed like
  package bytes. The window is accepted because the path is chosen by the user on
  the server host and exploiting it needs a writer that already has rename access
  inside that directory while the install runs, plus read access to the outside
  file; installing from a directory nobody else can modify removes it. Closing it
  requires descriptor-relative traversal (`openat` with `O_NOFOLLOW` on every
  component) or an equivalent platform mechanism. A swapped root, a persistent
  directory or file swap, a swapped final component, a FIFO, a replaced file and
  a growing file are all rejected.

- **State.** Installed plugins are recorded in `<stateDir>/scient-plugins.json`
  (versioned, atomic write, unreadable entries preserved and written back; an
  unreadable file is never overwritten and pauses changes), including the
  connectors each plugin created. Every record is encoded with its schema before a
  write, so a record the next start could not read fails the change with
  `invalid-input` and nothing is saved. A record with a blank `publisher`, which a
  build before that check saved for a blank author name, loads as "Not stated".
  A connector the person removed stays in its plugin's record while the package
  has its server, so Undo can bring it back whatever happened to other plugins; the
  registry then gives it the installed version's folder and headers. An update or a
  repair does not add it again. Installing the version already there does, with its
  sign-in while Undo still could (`restoreFromPlugin`, which works while the plugin is
  off too). If Undo is refused for now, it stays the removed connector it was; only once
  nothing is left to bring back is a new one made. While the
  connector store is degraded (a `state-unreadable` or `connector-record-unreadable`
  diagnostic), changes to a plugin's own connectors fail with `state-unavailable`. Writing and reading share one 1 MiB
  budget: a change whose encoded state, preserved entries included, would
  exceed it fails with `limit-reached` and leaves the previous state in place,
  so every committed state is readable at the next start. An install sizes the
  complete candidate state (with the longest possible id for each connector it
  would create) before it copies files, creates connectors, or retires any. On
  restart each copy must still verify (a package by its `plugin.json`, an earlier
  bundle by every file), otherwise it is listed with a diagnostic and contributes
  nothing.
- **Built-in plugins** describe existing Scient features (Sources, Documents,
  Compute, Browser and devices, Pull requests). Their pages link to settings.
  `BuiltInPluginContents.ts` lists the tools available to agents, including
  optional toolkits where configured, and names the built-in skills. Existing
  settings control each feature. Skills keep their own Settings → Skills page.
  The `scient` name and `scient.` prefix are reserved.
- **Lifecycle.** Every change is serialized and, once past read-only
  validation, runs uninterruptibly to completion. Reinstalling keeps the
  connectors of servers the package still has.
  `commit` checks whose each connector is: an id belongs to one installation, which had
  it before or made it in this change. An address or name is never proof, so
  `addFromPlugin` always makes a new connector.
  New connectors are added before commit. Dropped ones lose their grant at
  commit and reconciliation removes them afterwards. That removal, and the one a
  failed install makes of what it added, is the plugin's (`removedBy: "plugin"`):
  nothing is kept for Undo, neither a `removed` entry nor a local connector's
  history record, since Undo could only bring back a connector the plugin no longer
  owns. Removing the plugin keeps none either. A server Scient cannot add
  becomes a diagnostic and the rest installs. If a step fails, added connectors
  are rolled back and the new folder is removed; a connector the plugin already had
  is left as it was. Revoking (disabling a
  plugin, or reinstalling a disabled one) happens before the record commits;
  granting happens only after it: enabling a plugin, or repairing an unverified
  copy, resumes its connectors once the verified record is durably
  committed, and a failure there leaves them suspended with a diagnostic. If turning a
  plugin off fails, what it had already suspended resumes. Removal commits the record change before deleting connectors and
  `PLUGIN_DATA`; the package's folder goes at the next start.
- **Grant-time eligibility.** After every commit the registry publishes to
  `PluginConnectorEligibility` the exact connector ids owned by enabled,
  verified plugins whose installed copy still has the server. The connector runtime consults it for every plugin-sourced
  connector in `resolveDelivery` (skipped as "disabled"), `isGranted`,
  `forward`, and `update` (enabling an ineligible one fails with `unsupported`).
  Until the registry has published, and while `scient-plugins.json` is
  unreadable, every plugin-sourced connector is denied. The service only reads
  a `Ref`, sits below both the runtime and the registry, and takes no lock, so
  revocation never depends on a successful connector or state write.
- **Reconciliation.** At startup and before every change, plugin-sourced
  connectors are converged on the committed records: connectors no record owns
  (left by a crash or a failed rollback) are removed; connectors of a disabled
  or unverified plugin are disabled; while the state file is unreadable,
  ownership is unknown and plugin connectors are disabled rather than removed.
  An unreadable record that shows whose it is makes only that plugin's connectors,
  folders and data unknown, and cleanup goes on for the others. It shows that when
  its id is a plugin id, its `directory` and `dataDirectory` carry that id, and the
  connectors it lists are that plugin's. Any other unreadable record pauses cleanup
  for all, and so does a readable one whose folders carry another id: a damaged id
  must not give up the record's own copy, data and connectors.
  Staging folders, unreferenced copies (of packages only at startup)
  and the `PLUGIN_DATA` of plugins no longer installed are deleted. Cleanup that cannot
  finish is reported as a diagnostic and retried on the next change; the
  connector stays denied meanwhile by grant-time eligibility.
  Remove and Replace are done once their record is saved: a failure while clearing the
  old plugin's folders or connectors is such a diagnostic, never an error. What is
  left to clear (`retired`) is saved with that record, so it is retried after a restart
  too, and even while an unreadable record pauses the rest, since its owner is known.
  Entries of connectors the person had removed are cleared and retried the same way.
- **What runs.** Scient never executes package content itself. A stdio server
  runs only as the local connector it became, under the local connector rules,
  and hooks run only inside agents that load the package.

## Discover: curated catalog and MCP Registry

**Curated catalog.** `apps/server/src/scient/extensions/discover/curatedCatalog.ts`
lists remote MCP servers chosen for a research-focused audience, each with an
https Streamable HTTP URL, a display name, a plain tagline (≤ 60 characters),
a short description, categories (`most-used`, then `papers`, `biology`,
`code`, `ai-ml`, `data`, `cloud`, `files`, `communication`, `projects`,
`figures`, `chemistry`, `social-science`, in that home-page order),
a website, the MCP Registry entry when
the registry publishes that exact remote, and a bundled icon. Every
URL is verified live before it is added (a POST `initialize` answered 200 with
an initialize result, 401 with `WWW-Authenticate`, or 401 from a server that takes an API
key); the verification date is recorded in the file. Servers are never invented, and a category
with no verified entry has no section. A curated server that is not in the registry is
named `scient.curated/<id>` with the verification date as its version; clients
install it by URL.

`extensions.discover.catalog` returns the non-empty categories in that order,
each with up to 6 preview entries (entries whose first category other than `most-used` is
the section come first, then the rest, in catalog order) and its `total`.
`extensions.discover.search` takes a required `scope`, so local results never
wait on the network:

- `curated` returns every entry of the complete curated catalog (previews or
  not, registry-listed or not) whose name, tagline and description contain every
  query term, in catalog order; with a `category`, that category's entries in
  section order. It is answered in memory without touching the registry and has
  no cursor. An empty query returns the whole catalog (or category).
- `registry` returns every MCP Registry result. A result that is a curated
  server's alias (by registry name or canonical remote URL) is returned as that
  curated entry, exactly as `curated` returns it (same `name`, title, tagline,
  categories, icon and `installedConnectorId`), at most once per page. The two
  lists can therefore overlap, and clients merging them (global search)
  deduplicate by `name`. Cursor paging and failures are the registry's: an
  unreachable registry fails this query and only this one. `registry` with a
  `category` is `invalid-input`.

`extensions.discover.entry` (`{ name }`) returns
one entry: from the complete curated catalog first, otherwise the registry's
latest active version of that exact
name (`/v0.1/servers/<name>/versions/latest`), otherwise `not-found`. Names
starting `scient.curated/` never reach the registry.
`installedConnectorId` is resolved live on every call, by registry name or by
canonical connector URL (parsed, trailing path slash ignored).

**Categories across versions.** `ExtensionCategory` is a closed list, so a new category would
break the Discover catalog for clients built before it. Each Discover request (catalog, search,
entry) and each agent store search carries `knownCategories`, the categories the client decodes.
The server (`discover/clientCategories.ts`) names and filters by only those: an entry in a newer
category is listed under the categories it had before that category existed (`ai-ml` under `code`
and `data`, `cloud` under `code`), a category page lists every entry that names it that way, and
a newer section is left out. A request without the field comes from a client that predates it
and is answered with `EXTENSION_CATEGORIES_BEFORE_KNOWN_CATEGORIES`. In the other direction, a
newer client opens a category outside that list only once the machine's catalog has a section
for it, since an older server rejects a category it does not know. Adding a category means
adding its earlier categories in `clientCategories.ts`. `physics-math` and `earth` are retired:
their entries moved to `data`, `papers`, `biology` and `code`, and no server lists them any more
(`ListedExtensionCategory`). They stay in `ExtensionCategory` and in the before-list so a newer
client still decodes an older server's catalog, and an older server's sections for them still show.
The web's category copy (`extensionCategoryCopy.ts`) keeps every title and description an older
server sends, so renaming a section adds its new words without removing the old.

**Icons.** Clients never load remote images. Registry icons are not fetched at runtime;
Codex store logos use the bounded server-side path above. Every curated server ships with a bundled logo:
`apps/server/src/scient/extensions/discover/curatedIcons.json` maps each
catalog `id` to the vendor's official logo or app icon (a PNG of at most
256 px, usually 128 px, or an SVG), inlined as a `data:` URI. It is imported as
JSON, so the logos are part of the server bundle that the desktop app ships.
The logos were fetched once from official sources (the vendor's GitHub
organization avatar, apple-touch-icon or site icon) and checked by eye. A test
requires every curated entry to have its icon and the map to have no other
entry. Each icon must satisfy the shared `ExtensionIconDataUri` contract schema
(`data:image/(png|jpeg|webp|svg+xml);base64,` followed by base64, at most
90,000 characters), decode to at most 64 KiB, and contain bytes that match
their media type. Curated entries therefore always carry `iconUrl`, and
responses never wait on icons. Uncurated registry entries get none (the client
draws a letter tile). The logos only identify the third-party services they
belong to (nominative use).
To add or replace a logo, change `curatedIcons.json` under the same `id`.
A connector whose canonical URL is a curated server carries that server's icon
as `ConnectorSummary.iconUrl`, and adding a curated URL (from Discover or typed
by hand) keeps the curated name and description unless the client sends its
own `displayName` and `description`.

**MCP Registry.** Server-side client for
`https://registry.modelcontextprotocol.io/v0.1/servers` (search, cursor
pagination, `version=latest`, at most 100 per page), cached 10 minutes per
query, cursor and limit, with a 10-second deadline per attempt, two retries for
transport failures, timeouts, 429 and 5xx, and a 4 MiB response cap. Entries
are filtered to `status: active` and normalized into `DiscoverEntry`: `remotes`
lists the `streamable-http` remotes served over https, decided after URL
variables are substituted (fixed `value` first, then `default`), plus
unresolved templates whose scheme is not a literal non-https one; a remote
`requiresInput` when it has a required header or an unresolved URL variable;
`installable` = at least one such remote without required input, or else a
`localPackage`: the first npm or PyPI stdio package whose arguments all have fixed
values or defaults, with its declared environment variables, or a `localBundle`: an
`mcpb` package with an https address and `fileSha256`. Runtime arguments are allowed
only when Scient applies them already (`-y`/`--yes` for npx, passed once). A bundle is
added through the `registry-bundle` target: downloaded under the connector egress rules (public
https only, each redirect checked, 200 MB at most), kept only if
its SHA-256 matches, then unpacked like a picked `.mcpb`. Otherwise `unsupportedReason`
says why, from the first package when there is one: Docker (OCI), a registry Scient
doesn't run (NuGet, Cargo), another transport, runner options it doesn't pass, or a
required argument without a value; else required configuration, non-https endpoints,
or another remote transport (for example legacy SSE). The entry's page offers "Make
with an agent" for entries that can't be added.

## Secrets integration

[Scient Accounts](./scient-accounts.md) provides the encrypted vault and Settings →
Accounts. Extensions owns connector records and consumes `ConnectorCredentialStore`
for owned credentials and OAuth. Bound API-key accounts use the narrow
`AccountsService.resolveBound(ref, { connectorId, origin })` and
`listBindable({ origin })` port. The saved connector record is the user's binding
approval; Accounts validates the ref and account on every request, reads its current
token as `Redacted`, enforces site matching and both Off switches, and records use.
Ask is approved by the binding, so agent calls never prompt. Connector project
availability governs this explicit delegation. Missing or ineligible accounts become
`needs-credential`, with no fallback. Disconnect never deletes a bound account.

The credential-store port keeps the owned-credential operations:

```ts
type SecretOwner = { type: "user" } | { type: "connector"; connectorId: string };
type SecretKind = "oauth-connection" | "bearer" | "header" | "basic";

put(owner, kind, material: Uint8Array, opts: { label: string }): Effect<VaultSecretRef>
readOwned(ref, owner): Effect<Option<{ material; version }>>   // connector-owned (OAuth, entered keys)
replace(ref, material, expectedVersion): Effect<number, SecretVersionConflict> // compare-and-swap
remove(ref): Effect<void>
recordUse({ scope, target: "<connector>/<tool>", decision, outcome?, correlationId }): Effect<void> // non-blocking
```

- `VaultSecretRef` lives in `packages/contracts/src/scient/secrets.ts` (owned by
  Accounts). It is distinct from the one-use `SecretRef` of `request_secret`.
- Connector-owned entries carry a label and appear in Settings → Accounts & secrets as
  managed connectors; they are removed only by disconnecting.
- Header-style connectors either own an entered key or bind an API-key account.
  Only the user's settings action can create a binding. The connector's saved URL
  supplies the origin checked against the account's sites on every request.
- `recordUse` receives the server-derived `McpInvocationScope`, never
  request-supplied ids, and carries no arguments, headers or bodies.
- Connector availability is checked against the project per session, so delegated
  children in the same project inherit bindings; writes keep the provider's own
  per-call approval.
- Both features express where a grant applies with the same `GrantScope`
  (`{ type: "all-projects" } | { type: "projects"; projectIds }`, defined in
  `packages/contracts/src/scient/secrets.ts`): a connector's `availability`
  and a secret's grant scope mean the same thing and are edited the same way.
- Accounts encrypts owned envelopes under `connector-<uuid>.bin`, migrating legacy
  plaintext envelopes when read. Bound credentials store only the validated
  `account:<accountId>:token` ref. The add dialog offers matching API-key accounts
  only when the environment's Accounts snapshot is available.
- A future egress proxy must never intercept a Scient server origin.

## Release requirements

- A real tool call through a connector from Claude and Codex sessions, before
  and after switching providers in one thread.
- Concurrent calls during token refresh share one refresh; expired and revoked
  sign-in mark `needs-auth`. Losing access during a hosted call ends the relay
  and blocks the next call.
- Corrupt `scient-extensions.json` is preserved and never overwritten.
- Native server name collision is skipped and reported.
- An agent without HTTP MCP support receives a stdio bridge or a recorded skip.
- Remote environment: sign-in started from a desktop connected over SSH or
  Tailscale completes against the server callback.
- Vendor tokens never appear in provider config, environment, logs, or
  transcripts; the agent-facing credential is only the existing session token.
- The product-analytics gateway accepts the `extensions` settings section
  before this ships: its event contract is regenerated from the wire contract
  and deployed as described in [product analytics](./scient-product-analytics.md);
  otherwise batches that mention the section are rejected.

## Hosted accounts and project access

An explicit `accountLabel` creates a separate hosted connection at the same
canonical address. It has its own server name, credentials and proxy route.
A plain duplicate add is rejected. An existing GitHub connection can still be
reconnected from Source Control. A project-only add cannot repoint it.

`projectId` limits a new connection from its first write. With a label it also
chooses the new account for that project. A separate `projectChoice` update
sets or clears that choice. Other connections to the same address are excluded
even while the chosen account is disabled, signed out or removed. Saving a move
retains both paths in the choice. A failed project lookup skips connector
delivery. A projectless chat can still use all-project connections.

State with labels or choices uses format 4. Older builds refuse to load it.
Agents see the exact connector name, account label and project access in
`scient_connector_list`. The add tool takes the project from the calling chat.
When two accounts match a display name, the agent must use an exact name.

### Antigravity imports

Personal skill discovery checks both CLI skill folders. The skill card opens
the usual inspection step for an installed skill with a known path. Settings
also reads the CLI’s `~/.gemini/config/mcp_config.json`. Explicit folder import
accepts local commands in `mcp_config.json`, with `.mcp.json` taking precedence.
No Antigravity OAuth session or plugin hooks are imported.

### Connector skills experiment

From `apps/server`, run `node scripts/connector-skills-pilot.ts --url <public-mcp-url>`
to inspect a public listing, or use `--fixture-dir <folder>` for local fixtures.
The developer command sends no credentials. It checks listed files against
their manifests and never runs the skill. It is separate from app startup and
agent skill discovery.

## Open decisions

- **Agent Plugins in Scient's layer**: `sse` servers are not carried as
  connectors. Plugin UI is not supported. Local registry packages and MCP Bundles run as
  [local connectors](#local-connectors). Not yet: OCI and remote `.mcpb` registry
  packages, `.mcpb` signature checks, opening a `.mcpb` from the file manager, and
  Accounts bindings for local keys.
- **Writing provider-native config** (export a connector into
  `~/.codex/config.toml` for use outside Scient): not built; the proxy covers
  every in-Scient session. Revisit only for standalone CLI use.
- **CIMD**: requires deploying the client metadata document on `scientfactory.com`.
- **Other agents**: inventory still depends on each provider exposing a verified
  owner interface. Codex, Claude, and Scient Agent have the paths above.

GitHub's hosted MCP server has no dynamic client registration, so its connector
borrows Source Control's GitHub credential (`source-control` auth) instead of
connector OAuth. The GitHub driver's `credential` capability returns Source
Control's effective credential in Source Control's order (saved token, Scient
for GitHub app sign-in, `GH_TOKEN`, `gh`) with the login `GET /user` reports for
that token; the record stores only that login. A pinned login gets its own
credential or none, never another account's: none sets `needs-credential`. The
token goes only to `https://api.githubcopilot.com/mcp/` and paths below it,
checked on add and on every request; a 401 hands that token back to its own
source and replays once with a different one. Credential errors carry no source
text. Listings and session starts follow Source Control at most once a minute:
GitHub is added when nothing points at that server and
`githubFromSourceControlDeclined` (set when the user removes GitHub, cleared
when they add it) is unset, and Source Control connectors move between
`connected` and `needs-credential` without touching enablement or availability.

Scient for GitHub (client ID `Iv23lieBEtqTwH75xtnk`, device flow, no secret) is
the default app sign-in on every server; the `github_app_client_id` entry of
`T3CODE_FEATURE_FLAGS` replaces it with another app. Device sign-in from the add dialog shows
the code and opens `github.com/login/device` in Scient's browser. A token remains
available. Only user-added URLs expose custom OAuth client settings.

## Plugin key detection

Plugin contents can carry `requiredKeys`, a bounded list of variable or declared
sensitive-setting names detected from contained manifests. It never contains
values. Only installed local contents can establish this list; an unavailable
local root leaves it unknown. Installed plugin pages use Scient-owned account bindings and authoritative
eligibility for their Keys rows and Needs a key status. Native provider adapters
generate suppression policies; supported HTTP-header servers are served through
the existing connector proxy. Provider behavior remains unverified live, and
stdio key delivery is unsupported. The
[plugin-key implementation record](scient-plugin-keys.md) documents provider
capabilities, security boundaries and the remaining delivery work.

Settings → Accounts & secrets also displays connected Claude account connectors and
accessible Codex apps as read-only rows linking to that agent's Extensions page.
Installing a plugin or offering a sign-in does not create an Accounts row.

### Native plugin key delivery

Scient keeps key bindings separately from plugin-owned files. Keys rows reuse
Accounts' API-key picker and add dialog. The proxy resolves the current bound
account with the plugin-key consumer and original origin/project on each request;
no account key appears in the provider's environment or MCP config. Detected
key-bearing plugins receive provider-specific native-server suppression policies.
Supported HTTP-header servers use the original native name at the adapter and
Scient's existing connector proxy behind it. Stdio remains withheld. Claude and
Codex configuration is unit-tested but unverified live; Scient Agent has no
verified override and displays its unavailable message. See the
[implementation and qualification record](scient-plugin-keys.md).
