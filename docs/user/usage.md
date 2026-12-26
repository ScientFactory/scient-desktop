# Review usage

Open **Usage** from the sidebar or the command palette, or press `mod+u` on web and
desktop when the terminal is not focused. Press it again to close Usage. Customize
**Usage: Toggle** in **Settings → Shortcuts**.

Use the Usage page to understand which providers and models are doing the work,
compare activity over time, and estimate the token cost of recent project work.
It is an activity view, not an invoice.

On mobile, choose **Usage** in the workspace navigation.

## Understand your usage

**Usage** combines Codex, Claude Code, Grok Build, OpenCode, Antigravity, GitHub Copilot, Pi, and Muse
Code history from your connected environments. It shows token use, cache savings, model breakdowns, and estimated API-equivalent
cost, split by token type and by speed. These estimates are not your subscription bill.
**Premium** is what Fast and Ultrafast requests cost above standard rates. Cost that cannot be
split, such as a provider-reported cost for a model without public rates, shows as **Other**.
Select a model under **Breakdown** to see its trend, cache hit rate, and cost per million tokens. Numbers follow the app language's decimal separator.

Cache savings compare what cached input cost with what the same input would cost at the full input
rate. When a provider reports the total charge but not those rates, Usage shows **Unavailable** for
the savings instead of zero. An amount marked **(partial)** covers only the cached input whose rates
are known.

The scan happens inside each connected environment. Raw transcript records stay there; only
summarized time, provider, model, token, and cost totals—plus whether each
source could be read—are sent to the client.
This page is separate from Scient product analytics and telemetry, and it does not query a provider
billing API unless you explicitly connect one under **Provider billing**.

Scient reads the local history of the agents you have turned on, unless you turn that off for an
agent with **Show in Usage** under **Settings → Providers**. Scient Agent's usage is
part of Scient's own data, so it has no switch. OpenCode Go limits, Claude reset credits,
and matching Claude limits to your account read the agent's sign-in, so they also stop when Usage
access is off. On the welcome page, clearing **Also show my usage stats** before **Find my
projects** turns **Show in Usage** off for those agents. Instances of the legacy Grok Build ACP
provider that were granted usage access keep their usage history visible.

Cost is an estimate with explicit provenance. A saved custom price takes precedence. Otherwise,
Scient uses a cost reported in the transcript when one exists, or prices a recognized model with
the public LiteLLM model rate table. Tokens from
an unrecognized model remain in token totals but add no estimated cost. Scient refreshes the rate
table at most daily and can use its cached copy offline; without either copy, affected records are
shown as unpriced rather than guessed.

Text generation (thread titles, commit messages, PR text, branch names and review guides) is not in
the totals for Codex or Claude Code 2.0.63 and newer, because those runs save no session history.

The server keeps scanned usage history for 92 days by default. Claude Code deletes its own
transcripts after 30 days, so for older Claude usage this history is the only record left. To keep
it longer, set `usageHistoryRetentionDays` in `~/.scient-next/userdata/settings.json` to a number of days
such as `365`, or to `"unlimited"`. Usage views still show at most 90 days. Lowering the value
prunes older history on the next refresh, and raising it again does not bring pruned history back.
While `settings.json` cannot be read, nothing is pruned.

OpenCode reads its SQLite database and older JSON history. When Google provides no quotas for a managed Antigravity account, **Limits** shows a note and a link. Antigravity reads local conversation
databases, including Scient-managed profiles. Set `OPENCODE_DATA_DIR` or `ANTIGRAVITY_DATA_DIR` on
the server to read a different data directory; comma-separated paths read multiple directories.

Grok Build reads account usage from its API for the account you signed in with in Scient or set as
`CURSOR_API_KEY`. This includes headless Scient sessions and desktop usage across machines; the same
account counts once across connected environments. Scient does not estimate missing tokens from
conversation text.

