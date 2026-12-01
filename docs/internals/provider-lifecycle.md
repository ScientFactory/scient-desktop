# Provider lifecycle architecture

> Canonical maintainer reference for Scient-assisted provider installation and account connection.
> For user-facing behavior, see [Providers in Scient](../user/providers.md). For provider session and
> turn architecture, see [Provider architecture](./scient-providers.md).

Scient extends the existing T3 provider system with optional assisted installation, maintenance, and
account connection. The extension is capability-driven: providers advertise only the operations they
can perform safely on the current server, runtime source, account configuration, and platform.

This document describes the current architecture. The
[capability audit](./provider-lifecycle-capability-audit.md) records evidence, provider differences,
and unresolved questions. The
[unification proposal](./provider-lifecycle-unification-proposal.md) is the implementation plan that
led here; it is not a second source of current behavior.

## First principles

1. **Share mechanics, not provider policy.** Download, verification, operation ownership, and shared
   presentation structure belong in common infrastructure. Authentication protocols, environment
   policy, package contents, and capability decisions remain provider-owned.
2. **The server and provider are authoritative.** The renderer never invents runtime actions, login
   methods, code fields, browser ownership, logout, account metadata, or platform support.
3. **Lifecycle facts are independent.** Enablement, runtime source, authentication, entitlement,
   readiness, update state, and transient operations must not collapse into one `connected` flag.
4. **Assistance must remove work.** Use the fastest safe path. Add a confirmation only for a real
   choice or a runtime mutation the user should understand.
5. **Managed operations are recoverable.** Failed or cancelled replacement work keeps the previous
   usable runtime and never mutates a custom or system installation.
6. **Remote clients describe the server.** Runtime paths, platform support, credentials, and managed
   storage belong to the machine running the Scient server, not necessarily the device displaying the
   UI.

## Composer setup presentation

The model picker keeps assisted setup in normal flow, independently of the virtualized model
list's measured height. Empty catalogs must still expose installation, sign-in, progress and
recovery. The same setup eligibility controls the body, provider rail and keyboard navigation;
conversation locks remain authoritative. Authentication and active connection operations are
checked independently of cached ready status. Hidden models and search/favorites filters do not
establish missing installation or authentication.

When setup completes, the model list mounts and subscribes to its own current measurement.
Provider-specific views and server-advertised actions remain the owners of the next step.
Scient Agent's composer model connection dialog reuses its Model accounts view alongside Custom
models. Agents without advertised account support retain their existing model connection path.
Opening the picker or dialog does not start installation or authentication. Setup portals retain
the composer floating-layer identity, and their forms do not submit the surrounding composer. While a model
connection dialog is open, its picker card stays mounted but hidden and inert. Only the owned
dialog accepts scrolling; background scrolling and picker shortcuts remain blocked. Provider
rechecks and newly ready catalogs retain that dialog and its operation-scoped draft until it
closes. Nested model editors return keyboard focus to their opener or the retained connection dialog. Closing
the connection dialog returns to the current setup or catalog without cancelling sign-in. Environment
and instance changes reset local dialog state instead of carrying a draft to another runtime.

## Ownership boundaries

| Owner                                     | Responsibilities                                                                                                                                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing T3 provider host                 | Provider instances, enablement settings, adapters, sessions, model discovery, turn routing, external update discovery and commands, and the canonical `ServerProvider` snapshot.                                                                                       |
| Shared Scient lifecycle                   | Operation supervision, cancellation and teardown, same-provider coordination, qualified runtime planning, download and filesystem safety, atomic activation, transient snapshot overlays, shared Settings/composer routing, and generic capability presentation.       |
| Provider lifecycle adapter                | Available login methods, browser ownership, URL validation, code behavior, login environment, credential verification, logout support, package-completeness policy, managed-runtime eligibility, system-to-managed qualification, and provider-specific error wording. |
| Official provider tool or account service | Passwords, tokens, credential persistence, refresh, expiry, revocation, account creation, subscriptions, billing, hosted authorization pages, and provider service availability.                                                                                       |

Scient does not add a second provider registry, model catalog, session router, credential store, or
account system. A driver that omits the optional lifecycle capabilities keeps the inherited T3 setup
and maintenance behavior.

Conversation execution is native orchestration V2. `ProviderInstanceRegistry` owns the configured
instance; `ProviderAdapterRegistryV2` reads its `orchestrationAdapter` dynamically. Live scopes,
idle release, MCP credentials and instance shutdown belong to `ProviderSessionManagerV2`;
`ProviderTurnStartService`, `ProviderTurnControlService` and the effect worker execute turns.
Discovery, account flows, installation, and external maintenance stay on the existing provider
host and Scient lifecycle managers. Lifecycle changes must close/reconcile the exact V2 instance
sessions, not construct a second V1 adapter or call the retired `ProviderService`/session reaper.
See [production composition](../../apps/server/src/orchestration-v2/runtimeLayer.ts).

Before opening or reusing a session, `ProviderTurnStartService` takes a scoped pending-start
reservation through
[`StartupSessionHold`](../../apps/server/src/orchestration-v2/scient-provider/StartupSessionHold.ts).
The manager checks that separate count inside idle retirement's atomic reservation step; turn
completion cannot consume it. When the last start releases a declined idle timer, re-arm claims
and installs only the same runtime and idle generation. Replacement or later activity owns its
own timer. Explicit Stop, detach, logout and shutdown remain able to release the session.
This protects startup from idle retirement; it is not provider acceptance or physical-release proof.

Logical retirement is separate from physical release. The manager's
[`SessionRetirement`](../../apps/server/src/orchestration-v2/scient-provider/SessionRetirement.ts)
retains the physical-close join even if its observation times out; revoking MCP credentials does
not prove the process exited. Factory-local
[`NativeSessionShutdown`](../../apps/server/src/provider/NativeSessionShutdown.ts) caches a failed
close and keeps new-session admission closed for that lifetime. Retry behavior belongs to each
close owner; neither path establishes a universal process-tree or attachment-reader release guarantee.

