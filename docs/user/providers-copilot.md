# GitHub Copilot

Scient runs the [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli) as an
agent, using your own Copilot plan, agents, skills and settings. It is off until you enable it.

## Set Up GitHub Copilot

1. Install the CLI on the machine running the Scient server: `npm install -g @github/copilot`.
2. Open **Settings → Providers**, choose that environment, choose **Add provider** and pick
   **GitHub Copilot**. If `copilot` is not on the server's `PATH`, set its **Binary path**.
3. In its **Configuration** tab, choose **Sign in**. If the GitHub CLI (`gh`) is already signed in on that machine, Copilot can use
   its login and you can skip this step.

## Sign In and Out

On the same computer, GitHub's page opens in your browser; approve Copilot there. From another
device, Scient shows a code to enter on GitHub's page. If your company signs in at its own `ghe.com`
address, pick **GitHub Enterprise Cloud** and enter that address.

Copilot keeps its login in the server's keychain. Many Linux servers have none. There, Scient asks
before Copilot saves the login unencrypted in `config.json` in its own folder, `~/.copilot` or your
`COPILOT_HOME`. Copilot cannot remove a login saved this way: to sign out, delete it from that file.

- **Change account** switches Copilot to the account you sign in with next.
- **Sign out** also signs out Copilot in the terminal and in every other GitHub Copilot provider
  using the same login, and stops their running threads. If Copilot has another saved account, or
  `gh` is signed in, Copilot uses that one next.
- While Copilot uses the `gh` login, Scient shows no **Sign out**. Run `gh auth logout`, or use
  **Change account** to give Copilot a login of its own.
- To run one provider on another account, set `COPILOT_GITHUB_TOKEN` in its **Environment**
  settings. That provider then has no sign-in or sign-out. Scient ignores GitHub tokens the server
  itself was started with.

The [GitHub account you choose for a repository](./source-control.md) never changes the account
Copilot runs on.

## Models, Agents and Usage

The model picker lists the models your Copilot account can use. **Auto** lets Copilot choose, with a
**Tier** if your plan has more than one. Models with a larger context window start on the standard
one, because the larger one costs more; pick it when you need it.

Your own Copilot agents and those in the project's `.github/agents` appear under **Agent**. The
thread keeps the model you picked, even if the agent names another.

**Usage** shows your plan's allowances under **Limits**. **Tokens** and **Cost** come from Copilot's
own session records on the server, including sessions you ran in a terminal. The cost is an estimate
at API prices, not what your plan was charged. You can turn this off under **Usage access**.

## Permission Modes

- **Supervised** asks before edits and commands. Copilot reads files in the workspace, and runs
  commands it considers read-only, without asking.
- **Auto-accept edits** accepts edits inside the thread's folders and asks about the rest.
- **Auto** lets Copilot review its own actions and ask when it is unsure.
- **Full access** does not ask, except for the few actions Copilot still asks about.

Scient follows the Copilot CLI's own `settings.json` on the server: its sandbox, allowed and blocked
addresses, disabled skills, extra skill folders, memory, image generation and co-author line. A
change applies from your next message, once the current turn and its background work have finished.

A project can bring its own hooks, language servers and MCP servers. They run in **Full access**, or
in any mode once you have trusted that repository's folder in the Copilot CLI. Otherwise its agents
still work, without them.

If your company manages Copilot, its policies apply in every mode. They can block a command, or make
**Full access** ask first.

## Working in Threads

- A message you send while Copilot is working joins the running turn. A command that is running moves
  to the background and keeps going.
- When an agent Copilot left running finishes, its result arrives as a new turn. **Stop** ends those
  agents too, and **Resume** continues a stopped turn where it left off.
- Fork, rewind and `/compact` all work.
- Copilot's own skills appear in the composer's `$` menu, and `/review`, `/security-review`,
  `/research`, `/rubber-duck` and `/init` work as they do in the Copilot CLI.
- Copilot loads the MCP servers from its own configuration, beside the connectors you set up in
  Scient. If one needs you to sign in, Scient shows a link.
- Copilot can also write thread titles, commit messages and pull request descriptions. Each one
  counts against your plan.

A Copilot agent you added from the ACP Registry keeps working, with its threads. The two do not
share threads, so start new ones on **GitHub Copilot** to switch.