Usage includes each configured account's history, including disabled accounts. Custom homes follow
the account's home setting or its `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, or `GROK_HOME` environment
variable. Pi reads `~/.pi/agent/sessions`, or the `sessions` directory under
`PI_CODING_AGENT_DIR`. Set `PI_CODING_AGENT_SESSION_DIR` to read a different session directory.
To include sessions saved through `--session-dir` or Pi's `sessionDir` setting, set this environment
variable to the same directory. Pi includes recorded tool and summary costs under `Tools/summaries`.
Muse Code reads native session history, including child sessions, from the home reported by the
configured Muse CLI. Its environment settings, including `XDG_DATA_HOME`, apply. Models without
known prices still contribute tokens and appear as unpriced; set custom prices to estimate their cost.
GitHub Copilot reads `~/.copilot/session-state`, or `session-state` under `COPILOT_HOME`.
Use absolute paths or `~/` paths in the account's environment settings; relative environment paths
depend on each project's working directory and cannot be reliably discovered by Usage. Accounts
sharing a history directory count once.

The server saves its first hostname in `usage-host-id` in the Scient home directory, so a recreated
container keeps its usage identity when that directory is persisted. Set `T3CODE_HOST_ID` to choose the identity
explicitly.

When your app and server support different providers, usage totals may cover only the providers
your app understands. Update the app to include newly supported providers.

On web and desktop, use the environment dropdown to filter costs, tokens, and limits. All
environments are selected by default. The dropdown shows which environments are still scanning;
results appear as each one responds, and figures still updating are dimmed. Grok Build shows its last
saved totals first, then updates them when its API responds.

## Review OpenRouter spend

Open **Settings → Providers → Provider billing → Connect OpenRouter** on the environment that
should hold the credential. Enter an OpenRouter management key, not an inference API key. The key
is stored in that environment's secret store, redacted from settings returned to clients, and used
by Scient only for OpenRouter's read-only key, credits, workspace, and analytics endpoints. A
management key can carry administrative privileges outside Scient, so treat it as sensitive and
prefer an expiration and regular rotation.

**Usage → Spend** shows OpenRouter's authoritative charges by API key and model for the selected
window: requests, total/prompt/completion/reasoning/cached tokens, total spend, credits and BYOK
spend, and upstream/cache/data/web cost components. It discovers personal and organization
workspaces and includes disabled keys with historical activity. OpenRouter reports billing days in
UTC. A truncated or partly failed sync is called out instead of silently presenting an incomplete
total; when a later sync fails, the last successful local ledger remains visible as cached data.

Scient continues to retain local pi transcript usage for future reconciliation, but it is not shown
in the Spend view. Its locally calculated cost is never added to OpenRouter's provider-billed total.

## Set custom model prices

On web or desktop, open the environment dropdown on **Usage**, then choose **Model prices** to add,
edit, or reset a model's estimated price. **Apply to** starts with your current Usage filter;
choose all environments or select individual destinations. Enter the exact model ID and USD
rates per million input and output tokens. You can enter any model ID, including models
without public pricing. When a model on **Usage** has no known price, select it under
**Breakdown** and choose **Set price** to open this table with that model added.

Cache read and cache write rates are optional and use the input rate when blank. Enter `0` for
tokens that are free. Saved prices replace automatic pricing for all of that environment's
history and are shared with clients connected to it. When environments have different prices,
cells show **Mixed**. Edit rates directly in the table, then choose **Save changes** to apply all
edited rows. Untouched cells keep each environment's rate. Select one environment to inspect its
prices. **Reset to automatic** marks a model's override for removal when you save; you can undo
it before saving.

To count one model as another, such as a preview model under its released name, enter the target
model ID under **Map to**. The mapped model no longer appears on **Usage**: its tokens and cost
move to the target model and use the target's price. Clear **Map to** or reset the row to show
the model on its own again.

Each destination reports whether the change saved. Offline or unavailable environments are
marked **Not saved**. Reconnect them and choose **Retry failed saves** to finish the same change
without writing again to environments that already saved. Changes are not queued after you close
the dialog.