Official Antigravity ACP implements these same optional lifecycle capabilities
through T3's auth controller and paired-executable installer. It does not also
run the generic managed-runtime engine: its executable/harness validation and
process leases already belong to T3's installer. A narrow bridge adds Scient's
qualified update catalog, repair/remove planning, supervision, and compact UI.
Legacy `agy` remains a separate compatibility path for existing conversations,
explicit legacy executables, and hosts without an official ACP artifact. See
[the provider architecture](./scient-providers.md#antigravity-ownership-and-protocol) for these boundaries.

Its explicit auth controller owns one five-minute deadline, including helper
preparation, native startup, link capture, and verification. The bridge waits
for a browser link or terminal auth state without a separate startup cutoff;
closing the attempt scope cancels the owned flow. Pre-browser errors expose
only fixed, allowlisted runtime-resolution, helper-preparation, runtime-startup,
or link-capture messages; unknown causes remain generic. A failed current attempt
records its authorization phase, known error type, and available numeric exit or
allowlisted system error code. For a failed ACP request it also records an
allowlist of facts and no text of the agent's own: the method, the JSON-RPC code,
the message only when it is a standard JSON-RPC message, and the kind of failure
`data.details` describes. The known shape "failed to create workspace folder …:
mkdir …" is recorded as `workspace_folder_create_failed` with the folder's last
segment when it is one of the profile's own folders and the OS error as
EEXIST, ENOENT, EACCES, EPERM or ENOTDIR; anything else is `unrecognized` with its
length. These are attributes of a warning event in the server trace, so they follow
the user's trace exporter configuration like every other trace event; Settings >
Diagnostics lists only the event's fixed message. Credentials and OAuth URLs are not retained, and logging does not
determine the attempt's outcome. When
Google accepted the sign-in but `session/new` failed, the failed operation carries
`failedAfterSignIn` and the UI says the sign-in finished but Antigravity could not
start; the manager sets the same flag when it cannot verify an account the provider
reported as signed in. The lifecycle handoff accepts the same 16,384-character authorization URL bound
as native provider auth without truncating the link.

The agent reads skills under its private `GEMINI_HOME`, and creates
`config/skills` and `antigravity-cli/skills` there on `session/new`; a link to a
missing directory makes every session fail. Profile preparation therefore links
those directories to `~/.gemini` only when the target exists, removes a dangling
link otherwise, and replaces an empty directory the agent created once the target
appears; a directory with content is never touched
(`scient/skills/antigravityUserSkillLinks.ts`). The browser-helper preflight runs
once per server process for each combination of helper executable and the
`NODE_OPTIONS` and `ELECTRON_RUN_AS_NODE` values it launches with (held only as
a digest), and a timeout no longer waits for
the helper's teardown (`scient/providerLifecycle/antigravityBrowserHelperPreflight.ts`).
Verification cleanup also removes SQLite sidecars left without their database,
which a failed `session/new` leaves behind.

Starting Antigravity unpacks the agent first and can take up to a minute. Its
connection actions name a starting message, which the manager publishes with the
`starting` operation, and the setup card and Settings row say it is starting
rather than claiming a browser is open. Scient does not pre-start the agent.

## Opening sign-in pages

The window that starts a sign-in opens its page once, whatever setup view is
mounted when the page becomes available. The code lives in
`apps/web/src/scient/providerConnection/`: `providerSignInFlow.ts` runs the flow,
`providerSignInRequests.ts` holds the request ids, `providerSignInOpenings.ts`
records each opening and reports failures, `providerSignInPage.ts` opens a URL,
and `useProviderSignInBrowser.ts` is the setup views' hook.

1. **Request id.** Before a start, the window records a random id in session
   storage and sends it as `signInRequestId`. The connection manager stamps it on
   every state of the operation it creates.
2. **Claim.** Whenever the start reply or a streamed provider snapshot shows an
   operation stamped with a held id, waiting on a `primary` URL, the window sends
   `claimProviderSignInPage`, one claim per operation at a time. Replies and
   snapshots count alike; the client keeps no view of which operation is current.
3. **Grant.** Under the operation's transition lock, the manager grants once per
   operation, only while it is the current operation, waits on that page and
   carries that id. The grant returns the page's URL, which the window opens if it
   still holds the id. Windows sharing a copied session, a reload after a grant, a
   repeated report, and an operation replaced or cancelled before the claim are
   denied; clients without the id never ask.
4. **Release.** An id is released by the claim's answer, by a reply or snapshot
   showing its operation ended, by a rejected start, by the user opening the page
   by hand, or 15 minutes after it was made. It is never released because a
   snapshot does not show its operation yet. An unknown answer keeps it for the
   next report.

`ProviderSignInPageCoordinator`, mounted once in the root route, registers the
claim command and then watches the provider snapshots of each environment in
which the window holds an id. A second start from the same window joins the
in-flight command and releases its own id; one from another client is rejected,
because a server runs one connection operation per instance. A cancel the server
processes after the grant opens nothing if the snapshot showing it arrives first;
otherwise the page opens, as if the user cancelled just after it opened. A window
that dies between the grant and the opening, or a full quit, leaves the card's
open action. Other clients' setup views offer to open the page and never say it is
open. Against a server that does not stamp ids, the reply alone identifies a new
operation.

Once the manager has published an accepted operation, the rest of its startup runs
in a manager-owned fiber. The start request waits for it, but a reload or
disconnect only detaches the request; cancel, the provider's own failure or
deadline, and manager teardown end the startup.

The desktop app opens pages through the system browser. In a browser tab, a page
opened long after the click is usually blocked as a popup, so Scient opens
`about:blank` without `noopener` to see that, cuts the opener link, and follows a
`noreferrer` link inside the new window, so the sign-in page receives no referrer.
If that navigation fails, the blank window is closed. A failed or blocked opening
shows in a mounted setup view of the instance, or else as a notification; both
offer to open the page, which a blocking browser allows because it is the user's
own click. Providers that open their own browser publish `manual_fallback` URLs,
which open only on request. Scient Agent's account sign-ins use the same flow. The
generic connection dialog, for providers without assisted setup, keeps its own
opening because no sign-in method uses it.

The Settings and onboarding row starts sign-in directly when the provider has
exactly one method that only needs a page Scient opens (`codex_browser`,
`cursor_browser`, `antigravity_google`); a choice of methods, a device code, a
pairing or configured credentials open the setup card. So does a started flow that
waits on something other than that page, and any one-click start for an
environment whose server is not known to be on this device: the provider's browser
return goes to `127.0.0.1` on the browser's device, so the card's field for pasting
the return URL must be visible. Only the desktop app's own backends count as on
this device; a browser tab on localhost may be reaching a remote server through a
tunnel.

## Independent lifecycle state

The UI derives a provider's next action from several independent facts:

| Dimension       | Examples                                                                      | Authority                                                                                   |
| --------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Enablement      | enabled, disabled                                                             | Provider settings and the canonical provider instance.                                      |
| Runtime source  | custom, system, Scient-managed, registry, missing, unknown                    | Provider runtime resolution on the server.                                                  |
| Runtime support | fully assisted, external runtime supported, manual/advanced only, unsupported | App-owned artifact policy, qualified catalog availability, host mode, and target.           |
| Authentication  | not required, unauthenticated, authenticated, unknown                         | Provider-specific passive probe.                                                            |
| Entitlement     | subscription or billing mode, usable models, no eligible models               | Provider-reported account and model state.                                                  |
| Readiness       | ready, attention, unavailable, probing                                        | Canonical provider snapshot after runtime, account, and model reconciliation.               |
| Maintenance     | external update advisory, managed install/update/repair/remove                | Existing T3 updater for external sources; qualified lifecycle actions for a managed source. |
| Operation       | starting, waiting, verifying, downloading, testing, activating, terminal      | Process-scoped connection or runtime manager.                                               |

Consequences:

- disabling a provider does not uninstall it or sign it out;
- installing a runtime does not authenticate an account;
- authentication does not prove a paid subscription or usable model;
- removing Scient's managed runtime does not sign out the provider;
- signing out does not remove any runtime; and
- a broken managed runtime is a repair state, not a sign-in state.

An enabled provider begins with a process-local `probePending` placeholder. Until the first probe
publishes authoritative facts, lifecycle surfaces show a passive loading state instead of guessing
whether to offer Install, Sign in, or Manage.

## Provider settings presentation

The provider list shows identity, version and update indicators, and enablement. Account state and
errors appear in the selected provider's detail pane rather than repeating in the list.

Provider settings and onboarding share the same header actions. An enabled missing runtime with
advertised install capability shows Install; an enabled installed runtime needing authentication
with an advertised login method shows Sign in, which starts sign-in directly or opens the setup
card as described in [Opening sign-in pages](#opening-sign-in-pages). Both retain an icon-only
Manage entry. Active runtime,
sign-in, and external update operations show a compact progress control alongside icon-only Manage,
including a download percentage only while downloading with a known total. Progress comes from the
server's operation state and remains visible when the lifecycle dialog closes. Clicking progress or
Manage opens that existing dialog without starting another operation. Idle states, including disabled
providers, show a labeled Manage button; updates, repairs, and enablement remain available there
according to the server's advertised capabilities. Version update indicators stay visible in the
provider list.

The `cursor` driver is presented as Grok Build, and `grok` as Grok CLI (legacy). Their driver and
instance IDs, credentials, settings and native session references keep the original names. The
`cursor` runtime is an optional CLI beside the bundled SDK, so a missing one never reads as "Not
installed". A `grok` chat moves to Grok Build only through the V2 provider switch: a new SDK session
with a portable handoff, while the CLI's native session stays on its own provider thread for a
return. Scient never starts xAI's account unification, which is permanent and cancels the old plans.

Scient does not manage Grok 2, the unified terminal tool. Grok Build does not need it. Its MCP
sign-ins are stored in `~/.grok/mcp_credentials.json`, while `@cursor/sdk` 1.5.3 reads
`mcp-auth.json` in Cursor's project folder and never mentions that file. Its installer also takes
over `grok`, `agent` and `~/.grok/config.toml`. It is published in a separate feed
(`x.ai/cli/unified`). The legacy catalog reads `x.ai/cli/stable` and rejects any version that is not
1.x, because Grok 2 has not been qualified with the ACP driver. Reconsider if the SDK reads Grok 2's
sign-ins.

On Windows, `@cursor/sdk` has no file sandbox: its support check returns false there even though
the package includes `cursorsandbox.exe`, which only proxies network access. The adapter refuses any
policy that needs a sandbox before it opens the SDK, and reports the refused modes through
`runtimeModeLimitsForCwd`. Never put this limit in `supportedRuntimeModes`: `RuntimePolicy` would
replace Auto-accept edits with Supervised, which is unsandboxed on Windows. There is no
`@cursor/sdk-win32-arm64` package.

Grok Build's account actions adapt the instance's SDK authentication controller to this shared
connection lifecycle. The connection attempt owns SDK cancellation through its scope, including
startup before a browser URL arrives. The SDK retains credential storage, verification, and
session cleanup; the shared manager does not invoke the retained Cursor CLI for sign-in.

Configuration fields use compact secondary typography. Repetitive binary-path explanations are
omitted; other field guidance remains available through keyboard-accessible information controls,
including the account-isolation explanation for a shadow home. Authentication prompts avoid
repeating command-line instructions when a supported sign-in action is available. Failed operations
and compatibility problems retain their diagnostic details. A failed setup keeps its reason behind a
small information button beside the status (settings and getting started); hovering or clicking it
opens a card. Unknown error messages stay hidden there because they can carry paths or secrets; only
a system error code such as `EEXIST` is added.

Provider authorization pages open through the system browser in the native desktop client.
Web clients request a separate authorization popup, including when hosted inside Scient's preview
browser, so signing in cannot replace onboarding or provider settings. The popup does not retain
an opener; completion is observed through the canonical server provider snapshot.

## Capability contract

Muse retains the upstream MSP driver behind one optional host runtime-composition
hook. Scient owns its private runtime, native account adapter, maintenance policy
and lifecycle presentation. Status, MSP sessions, discovery, background
generation and account commands use the same selected executable and instance
environment; no second credential store or model catalog is introduced.

Muse's current CLI has no supported passive account-status interface. Its shared
auth state explicitly sets `accountVerified: false`: native credential-save
completion is not a `Signed in` label, model availability, or entitlement proof.
It settles back to idle rather than `succeeded`, so older clients that do not
understand the added flag also cannot infer a signed-in account.
Settings, onboarding and mobile preserve that distinction and still offer
Sign out, without inventing a verified account. Credential
bindings conservatively cover all native host-login instances, even when their
homes differ; explicit environment-key instances keep separate billing ownership.
After the shared auth flow stops routed sessions, a native account write takes
a provider-wide lifecycle lease and closes the instance's native sessions before
invoking Muse. Muse sessions and background generation are admitted only while
no account or runtime change holds that lease. Background processes also belong
to their configured instance's lifetime, so retirement awaits their teardown.
Failed native shutdown retains the lease and blocks further admission rather
than permitting runtime/account mutation.

The additive lifecycle contract is defined in
[`providerLifecycle.ts`](../../packages/contracts/src/providerLifecycle.ts). A materialized provider
instance may expose two optional seams through
[`ScientProviderInstanceSeams.ts`](../../apps/server/src/provider/ScientProviderInstanceSeams.ts):

- `connectionActions` starts and cancels official provider account flows and disconnects when the
  provider can truthfully do so;
- `managedRuntimeActions` reports runtime source and support, plans qualified mutations, and executes
  advertised install, update, repair, or remove actions.

The canonical provider snapshot carries the resulting capabilities:

- `connection.methods` is the complete list of login methods available for that instance;
- `connection.canDisconnect` controls whether Sign out is visible;
- `connection.operation` describes only the current or most recent transient connection operation;
- `connection.runtime.source` and `supportTier` describe the active runtime and support boundary;
- `connection.runtime.actions` is the complete list of permitted managed actions;
- `connection.runtime.operation` describes transient runtime work; and
- optional diagnostics provide display-only recovery coordinates and never contain credentials.

Fields are additive for rolling client/server compatibility. The renderer may hide an unknown
capability, but must not reconstruct it from a provider name or from unrelated state.

Shared process helpers may provide bounded terminal capture, ANSI and OSC 8 sanitization, URL
extraction, and mechanical environment filtering. The provider adapter still owns the complete
environment allowlist, accepted URL hosts and paths, browser-opening behavior, and code protocol.
Those values are security and compatibility policy, so they are never widened through a shared
default set. An unterminated OSC payload remains hidden through the end of retained output; the
scanner never guesses that a newline ended terminal metadata and exposes a URL from inside it.

## User action semantics

| Action             | Exact meaning                                                                                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enable             | Changes only the provider's enabled setting. It does not install, sign in, or open a browser.                                                                                                                                                                        |
| Install            | One explicit click runs preflight, then adds and selects a qualified app-private runtime through verification, smoke testing, and atomic activation.                                                                                                                 |
| Use Scient-managed | Runs the same qualified install path while a healthy default system runtime remains active, whichever release is newer; the explicit action selects the latest qualified release without a version confirmation. The system installation is not removed or modified. |
| Update             | One explicit click runs preflight, then replaces an active Scient-managed runtime with a strictly newer qualified stable release through the safe replacement path.                                                                                                  |
| Repair             | Refreshes the qualified catalog and installs/restores its latest release, even at the current version. A compatible newer installed receipt is the offline floor.                                                                                                    |
| Remove             | After confirmation, deletes only Scient's app-private runtime. It preserves provider credentials, custom paths, and system installations, then re-probes the provider.                                                                                               |
| Sign in            | Starts one official provider-owned account flow. Providers with a supported verifier report verified state; native-only completion explicitly remains unverified.                                                                                                    |
| Submit code        | Sends a bounded transient code only to the matching live provider operation when that operation explicitly advertises support. It is not persisted.                                                                                                                  |
| Cancel             | Requests cancellation of the exact live operation. Final connection verification and committed runtime finalization finish authoritatively instead of being relabeled cancelled.                                                                                     |
| Sign out           | Delegates credential revocation to the provider. For a native-only provider it removes locally saved credentials; Scient does not claim remote revocation. Every runtime is preserved.                                                                               |

Account creation and subscription purchase remain on the provider's official page. Scient can explain
that eligible access is missing, but it does not create a parallel signup or billing flow.

## Managed runtime selection and safety

### Source selection

The generic source order is:

1. an explicit custom binary path;
2. an explicitly selected Scient-managed runtime;
3. a healthy default system runtime;
4. a legacy managed runtime when no healthy system runtime exists; then
5. missing or unknown.

Codex keeps a bespoke capability-health resolver because its complete package and app-server
companion requirements differ from a simple version probe. Claude, Antigravity, Grok, Droid,
Cursor and Muse use the shared resolver while retaining provider-specific package and environment policy.

ACP Registry agents use their recorded installation rather than this generic source order.
`AcpRegistryManagedRuntimeActions` reports verified app-owned binary, npm and uvx installations
as `registry`, with their installer, location and version. Registry packages pin the registry's
exact top-level version; transitive dependencies may vary. An explicit executable override is
`custom` and remains external. Registry actions offer install or remove when supported, rather
than the qualified catalog's generic update/repair policy.

Removing a registry installation requires other configured instances using it to be removed first.
Removal preserves credentials and external tools; passive status refresh does not reinstall
removed files. Unverified installations report `unknown` without mutation, and older binary
caches may lack installer metadata. See [ACP Registry agents](../user/providers-acp.md).

Managed state schema v2 writes the selected managed version and explicit selection in one atomic
state update. Legacy state did not record selection, so an upgrade never silently takes over a
healthy system runtime. A failed or cancelled install cannot write the managed selection.

### System-to-managed handoff

The presence of an app-approved artifact policy does not automatically permit **Use
Scient-managed**. A provider must explicitly qualify and advertise that transition. The action is
available only for a healthy default system source, a writable local desktop host, and a fully
assisted qualified target. Custom paths always remain authoritative.

The first blue **Use Scient-managed** action authorizes installing and selecting Scient's current
qualified release. No additional version confirmation is required, whether that release is older,
equal, newer, or the system version is unknown. Settings, the Manage dialog, onboarding, and inline
account setup use this policy. `ProviderRuntimeSection` keeps a prepared confirmation only for
Remove; `AssistedProviderSetupHost` passes its lifecycle controller directly to the shared setup.

The health probe keeps the system runtime's own version (`--version` output, or the Codex
app-server's). `managedRuntimeSwitchPlan` carries `systemVersion`, `olderThanSystem`, and a message
that names the releases as diagnostics. Those comparisons are not an acceptance gate.
`acceptOlderThanSystem` remains an optional start-input field for rolling compatibility with older
clients; current servers ignore it. `ProviderRuntimeManager.start` still validates the action,
instance, and exact catalog revision before reserving execution.

The system runtime can be upgraded, installed, or removed outside Scient after an instance was
built. Planning and starting a download that puts a managed copy in use probes an enabled instance's
system runtime again. Changes to the switch metadata or catalog invalidate the revision:
`runtime_plan_stale` installs nothing. The shared runtime section and lifecycle controller refresh
and retry a download once using the current plan, under the original explicit action. If it changes
again, they report failure. Remove does not automatically retry a changed plan. A disabled instance
is never probed (`configuredRuntimeProbeAllowed`, Cursor); its system version stays unknown without
preventing the explicit managed action.

Repair and Update of a legacy copy that was never selected record the managed selection too. Their
plans retain system-switch metadata (`replacesUnselected` in `prepareAction`), and available actions
start directly. A selected copy is the runtime in use; maintaining it replaces nothing and is not
compared with the system runtime. The catalog revision still binds execution to the exact artifact
the action installs. Codex retains its provider-owned maintenance rule for a private copy that
failed its capability check while PATH Codex stands in: Repair and Update are withheld, and refused
with both versions, when the release they would install is older than PATH Codex. A broken private
Codex newer than PATH Codex can still be repaired even when the catalog is older than both. Install
(**Use Scient-managed**) remains available to explicitly select the qualified release.

The probe uses the environment of the instance the action starts on, while managed selection is one
state per provider (`<baseDir>/provider-runtimes/<provider>`).
`ProviderRuntimeManager.refreshRuntimeInstances` reloads every default-runtime instance of the
driver after activation, including instances whose environments resolve different system binaries.
Custom binary paths are unaffected.

During the handoff, the system runtime remains active until the private copy has downloaded, passed
verification and package-completeness checks, passed its smoke test, and activated. Success reloads
every default-runtime instance of that provider; explicit custom-path instances stay unchanged.
Removing the managed copy re-probes and returns to the healthy system source. Credentials are neither
copied nor migrated because both sources use the provider's established account environment.

The [capability audit](./provider-lifecycle-capability-audit.md#phase-4b-runtime-source-qualification)
records each provider's qualification and evidence level. These rows remain code-confirmed until the
corresponding real-app and platform scenarios are recorded.

### Release catalog and promotion

The app ships both provider packaging policy and a last-known-good release catalog. A process-scoped
catalog service may fetch a newer qualified catalog from the generated
`automation/managed-runtime-catalog-v1` branch when provider update checks are enabled. It starts an
immediate non-blocking refresh, revalidates successful results at most hourly using HTTP ETags, and
retries a failed fetch after five minutes. The first permitted refresh in each process fetches the
complete catalog; ETags remain in memory because an older app may have filtered entries out of its
disk cache. Re-enabling update checks also triggers a refresh. Memory
and an atomic disk cache keep provider status available while offline. An explicit Install, Update,
or Repair click may wait for the same TTL-gated refresh. The Settings **Refresh providers** action
bypasses those automatic success/retry windows while still honoring the update-check setting, request
deadline, ETag validation, and atomic cache. It reconciles newly available actions before returning
the refreshed provider snapshot. A managed update notice opens the exact environment and provider in
Settings; it never runs an external package-manager command. The client then starts the operation with
the preflight plan's exact catalog revision; no second confirmation or technical plan screen is needed.
Opening Manage, selecting a provider, and enabling one never implicitly start installation.

When a qualified provider entry changes, Scient recomputes only that provider's volatile managed
runtime summary. It does not reload the provider, interrupt sessions, change authentication, select a
runtime, or start an update. This makes the existing **Update** action visible without requiring an app
restart while preserving any concurrent user-started runtime operation.

The remote catalog can change only immutable release facts: version, artifact name, URL, digest,
size, and bounded qualified same-date Cursor predecessor identities (`supersedes`). It cannot add a provider or target, widen an allowed host, escape a provider-owned URL path
family, change the checksum algorithm, alter archive or extraction policy, choose executable paths,
change smoke commands or environments, or raise a support tier. Missing providers, unsupported
targets, contract drift, malformed data, provider-channel downgrades, and same-version repacks fail
closed. A newer app-bundled catalog also outranks an older disk cache. An authoritative catalog commit
may withdraw a previously cached candidate down to this app's bundled floor; it never downgrades an
already active runtime.

Catalog decoding isolates provider entries: a malformed or incompatible sibling falls back locally
without discarding a healthy family's update. Cursor hashes have no numeric order. Its shared
comparator uses qualified same-date predecessor identities through refresh, cache restore, Update
eligibility and install receipts. Known older same-date entries cannot replace cached successors.
Repair keeps a pinned installed receipt when same-date order is unknown, including legacy receipts.
The app's smoke check requires the native Cursor version to match the selected immutable release.

An installer-policy change advances only the affected provider's contract revision. Older app builds
reject releases requiring a newer revision while retaining their compatible installed runtime; a
Scient app update is required before those releases can be offered safely.

The scheduled promotion workflow checks each official stable channel independently every two hours.
A provider failure cannot block discovery or promotion for another provider. A changed provider is
promoted only after every app-approved target has complete immutable metadata and the candidate has
passed native download, checksum, package, smoke, activation, and removal qualification on the hosted
macOS Apple-silicon, macOS Intel, Linux x64, and Windows x64 runners. Qualified providers publish one
at a time to the generated catalog branch through a least-privilege release app and a normal
fast-forward push. Publication re-reads the latest catalog and merges only the provider that just
passed, so concurrent successful runs cannot overwrite one another.

The generated branch is a data-publication surface: routine automation changes only the catalog
file, and publication is intentionally independent of unrelated monorepo checks. No force-push,
catalog pull request, or Scient desktop release is required for an ordinary provider release.
Discovery ambiguity, incomplete metadata, failed qualification, publication races, downgrades, and
same-version repacks fail closed and preserve the last published catalog. The operational owner and
recovery procedure are documented in the
[managed provider runtime update runbook](../operations/managed-provider-runtime-updates.md).

Promotion never installs anything on a user's computer. It only makes the existing **Update** action
available. Only the user's explicit action starts the mutation after server preflight; the previous runtime remains
active until local verification and activation succeed.

### Download and activation boundary

[`packages/scient-provider-runtime`](../../packages/scient-provider-runtime/) owns the shared runtime
engine and provider policy manifests. Those manifests—not prose documentation—are authoritative for
allowed hosts and URL path families, targets, checksum algorithms, archive and extraction behavior,
package contents, executable paths, smoke tests, environments, and support tiers. The qualified
catalog is authoritative for the selected release's version, artifact name, URL, digest, and size.

An install, update, or repair:

1. creates a unique private staging directory;
2. downloads with size, total-time, idle-time, redirect-host, and cancellation bounds, retrying
   failures that are usually temporary (see below);
3. verifies the exact qualified digest;
4. extracts in process while rejecting traversal, links, duplicates, excessive files, and excessive
   expanded data, or stages the qualified raw executable;
5. validates provider-specific required package contents;
6. runs the provider's bounded smoke test with an explicit environment; and
7. activates the verified directory atomically and cleans staging.

Every managed download, provider or Compute, gives a failure that is usually temporary four more
tries over about a minute: HTTP 408, 429 and 5xx other than 501, a failed or dropped connection, a stall, or a body
shorter than the catalog size. Waits are about 2, 5, 15 and 30 seconds with jitter, or the server's
`Retry-After` up to a minute, and each retry starts again from the catalog URL because redirect
targets expire. Cancellation, the total-time bound, size and host refusals, other 4xx, certificate
errors and local disk errors stay final. While waiting, the operation reports `retrying` and the UI
says Retrying; the final message says what failed in plain words. This exists because release hosts
have outages: on 2026-11-09 GitHub returned 504 to anonymous release downloads for hours.

A family can also name Scient's own copy of its releases (`mirrorUrlPrefix`; Scient Agent's is
`downloads.scientfactory.com/scient-agent/v<version>/`, on Cloudflare R2). That copy is tried first
and the official release second. Any problem with one copy, including a missing file, a wrong size
or a digest mismatch, moves straight to the other without waiting. Each copy has its own time limit,
so a slow copy cannot use up the other's; only both failing ends the
download, and the message names both. The catalog still names only the official release, so older
apps are unaffected. The release workflow uploads the copy, publication of a new catalog entry
requires every copy to match its digest (`scripts/check-managed-runtime-mirror.ts --full`), and every
scheduled catalog scan checks that the published release's copies are present at their sizes.

Routine status refresh never deletes staging because a serialized mutation may still own it.
Abandoned staging is reconciled when the next mutation acquires ownership. Cross-process mutation locks are reclaimed when their owner is gone or when the OS process start identity proves that its PID was reused. An overdue heartbeat alone does not revoke ownership: a suspended process can resume. If an older lock has no start identity or the OS identity cannot be read, a live PID remains busy until that process exits. Scient has no automatic override for that case; with every Scient instance closed, deleting the provider's `mutation.lock` under its runtime root clears it. A newly qualified artifact
does not invalidate the currently activated healthy copy; replacement happens only after successful
activation.

Managed runtime mutation is local-desktop-only. Remote and read-only clients may inspect truthful
server state but cannot mutate the host runtime. Unsupported targets fail closed without a guessed
binary or command.

### Managed target coverage

The following table is **code-confirmed policy and catalog coverage**, not complete packaged-app
qualification. Current release coordinates live in the qualified catalog; supported targets and
execution policy live in the provider manifests.

| Provider                 | macOS                   | Windows            | Linux                          | Known exclusion                                                                                      |
| ------------------------ | ----------------------- | ------------------ | ------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Codex                    | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64 static artifacts | Other operating systems and architectures.                                                           |
| Claude                   | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc and musl  | Other operating systems and architectures.                                                           |
| Antigravity (ACP)        | Apple silicon           | ARM64 and x64      | ARM64 and x64, glibc           | Intel macOS; musl Linux.                                                                             |
| Antigravity (legacy agy) | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux.                                                                                          |
| Grok                     | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux.                                                                                          |
| Droid                    | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux.                                                                                          |
| Cursor                   | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux.                                                                                          |
| OpenCode                 | No managed catalog      | No managed catalog | No managed catalog             | Scient-managed lifecycle is not advertised.                                                          |
| Pi                       | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux.                                                                                          |
| Scient Agent             | Apple silicon and Intel | ARM64 and x64      | ARM64 and x64, glibc           | Musl Linux. Until its first release is published and qualified, nothing is offered for installation. |

A release may advertise a row as platform-qualified only after its exact packaged install,
cancellation, smoke test, authentication, repair, update, interruption, removal, and recovery paths
have passed on that target. Passing on one row does not qualify another.

## Operation ownership, concurrency, and recovery

[`ProviderConnectionManager`](../../apps/server/src/scient/providerLifecycle/ProviderConnectionManager.ts)
and
[`ProviderRuntimeManager`](../../apps/server/src/scient/providerLifecycle/ProviderRuntimeManager.ts)
are process-scoped services shared by every WebSocket client. Closing a dialog or disconnecting one
client therefore does not duplicate or orphan an operation.

A managed runtime change starts in a manager-owned fiber from the first step, including planning,
which can take tens of seconds on a loaded Windows machine. A reload or disconnect only detaches the
start request; cancel and manager teardown still end it. Its first runtime-state read gives up after
two minutes. Background startup is tracked before it reserves the lifecycle, so a foreground runtime
change can interrupt it even while that read is blocked. Cleanup releases only its own reservation.

Requested installs, updates and repairs retain their reviewed plan and a stable request identity
across transient failures and process restarts. While waiting, the runtime snapshot exposes scheduled
recovery separately from a running operation. Settings shows the next retry time and **Cancel retry**;
cancel clears the durable request, including during background startup. Agent cancellation first
saves the same stop/skip policy used for an active change: install stops automatic installs, update
skips that release, and repair does both. No synthetic running operation is created for a pending
request. A failed policy or request write reports an error and retains the request for a later try.
Success, removal, disabling
the instance, or a superseding choice also clears it. Recovery rechecks the enabled instance, runtime
identity and exact reviewed plan before running. It never provisions a new third-party runtime on
its own; Scient Agent retains its existing automatic provisioning policy. Automatic setup defers
while a requested recovery owns the runtime, across all instances sharing that runtime. Only the
exact recovery request can use that reservation of intent; it still revalidates the reviewed plan.

Recovery waits a jittered five minutes, thirty minutes, then two hours after failures, followed by a
four-hour cooldown. A server's Retry-After delay, capped at four hours of remaining time, can extend
the next wait: recovery uses the later of its jittered backoff and that remaining delay. A foreground change
takes priority over uncommitted background work; yielding preserves the reviewed request and partial
download for a later try. The request store publishes mutations only after an atomic durable write.
If settlement cannot persist, the manager still finishes operation cleanup and keeps the previous
request and retry deadline. A failed recovery write ends that pass, and the next pass can try again.
An unreadable or malformed recovery journal does not block server startup. Managed-runtime
changes and recovery fail closed while that store is unavailable, preserving the file;
repair its permissions/content and restart to re-enable them. Startup pruning errors are
contained without discarding intent. Automatic Agent admission rechecks the current durable
stop/skip policy after planning, including across instances sharing one runtime.

One lifecycle coordinator serializes connection, managed runtime mutation, and inherited provider
maintenance for the same instance. Shared runtime mutation also takes a driver-wide reservation
because several provider instances may use one executable. Different providers can proceed
independently. Independent account sign-ins may overlap only where they do not conflict with runtime
mutation.

Every operation has an identity and cleanup owner. Duplicate starts and stale qualified plans are
rejected. Explicit cancellation, request interruption during startup, normal completion, and server
teardown converge on the same idempotent cleanup path. The exported production layers register that
teardown path as a finalizer, so closing the service scope interrupts active work and releases each
reservation exactly once even when a provider ignores cancellation.

Connection completion keeps its transition claim through the bounded final account probe because
that probe decides whether the operation really connected. A cancel arriving during that verification
waits and cannot overwrite a truthful connected or failed result. Runtime work remains
user-cancellable until the provider-owned action returns successfully. That return is the durable
commit boundary: strict reload and reconciliation still run to determine the terminal state, but a
late user cancellation cannot claim that the previous runtime was preserved. Server teardown may
still interrupt this finalization because it is process cleanup, not a user-facing rollback claim.

Lifecycle decisions use strict provider refreshes: sign-in preflight, final account verification,
post-disconnect verification, and post-mutation runtime reload fail when fresh provider state cannot
be obtained. They publish a truthful verification failure rather than accepting cached state as new
evidence. Ordinary background and client-requested refreshes remain cache-preserving so a transient
probe failure does not empty an otherwise healthy Settings or composer view.

A passive account probe is not always proof that a credential still works remotely. When a live
provider request returns a narrowly classified terminal authentication failure, its adapter emits an
authoritative reauthentication signal and retires that failed session after settling the turn. The
registry then keeps a process-local authentication-failure overlay that ordinary passive probes
cannot erase. Canonical runtime failures take precedence while the executable is unavailable; the
remembered authentication failure becomes visible again once the runtime is operational. The overlay
is excluded from the status cache, remains visible throughout fresh account verification, and is
cleared only after that verification succeeds for the same observed failure, instance removal, or
process restart. This recovery path
does not send a model prompt merely to test credentials, does not match generic HTTP errors, and does
not delete provider-owned credentials.

Operation summaries are transient overlays on the canonical provider snapshot. They publish
immediately, survive an overlapping authoritative refresh, are excluded from the persistent provider
status cache, and are pruned when the instance disappears. A terminal operation result cannot be
overwritten by an older cache write that finishes later. After a process restart, Scient derives truth
from the provider and managed filesystem rather than restoring a stale wizard or operation.

Progress is semantic and coalesced. The client does not receive raw provider output or every download
chunk, and it shows a percentage only when the server supplies meaningful byte totals.

## Settings and composer

Settings and the composer use one explicit
[`AssistedProviderSetupHost`](../../apps/web/src/scient/providerConnection/AssistedProviderSetupHost.tsx)
for Codex, Claude, Antigravity, Grok, Droid, Cursor, and Pi. The host owns only shared routing and
presentation rules; provider views retain their real authentication and recovery flows.

- **Settings** is the complete management surface. It can show runtime source, diagnostics, managed
  maintenance, system-to-managed handoff, account actions, and recovery.
- Settings Install and managed Update run the existing plan/start command directly from the click,
  without opening a dialog. The same button shows concise server-derived progress and remains
  clickable for details. Percentages represent download bytes only and disappear after download.
  A failed runtime operation opens recovery controls. Eligible requested changes also show their
  scheduled retry and **Cancel retry**. Preflight/start errors retain the existing toast. Sign-in and
  external updater flows retain their existing behavior.
- **Composer** is the fastest safe setup path. An unavailable selected provider can show Enable,
  Install, or Sign in in place of its model list. Full maintenance remains in Manage.
- A disabled provider opens one shared disabled state. A permitted Enable action keeps the surface
  open and waits for the refreshed snapshot, but never auto-installs or starts authentication.
- Managed repair and removal remain reachable while a provider is disabled when advertised.
- When setup finishes, the composer returns to T3's existing model list and selection state. Scient
  does not maintain a second picker or model selection.
- Diagnostics and raw server paths stay behind a low-prominence disclosure and out of the fast
  composer path.

Provider dispatch is intentionally explicit and exhaustive. With eleven built-in drivers, one
switch is easier to audit than a dynamic registry and prevents a new provider from silently
inheriting unsupported lifecycle behavior.

## Provider-specific capabilities

Managed availability is conditional on host mode, app-approved policy, target, and a qualified
catalog release. The table documents
policy and protocol differences, not universal platform qualification.

| Provider                 | Assisted account flow and verification                                                                                                                                                                                                                           | Sign out                                                                                                                                     | Runtime and update policy                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex                    | Structured app-server browser or device-code login. The device code is copied from Scient to the provider page, never pasted back into Scient. Account state is verified through Codex's account API and a fresh process.                                        | Available only for Codex-owned interactive authentication. Hidden for API-key or workload-controlled configurations.                         | Custom, system, and Scient-managed sources. Bespoke package-health selection. External sources retain T3's package-aware updater; managed sources use qualified actions.                                                                                                                                                                                                                                                          |
| Claude                   | Claude subscription or Anthropic Console through `claude auth login`. Claude normally opens the browser; a validated fallback URL can reopen it. A returned code is accepted only while the live process supports it. Verification uses Claude's account status. | Available for Claude-owned credentials and hidden for API-key, Bedrock, Vertex, Foundry, or custom-endpoint ownership.                       | Custom, system, and Scient-managed sources. External sources retain package-aware and qualified native update behavior; managed sources use qualified actions.                                                                                                                                                                                                                                                                    |
| Antigravity (ACP)        | T3's official ACP auth controller: selected Google/Gemini Enterprise OAuth or configured API-key/Agent Platform credentials. Remote OAuth accepts the matching full callback URL; credential methods never open a browser.                                       | Official native logout clears the private instance profile; thread/session files and legacy credentials remain.                              | T3's paired installer with Scient lifecycle actions and a separately qualified ACP catalog. System/custom paths remain external. No credential or cursor conversion.                                                                                                                                                                                                                                                              |
| Antigravity (legacy agy) | Google subscription flow through the official interactive client. Browser completion or a returned code may be supported by the live operation. Verification requires a successful account-owned model inventory.                                                | Uses provider logout and verification, with a bounded provider-owned local credential cleanup fallback when the official command is blocked. | Custom, system, and Scient-managed sources. Ambient API-key/custom-endpoint variables are excluded from this subscription integration. External updates are manual; managed updates use the qualified catalog.                                                                                                                                                                                                                    |
| Grok                     | ACP browser login or explicit device code. A pasted code appears only when the exact live ACP operation advertises it. Passive probes never start authentication.                                                                                                | Available for Grok-owned account credentials; it never claims to remove an environment-provided API key.                                     | Custom, system, and Scient-managed sources. External updates remain manual pending installation-source qualification.                                                                                                                                                                                                                                                                                                             |
| Droid                    | ACP device pairing only when the initialized peer advertises it and an external Factory API key is not controlling authentication. Droid may open a browser without giving Scient a URL.                                                                         | Visible only when the exact ACP peer advertises logout; there is no terminal-automation fallback.                                            | Custom, system, and Scient-managed sources. Recognized package and standard native installs support user-requested updates; unknown sources remain manual. Native discovery uses Factory’s LATEST channel.                                                                                                                                                                                                                        |
| Cursor                   | Bundled SDK browser login, with an instance-owned credential and a fresh account/model check; configured credentials override browser auth.                                                                                                                      | Stops instance sessions and forgets the saved credential; revocation belongs to the Cursor API-key dashboard.                                | CLI management is separate from V2 SDK execution. Explicit external CLI targets retain native update; private CLI copies retain qualified install/update/repair/removal. The default SDK is manual-only for maintenance and needs no CLI installation.                                                                                                                                                                            |
| ACP Registry             | Uses the configured agent's advertised authentication methods; installation does not prove account readiness.                                                                                                                                                    | No universal sign-out is advertised; capabilities belong to the agent.                                                                       | Verified app-owned installations report `registry`; supported actions are install/remove. Shared-instance removal guards and recorded installation identity protect ownership; executable overrides remain external. No generic managed update/repair is advertised.                                                                                                                                                              |
| OpenCode                 | No single assisted account flow. OpenCode manages credentials for multiple unrelated upstream providers.                                                                                                                                                         | No universal sign-out is advertised.                                                                                                         | System, custom, or remote runtime use. No Scient-managed lifecycle or system-to-managed handoff is currently advertised; inherited updater behavior remains authoritative.                                                                                                                                                                                                                                                        |
| Pi                       | API-key and custom-endpoint setup through Custom models; subscription login remains Pi-native. Discovery does not prove authentication or quota.                                                                                                                 | No universal sign-out is advertised.                                                                                                         | Custom, system, and Scient-managed sources. Qualified private install, repair, update and removal; recognized current Pi package installs support user-requested updates. Legacy and unknown installations remain manual.                                                                                                                                                                                                         |
| Oh My Pi                 | No assisted account flow. Model sign-in stays in the user's Oh My Pi home; API-key and custom endpoints come through Custom models. Discovery reads version, models, and commands in an isolated probe and never calls login.                                    | No sign-out is advertised.                                                                                                                   | Custom, system, and Scient-managed sources. Qualified private install, repair, update and removal on macOS arm64/x64, Linux glibc arm64/x64 and Windows arm64/x64 through the shared pipeline; every catalog release and every activation passes an RPC-v2 handshake and state probe. System installations are manual only: a version advisory from the installing channel with a copyable `omp update`, which Scient never runs. |

The detailed evidence and unresolved questions for these rows live in the
[capability audit](./provider-lifecycle-capability-audit.md), not in provider-name branches in shared
code.

## Evidence and qualification

Use precise evidence labels:

- **Code-confirmed:** implemented in the inspected contract, server, provider adapter, renderer, and
  focused tests.
- **Provider-documented:** described by current official provider documentation, without proving
  Scient integration.
- **Live-qualified:** exercised in a named isolated or packaged Scient app with runtime source,
  account state, platform, and scenario recorded.
- **Platform-qualified:** the complete packaged lifecycle passed on the exact operating-system and
  architecture row being advertised.
- **Open:** requires more evidence before it becomes supported behavior or planned work.

Source inspection and unit tests can establish structure, declared capability, rollback invariants,
and fail-closed behavior. They do not prove a hosted login page, credential propagation,
subscription entitlement, provider service availability, native package execution, or another
platform. Never promote code-confirmed system-to-managed rows or manifest target coverage to live or
platform qualification without recording the matching scenario.

The [capability audit](./provider-lifecycle-capability-audit.md) is the evidence ledger. It should
record only scenarios actually exercised and must leave untested providers, states, and platforms
explicitly unqualified. Actionable gaps belong in the owning issue or project, not as permanent
promises in canonical architecture prose.

## Adding or changing lifecycle support

1. Confirm the provider's current official protocol, CLI behavior, package shape, and account model.
2. Decide independently whether it needs connection actions, managed runtime actions, both, or
   neither. Do not pursue button-for-button parity.
3. Keep complete environment allowlists, URL policy, browser ownership, code semantics, verification,
   logout, and package-completeness rules in the provider adapter.
4. Reuse the existing managers, coordinator, runtime engine, snapshot overlay, and setup host. Do not
   create another registry, wizard state machine, updater, or credential store.
5. Advertise only capabilities proved for the exact instance, source, host mode, and target. Unknown
   or rolling-version capabilities fail closed.
6. Add provider-specific tests plus shared contract coverage where the invariant is genuinely common.
7. Exercise Settings and composer, disabled and enabled states, system/custom/managed sources,
   cancellation, restart recovery, sign-in/out, and remote/read-only behavior where applicable.
8. Record evidence and the concrete reason for every intentional difference in the capability audit.
9. Update this canonical document when ownership or semantics change; update provider user docs when
   a user-visible path changes.

## T3 upstream boundary

Most lifecycle implementation lives under `apps/server/src/scient`, `apps/web/src/scient`, and
`packages/scient-provider-runtime`. The intentional inherited seams are narrow: optional driver
actions, additive contracts and RPCs, transient registry overlays, one reservation around T3's
maintenance runner, server composition, and small Settings/composer entry points.

The canonical provider host remains authoritative for instances, discovery, enablement, external
update commands, and surrounding UI. V2 adapters and `ProviderSessionManager` own live process
and conversation execution; lifecycle operations coordinate with those same owners. Upstream refreshes
should preserve the narrow Scient seams and reconcile their surrounding context instead of moving
the lifecycle into a parallel host architecture.
