# Managed policy

A managed policy lets an administrator configure Scient for every user on a machine. It sets
defaults and locks for settings, and limits such as the broadest permission mode or which
providers may run. The Scient server on the machine enforces it for every app that connects:
the desktop app or a browser.

## Roll out a policy

1. Write the policy as JSON, starting from the [example](#write-a-policy).
2. Run `scient policy check policy.json`. It prints what the policy will do, or what is wrong with it.
3. Deploy the policy to each machine with your device management tool, in
   [one of the supported places](#where-the-policy-goes).
4. Restart Scient on the machine. The server reads the policy only when it starts.
5. Run `scient policy show` on the machine to
   [check what the server loaded](#check-what-the-server-loaded).

The desktop app includes the `scient` command; see [The `scient` command](./install.md#use-scient-from-a-terminal).

## Write a policy

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "supportUrl": "https://it.example.com/scient",
  "settings": {
    "defaultRuntimeMode": { "value": "approval-required", "locked": false },
    "enableAgentBrowserAccess": { "value": false, "locked": true }
  },
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop", "local-browser"],
    "telemetry": false
  }
}
```

`schemaVersion` and `organization` are required. Users see the organization's name in Settings
and beside each control the policy locks, with a link to `supportUrl` if you set one. [`settings`](#settings)
sets defaults and locks, and [`limits`](#limits) restricts what Scient may do.

Every user on the machine can read the policy, so do not put credentials in it.

## Where the policy goes

Use one of these per machine:

| OS      | Native policy                                                                                              | Policy file                                       |
| ------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| macOS   | Configuration profile for `com.scientfactory.scient`                                                       | `/Library/Application Support/Scient/policy.json` |
| Windows | Group Policy template, or a `Policy` JSON value (both under `HKLM\SOFTWARE\Policies\ScientFactory\Scient`) | `C:\Program Files\Scient\policy.json`             |
| Linux   |                                                                                                            | `/etc/scient/policy.json`                         |

Scient does not merge sources. If a machine has both a native policy and a policy file, Scient
refuses to start until you remove one.

**Policy file.** Copy the JSON to the path for the OS. Make it and its folder writable only by
administrators.

**macOS configuration profile.** Add a custom settings payload for the preference domain
`com.scientfactory.scient`. The payload's keys are the policy's top-level keys (`schemaVersion`,
`organization`, `supportUrl`, `settings`, `limits`); JSON objects become dictionaries and lists
become arrays. To make the payload from a policy file you checked, run
`plutil -convert xml1 -o com.scientfactory.scient.plist policy.json` and upload the result, or run
`scient policy templates <directory> --policy policy.json` to write a complete
`macos/scient.mobileconfig`. Install it as
a device profile, since Scient ignores user profiles, and deploy only one profile for this domain.
A profile cannot hold `null`, so use a policy file if a setting's value must be `null`.

**Windows Group Policy.** Run `scient policy templates <directory>` and copy
`windows/scient.admx` and `windows/en-US/scient.adml` into your `PolicyDefinitions` folder or
central store, or import them into Intune. The policies appear under Computer Configuration >
Administrative Templates > Scient. Set **Organization** whenever you set any other Scient policy.
Locks and provider fields go in the two JSON policies, as the same objects a policy file would hold.
Machines pick up a change at the next Group Policy refresh; run `gpupdate /target:computer /force`
to apply it now, then restart Scient.
Setting **Allow the relay**, **Allow webhook tasks**, **Allow importing browser cookies**, or
**Allow usage data** to **Disabled** turns that feature off. Setting any other Scient policy to
**Disabled** restricts nothing, the same as **Not Configured**.

**Windows registry value.** Instead of the template, set the `Policy` value (`REG_SZ`) to the whole policy as one line of JSON,
from Group Policy Preferences or an Intune script. Scient reads it through the Windows registry
API, so it works where registry tools such as `reg.exe` are blocked for users. Use one or the other:
Scient refuses to start when the key holds both a `Policy` value and the template's settings. In
PowerShell, as an administrator:

```powershell
$json = (Get-Content -Raw -Encoding UTF8 policy.json) -replace '\r?\n\s*', ''
New-Item -Path HKLM:\SOFTWARE\Policies\ScientFactory\Scient -Force | Out-Null
Set-ItemProperty -Path HKLM:\SOFTWARE\Policies\ScientFactory\Scient -Name Policy -Value $json -Type String
```

## Host the policy remotely

Deploy a pointer once, then change the policy by replacing one file on a web server:

1. Create a signing key: `openssl genpkey -algorithm ed25519 -out key.pem`, then `openssl pkey -in key.pem -pubout`. Keep `key.pem` private.
2. Sign the policy and publish the result at an `https` URL that needs no sign-in and does not redirect: `scient policy sign policy.json --key key.pem --url https://it.example.com/scient.jwt > scient.jwt`.
3. Deploy this pointer in any location above, except the Windows GPO template: use the registry `Policy` value or the policy file there. It cannot hold `settings` or `limits` of its own. `scient policy check` on the pointer confirms that the published policy works.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "remote": {
    "url": "https://it.example.com/scient.jwt",
    "publicKeys": ["-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----"]
  }
}
```

Scient downloads the policy every time it starts. If it cannot download or use it, it applies the last copy that worked. With no such copy, it **refuses to start**, so make sure each machine can reach the URL the first time.

To start without restrictions in that case instead, add `"required": false` to `remote`. Do not use this when the policy is a security control: the saved copy is in the user's home folder, so a user who deletes it and blocks the URL gets around the policy.

Scient also accepts any earlier policy you signed for the same URL. To retire one, sign with a new key and remove the old key from the pointer.

To change the signing key, deploy both public keys in `publicKeys`, publish a policy signed with the new key, then remove the old one. Versions without remote policy support refuse to start with a pointer, so update Scient first.

## Check what the server loaded

Run `scient policy show` as the user who runs Scient. It prints the installed policy and its
fingerprint, then says whether the running server loaded that policy or an older one. The server
reads the policy only when it starts, so "Restart Scient to apply the installed policy" means it
still enforces the old one. In Settings, users see that your organization manages the environment,
and each locked control shows **Managed by**.

## Change or remove a policy

After you deploy, change, or remove a policy, restart the Scient server on the machine: quit and
reopen the desktop app, or run `scient service restart` for the
[background service](./background-service.md). Reconnecting a phone or browser does not reload the
policy.

To remove a policy, delete the file, remove the profile, set the Group Policy settings to
**Not Configured**, or delete the registry value, then restart
the server. Users get back the settings they had chosen, since Scient never writes policy values
into them.

## When Scient refuses to start

Scient refuses to start rather than run with a policy it cannot fully enforce. That includes a
policy it cannot read or parse, a setting it does not know, a value of the wrong type, a key this
version does not support, or a machine with both a native policy and a file. The error names where
the policy came from and what is wrong.

`scient policy check` catches the same problems in a JSON file. For a profile or registry value, check
the JSON before you convert it. For the Group Policy template, check a complete policy file that
holds the same settings, then paste its `settings` and `limits.providers.instances` objects into the
two JSON policies. A policy written for a newer version can use keys an older one
cannot enforce, so upgrade Scient before you deploy a policy that uses them.

## Settings

Each key under `settings` is a setting's path in the server's `settings.json`, such as
`storageCleanup.logsAfterDays`. Run `scient policy settings` to list every path a policy can manage,
with its default.

- `"locked": false` sets a default. It applies wherever the user has not chosen a value of their
  own, and users can change it.
- `"locked": true` sets the value. Users and agents cannot change it, in Settings or in a project's
  settings, and Settings shows the control as managed by your organization. Removing the policy
  brings back the user's own value.

A few settings need care:

- A default cannot add an entry, such as a provider instance, because users could never remove it.
  Lock the entry instead, or set provider fields with [`providers.instances`](#providers).
- A setting that can be empty, such as `defaultModelSelection`, is managed as a whole. You cannot
  manage one field inside it.
- `defaultRuntimeMode` cannot be broader than [`maxRuntimeMode`](#permission-modes).
- `worktreeCleanup`, which projects can also set, overrides the `worktree` rules in
  `storageCleanup`. Lock it along with those rules; Scient refuses a policy that locks only the
  rules.
- `observability` cannot be managed. Its OTLP endpoints come from each user's environment
  variables, settings file and desktop startup input, which a policy cannot override.
- Manage `idleCompaction`, not the older `compactIdleThreads`. A Claude instance's own idle
  compaction choice still wins over `idleCompaction`.
- A provider instance's fields override each other, so lock `providerInstances.<id>` as a whole,
  or pin single fields with [`providers.instances`](#providers). Scient refuses a lock on one
  field inside an instance. A whole-instance lock covers only that instance; to cover every
  instance of a provider, use `providers.instances`.
- A locked object also locks the fields you leave out, at their defaults. This includes fields a later version adds.
- `organizationNetwork` is the [organization network](./remote-access.md#organization-network)
  listener. Lock it with `{ "enabled": false, "port": 3443 }` to keep it off, or with
  `"enabled": true` and your approved port to keep it on at that port.

## Limits

`limits` restricts what Scient may do. Leave a key out to keep Scient's normal behavior.

```json
{
  "schemaVersion": 1,
  "organization": "Example Corp",
  "limits": {
    "maxRuntimeMode": "auto-accept-edits",
    "clients": ["desktop"],
    "connect": false,
    "webhookTasks": false,
    "browserCookieImport": false,
    "previewTunnel": false,
    "worktreeLayoutCommands": false,
    "telemetry": false,
    "providers": {
      "allowedDrivers": ["claudeAgent", "codex"],
      "instances": {
        "claudeAgent": {
          "locked": true,
          "environment": [{ "name": "CLAUDE_CODE_USE_BEDROCK", "value": "1" }]
        }
      }
    },
    "updates": { "mode": "auto", "feedUrl": "https://updates.example.com/scient/" }
  }
}
```

### Permission modes

`maxRuntimeMode` is the broadest [permission mode](./permission-modes.md) any thread may use:
`approval-required` (Supervised), `auto-accept-edits`, `auto`, or `full-access`. It covers threads
that users start, agents start, and scheduled tasks start. A thread already above the limit cannot
run another turn until someone lowers its mode; its queued messages send once that happens. New
threads start at the limit when the user's default is above it.

With `maxRuntimeMode` set, you own each provider's launch settings: binary path, launch arguments,
config home, and the environment variables set on each provider. They come from
[`providers.instances`](#providers) or Scient's defaults, and users cannot change them, because a
wrapper script, a launch flag, or a variable such as `NODE_OPTIONS` could otherwise turn off the
provider's approvals. Pin the variables your users need, such as a gateway URL, in
`providers.instances`.

Variables in the environment that starts Scient itself still reach providers, and a default
binary path such as `claude` is looked up on that environment's `PATH`. The desktop app builds that
environment from settings the user controls, such as their shell profile, so a user could put their
own `claude` earlier on their `PATH`. Pin an absolute `binaryPath` in `providers.instances` for each
provider you allow.

ACP agents' own mode menus have no effect under `maxRuntimeMode`, except Antigravity's, whose modes
Scient can place under the limit. Users still choose which ACP Registry agent runs; leave
`acpRegistry` out of `allowedDrivers` to stop that.

The limit decides which modes Scient asks the provider for. It is not a sandbox; see
[What a policy does not cover](#what-a-policy-does-not-cover).

### Clients and the cloud connection

`clients` lists how the server may run:

- `desktop`: as the desktop app's own server.
- `local-browser`: as a server only browsers on this machine reach, such as `scient serve`.
- `remote`: reachable from phones and other computers over the network.

`remote` is the line that matters. A server reachable from the network also accepts browsers on
this machine, and the two local kinds differ only in how Scient was started. On machines with the
desktop app, keep `desktop` in the list, or the app cannot start.

Without `remote`, the server listens only on a loopback address, creates no pairing links, and
signs out devices that paired earlier. It does not start with a host other than a loopback
address or `localhost`. A [background service](./background-service.md) installed before
`T3CODE_LAN` existed keeps private-network access, so without `remote` it refuses to start.
Run `scient up --no-lan` when its `service.env` sets no `T3CODE_HOST`, or set
`T3CODE_HOST=127.0.0.1` in `service.env`, then run `scient service restart`. The desktop app
starts with network access and Tailscale Serve off, whatever the user chose. The
[organization network](./remote-access.md#organization-network) listener stays closed, whatever
its setting. That also turns off
the cloud connection. To keep other remote access but turn off the cloud connection alone, set
`"connect": false`.

When it starts, the server also turns off each Tailscale Serve route, HTTPS or TCP, that forwards
to it, such as one `scient pair --tailscale` set up, and leaves other routes alone. It does not start
while such a route stays on, or while Tailscale's answer cannot be read; the error names the
command that turns the route off. A route whose target is a name, such as `localhost` or another
machine on the same port, also stops it, since a name can resolve to this server; change the route
or Scient's port. If Tailscale is installed but does not answer, as on a Mac where it was never set up, the
server does not start until Tailscale is set up or removed. It does start when Tailscale is not
installed, not running, or
logged out, since nothing forwards then; a route Tailscale kept returns when Tailscale runs again,
so restart Scient after that.

### Other capabilities

- `webhookTasks: false`: scheduled tasks cannot use webhook triggers. Existing webhook tasks stay
  but do not run, and cannot be turned back on. Users can still edit or delete them.
  Workflow webhooks are refused too.
- `browserCookieImport: false`: users cannot import cookies from another browser into Scient's
  browser.
- `previewTunnel: false`: other devices cannot load this machine's `localhost` pages themselves.
  Browser tabs stream from it instead, and port forwarding and **Open on this device** are
  unavailable. This wins over the user's
  [Preview tunnel setting](./remote-access.md#browser-on-a-remote-environment).
- `worktreeLayoutCommands: false`: Scient does not run the
  [worktree layout commands](./multi-repo-projects.md#lay-the-folder-out-yourself) a project's
  `t3.json` declares, whether or not a user approved them. Such a project gets no new worktree
  threads; existing thread folders are restored as plain checkouts and removed without the
  project's `remove` command.
- `linkedEnvironments: false`: [linked environments](./remote-access.md#link-another-environment)
  are off, existing links included. Scient stops reading, waiting on, or interrupting threads
  through them and stops checking whether linked machines are reachable. Users can still unlink and
  revoke access. A policy that locks the older `linkedEnvironmentsEnabled` setting to `false` keeps
  working and means the same.
- `telemetry: false`: the server and desktop app send no [product usage data](./telemetry.md) or
  relay connection traces, and neither does a browser opened from the server. A policy cannot turn
  them on.

### Providers

`providers.allowedDrivers` lists the providers that may run, by ID: `codex` (Codex),
`claudeAgent` (Claude), `cursor` (Grok Build), `opencode` (OpenCode), `antigravity`
(Antigravity), `fx` (fx), `kiro` (Kiro), `pi` (Pi), `muse` (Muse Code), `droid` (Droid), `omp`
(Oh My Pi), `githubCopilot` (GitHub Copilot), `scient` (Scient Agent), and `acpRegistry` (ACP
Registry).
`scient policy check` rejects an ID this version does not know. Threads on other providers stay,
marked unavailable, and users can still turn those providers off.

`providers.instances` sets fields on every instance of a provider, such as an environment variable
that routes Claude through Amazon Bedrock or a base URL for a company gateway. `binaryPath` and
`launchArgs` work only for providers that have those settings. With `"locked": true`, users cannot
change the fields you set. With `"locked": false`, the fields fill in only what the user left
empty. A `codex` entry that is locked, or any `codex` entry under `maxRuntimeMode`, also rules out
[Connect a ChatGPT account](./providers-codex.md#connect-a-chatgpt-account), since that runtime would skip
your fields. In the same way, an `opencode` entry like that rules out a server URL, so OpenCode
starts the binary you set.

### Updates

- `mode`: `auto` keeps the normal update flow. `off` stops Scient from checking for updates, for
  machines that get Scient through device management.
- `feedUrl`: Scient updates from your own mirror instead of Scient's own sources: the desktop app,
  `scient update`, and updates started from another device. Publish only the versions you have
  approved, laid out as on a GitHub release. The release's update files (`latest.yml`,
  `latest-mac.yml`, `latest-linux.yml`, `latest-linux-arm64.yml`, and their `beta` or `nightly`
  versions for the channels you allow) and the desktop installers they list go at the URL's root.
  The release's server package, `scient-server-<version>.tgz`, goes under `v<version>/`, where
  npm installs it from. A server started through `npx` or over SSH still comes from Scient's
  GitHub releases, so pin it with your package tooling.
- `allowNightly: false`: the nightly channel is unavailable.

## What a policy does not cover

The policy controls what Scient does. Agents run through each provider's own CLI, which reads its
own configuration, such as `~/.claude`, and which a user can also run outside Scient. To restrict
those CLIs, use their own managed configuration, such as Claude Code's managed settings.

On a managed Windows machine, the desktop app does not run a WSL environment. A Scient server a
user starts inside WSL reads `/etc/scient/policy.json` in that distro, not the Windows policy.
Deploy the policy file there too if your users run Scient in WSL.

Without `remote`, Scient does not expose the server, but a user can still forward its local port
with other tools.

A user with administrator rights on the machine can edit or remove the policy. Scient enforces
the policy in its own processes, which run as the user, so it stops users from changing managed
settings in Scient but does not stop a user who modifies or replaces Scient itself. A version
from before managed policy ignores it too. To control which builds can run, use your device
management tool's application controls.