## Show only some models

To count only some models, or to leave some out, add `usageModelFilter` to the server's
`settings.json` in its `userdata` directory, such as `~/.scient-next/userdata/settings.json`:

```json
{
  "usageModelFilter": {
    "include": [{ "provider": "claude", "model": "orbit-1" }, { "model": "orbit-2" }],
    "exclude": [{ "model": "drift-9" }]
  }
}
```

`include` keeps only the listed models and `exclude` leaves the listed models out. `provider` is
one of `claude`, `codex`, `cursor`, `grok`, `opencode`, `antigravity`, `pi`, or `muse`; omit it
to match a model ID from any provider. Use the model ID that Usage shows without **Map to**, such
as a provider-prefixed ID for Pi. Filters apply before **Map to**, so a model you leave out is not
counted under its mapped name. Usage applies each environment's own filter. Remove the setting to
show every model again.

If the setting is invalid, Usage ignores it and shows every model, and the next save of any other
setting removes it from `settings.json`.

## Check subscription limits

**Usage → Limits** pools every subscription account it can see per provider, so with several Codex
or Claude accounts across your enabled environments and hubs you read one number per window rather than a
list. Each window card shows how much of the pool is left and a bar with one segment per account,
kept in the same column across windows. Accounts are ordered by their next 5-hour refill, soonest
first. For an account with no weekly quota left, this is when its session becomes usable again.
The first available window is used when no account reports a 5-hour limit. A gap means the
account does not report that window. When the provider reports reset times, the card also says
when the next reset lands and how much it hands back. The hatched
part of a segment is what that reset restores. Tap a segment or account row for the account's plan,
where it is signed in, and its reset time. On web, you can hover too. Codex and Claude accounts
with banked reset credits show a ticket count and the **Use reset** action in the account details.
Claude resets are not available when the server runs on macOS, where Claude keeps its login in the
Keychain. On narrow screens, numbered rows below
the bar show each account's quota, countdown, and credits. Tap a row to open its details.

The same account signed in on more than one environment, or reported by a hub as well, counts once.
Filter with the environment dropdown to see what a single machine has.

When a Claude or Codex account has no overall weekly quota left, its pooled session contribution
shows 0% left. The next refill depends on both reset times: an exhausted session must also reset,
and a partly spent session may only regain its unused portion when the week resets. Missing or
stale reset times have no refill estimate; refresh Limits for a new reading. Claude's
model-specific weekly allowances keep their reported values.

Opening Limits checks the selected connected environments automatically. Each client waits at
least five minutes between automatic checks of an environment, including after a failed check.
If a window still looks stale, refresh Limits to re-check every provider and hub.

Pick `/usage-limits` from the composer's command menu, or send it as a message, to check the
current model's limits without leaving the conversation. The result opens above the composer and
closes when you dismiss it, change the selected Scient Agent route, or send your next message. In a
Scient Agent thread, `/usage-limits` shows only limits applicable to the selected route, while
**Usage → Limits** keeps the aggregate view across all accounts and scoped limits. It uses the same
snapshot as **Usage → Limits**, so it does not run the agent or refresh anything. The command is
offered only for providers that appear under **Usage → Limits**.

On web and desktop, the bottom of the thread details card shows how much is left in each limit window of the
current provider account, when Scient has limit data for it. To hide it, turn off **Usage limits** in **Settings → Appearance → Thread details**, or right-click the thread details card.
Some windows, such as a weekly Opus limit, count only one model. Hover a
row to see when it resets and your pace. Turn on **Context window** to also show the thread's
context use against the model's limit. A tick on the bar marks where the provider compacts
automatically, when it reports that point.

