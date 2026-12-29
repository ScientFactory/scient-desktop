// SCIENT-FORK:START — the WSL command is Scient's: `scient`, Scient's home and its own runtime link.
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
// SCIENT-FORK:END
import { MARKER } from "../app/DesktopCliShim.ts";
import { WSL_RUNTIME_CURRENT_LINK } from "./DesktopWslEnvironment.ts";

export type WslCliCommandAction = "state" | "install" | "uninstall";

export interface WslCliCommandReport {
  readonly distro: string | null;
  readonly installedPath: string | null;
  readonly onPath: boolean;
  readonly shadowedBy: string | null;
  readonly error: string | null;
}

const PATH_MARKER = "__T3CODE_LOGIN_PATH__";

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

// SCIENT-FORK:START — the command a WSL terminal runs. A `t3` belongs to T3 and is never read,
// replaced or removed here.
const COMMAND = SCIENT_DESKTOP_IDENTITY.cliCommandName;
// SCIENT-FORK:END

// The runtime folder changes with every app version, so the command follows the link the backend
// moves at each start. It reads the same home the backend does: the login shell's T3CODE_HOME, else ~/.t3.
// SCIENT-FORK:START — Scient: home ~/.scient-next; the link moves after preflight (selectCliRuntime).
// SCIENT-FORK:END
const LAUNCHER = [
  "#!/bin/sh",
  `# ${MARKER}`,
  // Lets the CLI name this launcher, not the versioned runtime, in the commands it suggests.
  'export T3CODE_CLI_PATH="$0"',
  // SCIENT-FORK:START — Scient's home, as the desktop launcher reads it; an ambient T3CODE_HOME is T3's.
  'case "${SCIENT_NEXT_HOME:-}" in "~" | "~/"*) SCIENT_NEXT_HOME="$HOME${SCIENT_NEXT_HOME#"~"}" ;; esac',
  'export SCIENT_NEXT_HOME="${SCIENT_NEXT_HOME:-$HOME/.scient-next}"',
  // Some commands (theme, trace) read only T3CODE_HOME, so it names Scient's home too, as in the
  // backend's env (scientWslBackendEnv).
  'export T3CODE_HOME="$SCIENT_NEXT_HOME"',
  // Exec the resolved folder: pruning keeps a runtime only while a process names its real path.
  `runtime_dir=$(cd -P "$HOME/.t3/wsl-runtime/${WSL_RUNTIME_CURRENT_LINK}" 2>/dev/null && pwd -P)`,
  // Scient's runtime is the Node server tree the backend runs, not a standalone executable.
  'runtime="$runtime_dir/apps/server/dist/bin.mjs"',
  'if [ -z "$runtime_dir" ] || [ ! -f "$runtime" ]; then',
  // The link is also unset while the backend runs from the mounted fallback tree.
  '  echo "Scient has not set up its WSL server for this command. Start the app with WSL on, then try again." >&2',
  // SCIENT-FORK:END
  "  exit 127",
  "fi",
  // SCIENT-FORK:START — the backend runs the server with the distro's Node too.
  "if ! command -v node >/dev/null 2>&1; then",
  '  echo "Scient needs Node.js on your PATH in WSL to run this command." >&2',
  "  exit 127",
  "fi",
  'exec node "$runtime" "$@"',
  // SCIENT-FORK:END
  "",
].join("\n");

