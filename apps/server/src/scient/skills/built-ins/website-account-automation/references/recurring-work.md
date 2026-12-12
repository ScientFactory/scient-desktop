# Recurring work and scripts

## Schedules

An unattended task must stay within the intended account and scope on the computer where it runs. Naming an account in the prompt alone cannot enforce this.

Check for an existing task before creating one. A connector-only task uses the connector’s identity. Do not pin a separate website login just because the same service appears in Accounts.

For a new time-based task tied to one saved website or university sign-in, create it paused with `schedule_task` (`enabled: false`). Pin it with `scient_account_manage` (`pin_task`) on the execution host. Enable that same task only after the pin succeeds. Otherwise the first run could use the wrong account.

A pin requires a task in this project and a sign-in with a known username. If the username is missing, check the account with `scient_account_check` and retry the pin once the identity is verified. Webhooks cannot be pinned. If the required identity cannot be enforced, leave the new task inactive and explain the limitation.

Preserve the requested cadence, account binding, allowed actions, destination and notification rules when editing. Avoid overlapping writes. A waiting run may resume after sign-in. Skip a missed write unless the user authorized catching up and the action is still needed.

Report the next run, where results go, how to pause the task (`enabled: false`) and whether a run has actually succeeded. To withdraw access, use Accounts or the site’s session controls.

## Watches

Compare like with like in the same account. A failed read, sign-in page or missing field must never replace the last valid observation. Without a prior value, the first valid reading establishes the baseline. Notify on the requested event and avoid repeated alerts for the same unresolved blocker.

## Scripts

For authorized scripts that need a browser session, use a fresh `scient_account_browser_session` export on that host for each run. Respect the profile’s script permission. Prefer JSON for partitioned cookies. Leave the browser’s cookie store intact.