OpenCode Go reports its session, weekly, and monthly allowance when OpenCode runs locally in
the environment. Scient cannot report limits for external OpenCode servers because their credentials
belong to the remote server. Limits need an OpenCode Go API key, or an OpenCode Console connected
in OpenCode with an API key. A Console browser sign-in alone does not report them. You can also add
your Go API key as `OPENCODE_API_KEY` in the OpenCode instance's **Environment variables**, then
refresh provider status. Grok Build reports
its monthly allowance, including separate Auto and API usage, for `CURSOR_AUTH_TOKEN` when it is set,
otherwise for the account you signed in with in Scient or set as `CURSOR_API_KEY`.
Sign-in and API keys report limits only with the default Cursor API endpoint. If you configure a custom
Cursor endpoint, use an explicit `CURSOR_AUTH_TOKEN` for limits.

Muse Code reports its session and weekly windows and its tier once the Muse CLI has run in a thread.
Until then it shows no limits. Readings are not kept across a server restart.

API-key accounts may not report subscription limits. This also applies to Claude connections
using a proxy through `ANTHROPIC_AUTH_TOKEN`.

## Subscription quota fallback

Opening a new draft keeps your selected or default model if it has quota or if its usage is unclear.
Scient switches automatically only when current readings show the default is blocked and another
model has quota. The composer names the limit that caused the switch and shows its reset time
when known. You can still choose a model in the picker.