/** Runs inside the distro with `sh -s`; prints `field:value` lines for parseWslCliCommandReport. */
export const buildWslCliCommandScript = (action: WslCliCommandAction) =>
  [
    "set -u",
    `marker=${shellQuote(MARKER)}`,
    'local_bin="$HOME/.local/bin"',
    'home_bin="$HOME/bin"',
    // wsl.exe --exec skips the profile, and a new terminal runs it, so ask the login shell for PATH.
    // Its output goes to a file: a profile that leaves a child running would hold a pipe open.
    // PATH is the line after a marker, so a profile that prints a banner cannot take its place.
    "login_path() {",
    '  shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    '  [ -x "${shell:-}" ] || shell=/bin/sh',
    "  out=$(mktemp) || return 0",
    "  if command -v timeout >/dev/null 2>&1; then",
    `    timeout -k 1 10 "$shell" -lc 'echo ${PATH_MARKER}; printenv PATH' </dev/null >"$out" 2>/dev/null`,
    "  else",
    `    "$shell" -lc 'echo ${PATH_MARKER}; printenv PATH' </dev/null >"$out" 2>/dev/null`,
    "  fi",
    `  awk 'found { print; exit } $0 == "${PATH_MARKER}" { found = 1 }' "$out"`,
    '  rm -f "$out"',
    "}",
    "is_ours() {",
    '  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c <"$1")" -le 16384 ] && grep -qF -- "$marker" "$1"',
    "}",
    "installed_at() {",
    // SCIENT-FORK:START — Scient's command is scient.
    `  for candidate in "$local_bin/${COMMAND}" "$home_bin/${COMMAND}"; do`,
    // SCIENT-FORK:END
    '    if is_ours "$candidate"; then printf \'%s\\n\' "$candidate"; return 0; fi',
    "  done",
    "}",
    "on_path() {",
    '  case ":$2:" in *":$1:"*|*":$1/:"*) return 0 ;; esac',
    "  return 1",
    "}",
    "first_t3() {",
    "  saved_ifs=$IFS",
    "  IFS=:",
    "  set -f",
    "  for entry in $1; do",
    // SCIENT-FORK:START — Scient's command is scient.
    `    if [ -n "$entry" ] && [ -f "$entry/${COMMAND}" ] && [ -x "$entry/${COMMAND}" ]; then`,
    `      IFS=$saved_ifs; set +f; printf '%s\\n' "\${entry%/}/${COMMAND}"; return 0`,
    // SCIENT-FORK:END
    "    fi",
    "  done",
    "  IFS=$saved_ifs",
    "  set +f",
    "}",
    "report() {",
    "  path=$(login_path)",
    "  installed=$(installed_at)",
    '  first=$(first_t3 "$path")',
    "  printf 'distro:%s\\n' \"${WSL_DISTRO_NAME:-}\"",
    '  [ -z "$installed" ] || printf \'installed:%s\\n\' "$installed"',
    '  if [ -n "$first" ] && [ "$first" -ef "$installed" ]; then',
    "    printf 'onPath:1\\n'",
    '  elif [ -n "$first" ] && ! is_ours "$first"; then',
    "    printf 'shadowedBy:%s\\n' \"$first\"",
    "  fi",
    "}",
    "fail() {",
    "  report",
    "  printf 'error:%s\\n' \"$1\"",
    "  exit 3",
    "}",
    ...(action === "install"
      ? [
          "path=$(login_path)",
          "target=$(installed_at)",
          'first=$(first_t3 "$path")',
          'if [ -n "$first" ] && [ ! "$first" -ef "$target" ] && ! is_ours "$first"; then',
          // SCIENT-FORK:START — Scient's command is scient.
          `  fail "Another ${COMMAND} at $first runs first in a new terminal. Remove it, then install again."`,
          // SCIENT-FORK:END
          "fi",
          // SCIENT-FORK:START — Scient's command is scient.
          // Prefer a folder a new terminal already searches; never replace a scient the app did not write.
          'if [ -z "$target" ]; then',
          '  for dir in "$local_bin" "$home_bin"; do',
          `    if on_path "$dir" "$path" && [ ! -e "$dir/${COMMAND}" ] && [ ! -L "$dir/${COMMAND}" ]; then target="$dir/${COMMAND}"; break; fi`,
          "  done",
          "fi",
          'if [ -z "$target" ]; then',
          '  for dir in "$local_bin" "$home_bin"; do',
          `    if [ ! -e "$dir/${COMMAND}" ] && [ ! -L "$dir/${COMMAND}" ]; then target="$dir/${COMMAND}"; break; fi`,
          "  done",
          "fi",
          `[ -n "$target" ] || fail "Another ${COMMAND} command is already in ~/.local/bin and ~/bin."`,
          // SCIENT-FORK:END
          'staging="$target.$$.tmp"',
          'if ! { mkdir -p "${target%/*}" &&',
          `  printf '%s' ${shellQuote(LAUNCHER)} >"$staging" &&`,
          '  chmod 755 "$staging" && mv -f "$staging" "$target"; }; then',
          '  rm -f "$staging"',
          '  fail "Could not write $target."',
          "fi",
        ]
      : action === "uninstall"
        ? [
            // SCIENT-FORK:START — Scient's command is scient.
            `for candidate in "$local_bin/${COMMAND}" "$home_bin/${COMMAND}"; do`,
            // SCIENT-FORK:END
            '  if is_ours "$candidate"; then rm -f "$candidate" || fail "Could not remove $candidate."; fi',
            "done",
          ]
        : []),
    "report",
    "",
  ].join("\n");

export const parseWslCliCommandReport = (stdout: string): WslCliCommandReport => {
  const fields = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const separator = line.indexOf(":");
    if (separator > 0)
      fields.set(line.slice(0, separator), line.slice(separator + 1).replace(/\r$/, ""));
  }
  const field = (name: string) => {
    const value = fields.get(name);
    return value === undefined || value.length === 0 ? null : value;
  };
  return {
    distro: field("distro"),
    installedPath: field("installed"),
    onPath: fields.get("onPath") === "1",
    shadowedBy: field("shadowedBy"),
    error: field("error"),
  };
};
