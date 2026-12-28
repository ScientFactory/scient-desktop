# Scient getting started

Scient's first-run onboarding is a short, skippable route-level flow. It is a presentation and
navigation layer over existing product capabilities, not a second provider, project, account, or
compute system.

## Product contract

Getting Started has one card, **Choose an AI**. It reuses the provider registry,
readiness projection, permissions and setup controls. On first run, a ready provider
or existing work takes the user straight to Home. If sign-in finishes while the card
is open, **Continue** finishes setup. **Skip** dismisses it. Both return to the normal
workspace, which owns draft creation and the empty state. Setup never sends a message.

**Settings → General → Getting started** reopens the connection card without resetting
providers or projects.

On the local Mac desktop, **Set up access** opens the same optional review as
**Accounts & secrets → Password managers**. Opening Getting Started alone doesn’t
read the vault or import browser data. Skipping the review returns to the card.
Only an explicit selection opens the browser importer; the owner still chooses
profiles and approves any macOS prompts.

Only **Settings → General → Your work** opens the optional work, field and role questions.
Setup never reads or writes these answers. Older `preferences` and `start` records
remain readable. Provider readiness determines whether to show Connect.

The hosted static environment-connection flow remains authoritative and runs before this gate. The
getting-started flow begins only after the primary environment, entity shell, session permission,
and server config are ready.

Local clients bypass T3's additional first-run gate and route `/welcome` to Scient's manual
getting-started page. Hosted clients retain upstream's connection wizard. An unset upstream
`onboardingCompletedAt` flag must not restart a dismissed or completed Scient setup.

## Optional project import

Home and Settings use `ScientProjectImportAction`, which lazily mounts the upstream
`ProjectImportStep` only after an explicit click. Opening Home does not scan history. The Add Project menu is unchanged.

The import step is extracted from T3's wizard, not reimplemented: it uses the same scanner,
project-creation commands, session importer, bounded reads, deduplication, and partial-failure
retry behavior. T3's hosted wizard uses that same component. Scient's wrapper supplies the
selected machine, existing operate permission, modal dismissal, and normal project navigation.
During an import the modal cannot be dismissed; losing permission unmounts the importer and
prevents it from starting further work. An in-flight command may already have completed on the
server. Existing project and history state remains authoritative.

No provider is installed, signed in, or enabled by this import wrapper.

The [user guide](../user/welcome-wizard.md) describes history bounds and omitted content.

## State and authority

Only presentation state and optional preferences are new:

- `scient:getting-started:v1` stores `unseen`, `in-progress`, `dismissed`, or `completed`, the last
  step, and timestamps.
- `scient:personalization:v1` stores work kinds, fields, roles and optional custom answers on the current
  device.

Provider readiness, installation, authentication, model discovery, authorization, projects, and
threads are always derived from their existing canonical services. The onboarding state never
claims those capabilities are ready.

The local profile is deliberately small and versioned. A future synchronized profile can migrate
these values behind the storage hook without changing the flow components or treating browser
storage as account authority.

## Extension boundary

Future personalization may add optional profile fields or consume the saved preferences, but it
should not lengthen the default first run unless evidence shows a clear benefit. Setup must remain skippable.

Compute installation is intentionally absent. It should enter only after a real managed-compute
capability exists, with its own truthful size, platform, cancellation, verification, and recovery
states. A placeholder download step would create a false product promise.

## Upstream boundary

Scient presentation lives under `apps/web/src/scient/onboarding`. Narrow mounts cover the empty
chat route, General settings, generated route tree, local first-run bypass, and the direct
`/welcome` redirect. Shared import presentation remains under `components/onboarding`, with
T3's existing backend and client commands.
[`scient-onboarding-seams.json`](../../scient-onboarding-seams.json) records those boundaries. Run:

```bash
pnpm onboarding:seams:check -- --base HEAD
```

before handoff to audit the working diff and verify that owned paths do not exist in official T3
upstream.