Scient first checks the fallback you set in **Settings → Threads**. If it cannot use that model,
it checks eligible subscriptions inside Scient Agent in this order: **OpenAI → Anthropic →
Antigravity → Muse Code**. It uses each subscription's
[preferred models](./providers.md#model-visibility-and-subscription-defaults). It skips signed-out
accounts and models that are unavailable, explicitly hidden, disabled for the project, or unsuitable
for generating text.

When a conversation stops at a usage limit, you choose how to resume it. Scient can offer a
configured API connection for recovery even when the connection reports no quota.

## See your year in Wrapped

Open the gift in the sidebar, choose **Open Wrapped 2026** in the command palette or type
`/wrapped`. On mobile, open **Usage**. The story covers January 1 through December 21, 2026
in UTC. It includes connected environments and previously read results for offline ones.
Older servers supply fewer details.

Comparisons use published statistics from t3.codes users. Your device computes your rank
locally. Comparing other tools uses your existing **Show in Usage** choices. Prices estimate
API costs and may differ from your bill. The share card omits project names, machine names
and prices.

## Connect a CLIProxyAPI hub

If you route Claude through the hub, [keep its prompt cache](./providers-claude.md#keep-the-prompt-cache-with-cliproxyapi).

To see pooled accounts, open **Settings → Providers → Usage sources → Add source → CLIProxyAPI hub**. Choose the
environment that will connect to the hub and enter its URL and management key.

The hub's Codex, Claude, xAI (shown as Grok) and Antigravity accounts appear under **Usage → Limits**;
accounts for other providers are not read. Codex accounts show banked reset credits; select an
account and choose **Use reset** to redeem one. No hub plugin is required.

This connection supplies usage information; configure
the provider separately to send agent requests through the hub. A thread uses the hub's limits and
reset times only when its provider's endpoint has the same address as the hub, for example
`http://127.0.0.1:8317` for both. Remove the hub from the same settings section when you no longer
need it.

If a directly connected provider reports limits for the same provider and email, its row replaces
the hub copy and retains details such as banked reset credits. The hub remains visible when the
provider cannot report limits. Management keys stay on the server and are not returned to clients.
Account emails follow your privacy setting.

Use **Past 24h** for an hourly chart covering the exact rolling 24-hour period. The **7 days**,
**30 days**, and **90 days** ranges use daily resolution. Cost and token toggles update both the
headline and chart. Refreshing rescans every connected environment and refetches model pricing on
each of them, so a newly released model that showed $0.00 gets a price without waiting for the daily
pricing update.

## Connect an HTTP quota source

In **Settings → Providers → Usage sources → Add source → HTTP quota source**, choose the environment that can
reach your quota server and enter the full endpoint URL. If the endpoint requires authentication,
supply a bearer token. The selected environment sends a read-only GET with
`Accept: application/json` and shows the result in **Usage → Limits**.

Return JSON in this format, with stable IDs for accounts and their windows.

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "primary",
      "label": "My coding plan",
      "providerInstanceId": "work-codex",
      "windows": [
        {
          "id": "monthly",
          "kind": "monthly",
          "label": "Monthly budget",
          "usedPercent": 35,
          "resetsAt": "2026-12-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

Set `kind` to `session`, `weekly`, `monthly`, or `other`. Use a percentage from 0 to 100 and
omit `resetsAt` when the reset time is unknown. Your quota server handles the upstream provider
credentials and APIs. Set the optional `providerInstanceId` to the exact instance ID configured for that environment
in **Settings → Providers**. The account’s quota windows then appear in the
thread details usage card on web and desktop when that instance is selected. Accounts without
a binding still appear in **Usage → Limits**.

## Subscription usage widget

Add **Subscription usage** from your iOS or Android widget gallery to see remaining Codex and
Claude quotas. Tap it to open **Usage → Limits**; on Android that works while the retained
mobile client runs in the background, otherwise open it from the launcher. On iOS, use
**Edit Widget** to choose Session, Weekly, or both for each provider. Reopen the retained
mobile client to refresh expired readings. The Android widget requires Android 12L or later.

## Keyboard shortcuts

On web and desktop, open Usage from the command palette. While on Usage,
press `C`, `T`, or `L` for Cost, Tokens, or Limits while not typing in a field.
Use `Ctrl+Shift+1/2/3/4` (`Cmd+Shift+1/2/3/4` on macOS) for the past
24 hours, 7 days, 30 days, or 90 days. Period shortcuts do nothing on Limits.
Press `Escape` to return to the previous page. Customize these shortcuts in
**Settings → Shortcuts**.

## Automatically use expiring resets

Scient tries to use a banked reset about two minutes before it expires. This is on by
default. To turn it off, open **Settings → Providers → Usage sources** and switch off
**Automatically use expiring resets**. Each environment has its own switch. If you use the
same account on several machines, turn it off on each one to stop automatic use everywhere.
You can still use a reset yourself. During the last two minutes of a Claude grant, manual
and automatic attempts share one request ID so they use at most one reset from that grant.

The server must be awake, running and online. It can work while locked or with Usage closed.
The setting shows scheduled attempts and recent results. If a response is lost, Scient can
retry the same credit with the same request ID. **Reset unconfirmed** means the provider
may already have applied it. Check your limits before using another reset.

This works with Codex, Codex accounts on CLIProxyAPI hubs and supported Claude Code sign-ins
with **Show in Usage** enabled. Claude resets are unavailable on macOS servers. Scient needs a specific
credit and expiration time. It never buys usage. The provider decides whether a reset can be
used, even if a regular refill is close. A Codex reset can change the next refill time.

## Read usage from the command line

On the machine that runs your Scient server, `scient usage` prints one JSON object for that
running server. It only reads. Pass `--base-dir` to read the server of another Scient home.

```sh
scient usage limits
scient usage tokens
scient usage cost --since 2026-09-01 --until 2026-09-26
```

`limits` reports the subscription limits Scient last read: what remains, when each limit resets,
and when each account was checked. An account connected more than once counts once. Limits from an
[HTTP quota source](#connect-an-http-quota-source) are under `quotaSources`, and readings that
failed are under `notices`. The command never refreshes providers or uses a reset.

`tokens` and `cost` report daily totals for each model. `--since` and `--until` default to today in
UTC, and both days are included. Reasoning tokens count once. `cost` estimates what the same usage
would cost at API rates; check `cacheSavingsStatus` before you use `cacheSavingsUsd`.
`unpricedRecords` lists records with no known price, and `accessRequests` lists agents whose
**Show in Usage** you have not decided yet.
