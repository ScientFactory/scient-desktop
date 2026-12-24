// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- CI helper that installs test tools, not app code.
/**
 * CI only: installs one group of languages as a person would, `node <this> <group>`. The test must
 * find and run each one it names in SCIENT_TEST_RUN_TABLE_EXPECT. One that fails to install is a
 * warning and a row in the job summary, so lost coverage shows without failing on a package site.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

type Platform = "linux" | "darwin" | "win32";
/** A shell command that installs it, `true` for what GitHub's computers already have, or why not. */
type Install = string | { readonly skip: string };
/** By platform, with `darwin-x64` for what differs on Intel Macs. */
type Language = Partial<Record<Platform | "darwin-x64", Install>>;

const apt = (...names: ReadonlyArray<string>) =>
  `sudo apt-get install -y --no-install-recommends ${names.join(" ")}`;
const brew = (...names: ReadonlyArray<string>) => `brew install ${names.join(" ")}`;
const cask = (name: string) => `brew install --cask ${name}`;
/** Chocolatey's site fails now and then, as it did with a 503, so one more try after a pause. */
const choco = (...names: ReadonlyArray<string>) => {
  const install = `choco install -y --no-progress ${names.join(" ")}`;
  return `${install} || { sleep 30 && ${install}; }`;
};
const ALREADY = "true";

const ELAN_UNIX =
  "curl -sSfL https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain stable";
// `-File` cannot pass a true switch value, so this calls the script from `-Command`.
const ELAN_WINDOWS =
  "curl -sSfLo elan-init.ps1 https://raw.githubusercontent.com/leanprover/elan/master/elan-init.ps1 && powershell -ExecutionPolicy Bypass -Command './elan-init.ps1 -NoPrompt 1 -DefaultToolchain stable'";
/**
 * Versions are looked up at install time, so none go stale and the test meets today's download:
 * `github_asset OWNER/REPO PATTERN` is a file in the latest GitHub release, `github_version
 * OWNER/REPO` that release's version, and `newest URL PATTERN` the highest match on a file list.
 */
const LOOKUPS = [
  'github() { if [ -n "${GH_TOKEN:-}" ]; then curl -sSfL -H "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/$1/releases/latest"; else curl -sSfL "https://api.github.com/repos/$1/releases/latest"; fi; }',
  'github_asset() { github "$1" | grep -oE "https://[^\\"]*/$2\\"" | tr -d \'"\' | head -1; }',
  'github_version() { github "$1" | grep -oE \'"tag_name": *"v?[^"]+"\' | sed -E \'s/.*"v?([^"]+)"$/\\1/\'; }',
  'newest() { curl -sSfL "$1" | grep -oE "$2" | sort -uV | tail -1; }',
].join("\n");
/** A Windows installer, run unattended; its own file, since one still running keeps it locked. */
const windowsInstaller = (url: string, flags = "/S") =>
  [
    `url=${url}`,
    'file=$(basename "${url%/download}")',
    'curl -sSfLo "$file" "$url"',
    `{ MSYS_NO_PATHCONV=1 "./$file" ${flags} || { echo "installer exited $?"; false; }; }`,
  ].join(" && ");
/** Inno Setup installers, which take their own unattended flag. */
const innoInstaller = (url: string) =>
  windowsInstaller(url, "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART");
/** Adds a folder to the user's saved PATH, as a person following an unzip guide would. */
const addToUserPath = (folder: string) =>
  `powershell -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';${folder}', 'User')"`;
const SCALA_LINUX =
  "curl -sSfL https://github.com/VirtusLab/scala-cli/releases/latest/download/scala-cli-x86_64-pc-linux.gz | gzip -d > scala-cli && chmod +x scala-cli && sudo mv scala-cli /usr/local/bin/";
const CLOJURE_LINUX =
  "curl -sSfLO https://github.com/clojure/brew-install/releases/latest/download/linux-install.sh && chmod +x linux-install.sh && sudo ./linux-install.sh";
const NEXTFLOW_UNIX =
  "curl -sSfL https://get.nextflow.io | bash && sudo mv nextflow /usr/local/bin/";
/**
 * The workflow sets up a plain Python first, so pip installs into it. The version is looked up with
 * the workflow's token, since cmdstanpy's own lookup has none and meets GitHub's limit.
 */
const CMDSTAN =
  'python -m pip install cmdstanpy && python -m cmdstanpy.install_cmdstan --version "$(github_version stan-dev/cmdstan)" --cores 4';

const NO_WINDOWS = (name: string) => ({
  skip: `${name} has no Windows build; people run it through WSL, which is Linux`,
});

const GROUPS: Readonly<Record<string, Readonly<Record<string, Language>>>> = {
  compiled: {
    c: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    cpp: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    fortran: { linux: apt("gfortran"), darwin: brew("gcc"), win32: ALREADY },
    rust: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    // GitHub's Macs keep Go off PATH, so it comes the way people install it there.
    go: { linux: ALREADY, darwin: brew("go"), win32: ALREADY },
    java: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    kotlin: { linux: ALREADY, darwin: brew("kotlin"), win32: choco("kotlinc") },
    scala: {
      linux: SCALA_LINUX,
      darwin: brew("Virtuslab/scala-cli/scala-cli"),
      win32: choco("scala-cli"),
    },
    csharp: { linux: ALREADY, darwin: "dotnet --list-sdks", win32: ALREADY },
    fsharp: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    zig: {
      linux: "sudo snap install zig --classic --beta",
      darwin: brew("zig"),
      win32: choco("zig"),
    },
    nim: { linux: apt("nim"), darwin: brew("nim"), win32: choco("nim") },
  },
  scripts: {
    bash: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    powershell: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    javascript: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    typescript: {
      linux: "curl -fsSL https://deno.land/install.sh | sh -s -- -y",
      darwin: brew("deno"),
      win32: choco("deno"),
    },
    perl: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    ruby: { linux: ALREADY, darwin: ALREADY, win32: ALREADY },
    lua: { linux: apt("lua5.4"), darwin: brew("lua"), win32: choco("lua") },
    tcl: { linux: apt("tcl"), darwin: brew("tcl-tk"), win32: choco("magicsplat-tcl-tk") },
    sqlite: { linux: apt("sqlite3"), darwin: ALREADY, win32: choco("sqlite") },
    apl: {
      // Ubuntu has no GNU APL package, so this builds the GNU release.
      linux:
        'curl -sSfL "https://ftp.gnu.org/gnu/apl/$(newest https://ftp.gnu.org/gnu/apl/ "apl-[0-9.]+[0-9][.]tar[.]gz")" | tar -xz && cd apl-*/ && ./configure -q && make -s -j4 && sudo make -s install',
      darwin: brew("gnu-apl"),
      win32: { skip: "GNU APL has no Windows build, and Dyalog needs a sign-up to download" },
    },
    haskell: { linux: apt("ghc"), darwin: brew("ghc"), win32: choco("ghc") },
    ocaml: {
      linux: apt("ocaml-nox"),
      darwin: brew("ocaml"),
      win32: { skip: "OCaml on Windows builds its compiler through opam, about 20 minutes" },
    },
    // Clojure's own Windows tool is a PowerShell module, so Windows gets babashka, from its release.
    clojure: {
      linux: CLOJURE_LINUX,
      darwin: brew("clojure"),
      win32: [
        'curl -sSfLo bb.zip "$(github_asset babashka/babashka "babashka-[0-9.]+-windows-amd64[.]zip")"',
        'unzip -q bb.zip -d "$LOCALAPPDATA/babashka"',
        `powershell -NoProfile -Command "[Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path','User') + ';' + \\$env:LOCALAPPDATA + '\\babashka', 'User')"`,
      ].join(" && "),
    },
    "common-lisp": { linux: apt("sbcl"), darwin: brew("sbcl"), win32: choco("sbcl") },
    racket: { linux: apt("racket"), darwin: brew("minimal-racket"), win32: choco("racket") },
    elixir: { linux: apt("elixir"), darwin: brew("elixir"), win32: choco("elixir") },
    erlang: { linux: apt("erlang-nox"), darwin: brew("erlang"), win32: choco("erlang") },
    prolog: {
      linux: apt("swi-prolog-nox"),
      darwin: brew("swi-prolog"),
      win32: choco("swi-prolog"),
    },
  },
  math: {
    gp: {
      linux: apt("pari-gp"),
      darwin: brew("pari"),
      win32: { skip: "PARI's Windows installer does not finish unattended, so it waits for good" },
    },
    maxima: {
      linux: apt("maxima"),
      darwin: brew("maxima"),
      win32: choco("maxima"),
    },
    // Homebrew has no GAP, so this builds the release the way GAP's own guide says.
    gap: {
      linux: apt("gap"),
      darwin:
        'curl -sSfL "$(github_asset gap-system/gap "gap-[0-9.]+[0-9][.]tar[.]gz")" | tar -xz -C "$HOME" && cd "$HOME"/gap-*/ && ./configure -q && make -s -j4 && sudo ln -s "$PWD/gap" /usr/local/bin/gap',
      win32: NO_WINDOWS("GAP"),
    },
    macaulay2: {
      linux: apt("macaulay2"),
      // Homebrew asks people to trust a tap before it installs from it.
      darwin:
        "brew tap macaulay2/tap && brew trust macaulay2/tap && brew install macaulay2/tap/macaulay2",
      "darwin-x64": {
        skip: "Macaulay2 has no ready build for Intel Macs, and building it takes over 25 minutes",
      },
      win32: NO_WINDOWS("Macaulay2"),
    },
    singular: { linux: apt("singular"), darwin: brew("singular"), win32: NO_WINDOWS("Singular") },
    // Chocolatey's Coq is 8.13 and fails its own checksum; people use the Rocq Platform installer.
    coq: {
      linux: apt("coq"),
      darwin: brew("rocq"),
      win32: windowsInstaller(
        '"$(github_asset rocq-prover/platform "signed_Rocq-Platform-[^/]*-Windows-x86_64[.]exe")"',
      ),
    },
    lean: { linux: ELAN_UNIX, darwin: ELAN_UNIX, win32: ELAN_WINDOWS },
    agda: {
      linux: apt("agda-bin"),
      darwin: brew("agda"),
      win32: { skip: "Agda has no Windows installer; it builds from Haskell, about an hour" },
    },
  },
  lab: {
    // First: on Intel Macs Homebrew's headers, such as Octave's SUNDIALS, sit where compilers look,
    // and CmdStan's build takes them over its own.
    stan: { linux: CMDSTAN, darwin: CMDSTAN, win32: CMDSTAN },
    // Chocolatey's Octave points at a download GNU no longer serves.
    octave: {
      linux: apt("octave"),
      darwin: brew("octave"),
      win32: windowsInstaller(
        '"https://ftp.gnu.org/gnu/octave/windows/$(newest https://ftp.gnu.org/gnu/octave/windows/ "octave-[0-9.]+-w64-installer[.]exe")"',
      ),
    },
    gnuplot: { linux: apt("gnuplot-nox"), darwin: brew("gnuplot"), win32: choco("gnuplot") },
    minizinc: {
      linux: apt("minizinc"),
      darwin: cask("minizincide"),
      win32: innoInstaller(
        '"$(github_asset MiniZinc/MiniZincIDE "MiniZincIDE-[0-9.]+-x86_64-windows-setup[.]exe")"',
      ),
    },
    verilog: { linux: apt("iverilog"), darwin: brew("icarus-verilog"), win32: choco("iverilog") },
    // Homebrew disabled its GHDL, and GHDL builds for Apple Silicon only.
    vhdl: {
      linux: apt("ghdl"),
      darwin:
        // Unpacked whole, since GHDL finds its libraries beside its own folder.
        'curl -sSfL "$(github_asset ghdl/ghdl "ghdl-llvm-[0-9.]+-macos15-aarch64[.]tar[.]gz")" | sudo tar -xz -C /usr/local --strip-components 1',
      "darwin-x64": { skip: "GHDL publishes no Intel Mac build, and Homebrew disabled its own" },
      win32: [
        'curl -sSfLo ghdl.zip "$(github_asset ghdl/ghdl "ghdl-mcode-[0-9.]+-ucrt64[.]zip")"',
        "unzip -q ghdl.zip -d /c/ghdl",
        addToUserPath("C:\\\\ghdl\\\\bin"),
      ].join(" && "),
    },
    scilab: { linux: apt("scilab-cli"), darwin: cask("scilab"), win32: choco("scilab") },
    jags: {
      linux: apt("jags"),
      darwin: brew("jags"),
      // The newest major version's folder, then its newest installer.
      win32: windowsInstaller(
        '"$(j=https://sourceforge.net/projects/mcmc-jags/files/JAGS; m=$(newest "$j/" "JAGS/[0-9]+[.]x/"); f=$(newest "https://sourceforge.net/projects/mcmc-jags/files/${m}Windows/" "JAGS-[0-9.]+[0-9][.]exe"); echo "https://sourceforge.net/projects/mcmc-jags/files/${m}Windows/$f/download")"',
      ),
    },
    spss: {
      linux: apt("pspp"),
      darwin: { skip: "PSPP for macOS comes only through MacPorts, and SPSS needs a license" },
      win32: choco("pspp"),
    },
    nextflow: {
      linux: NEXTFLOW_UNIX,
      darwin: brew("nextflow"),
      win32: { skip: "Nextflow does not run on Windows, only through WSL" },
    },
    snakemake: {
      linux: "pipx install snakemake",
      darwin: brew("snakemake"),
      win32: "pipx install snakemake",
    },
    idl: {
      linux: apt("gnudatalanguage"),
      darwin: {
        skip: "GDL's own Apple Silicon build does not load on macOS 15 (duplicate LC_RPATH)",
      },
      // v1.1 is the latest stable Intel Mac image. The weekly binary links its builder's libomp.
      "darwin-x64": [
        'curl -sSfLo gdl.dmg "https://github.com/gnudatalanguage/gdl/releases/download/v1.1/gdl-macOS-x86_64-standard.dmg"',
        "hdiutil attach -nobrowse -mountpoint /Volumes/gdl gdl.dmg",
        // ditto copies an app the way the Finder does.
        'sudo ditto "/Volumes/gdl/GNU Data Language.app" "/Applications/GNU Data Language.app"',
        "hdiutil detach /Volumes/gdl",
      ].join(" && "),
      win32: { skip: "GDL publishes no Windows build, and IDL needs a license" },
    },
  },
  // Each is hundreds of megabytes or more, so they run on one computer. Their routes are the same
  // everywhere.
  heavy: {
    isabelle: {
      linux:
        // The Cambridge mirror, since the main server does not answer GitHub's computers.
        'curl -sSfL "https://www.cl.cam.ac.uk/research/hvg/Isabelle/dist/$(newest https://www.cl.cam.ac.uk/research/hvg/Isabelle/dist/ "Isabelle20[0-9]{2}(-[0-9]+)?_linux[.]tar[.]gz")" | tar -xz -C "$HOME"',
    },
    sage: {
      linux:
        'curl -sSfL https://micro.mamba.pm/install.sh | bash && "$HOME/.local/bin/micromamba" create -y -n sage -c conda-forge sage',
    },
    // Not the snap: it cannot read files outside the home folder.
    root: {
      linux:
        'curl -sSfL https://micro.mamba.pm/install.sh | bash && "$HOME/.local/bin/micromamba" create -y -n root -c conda-forge root',
    },
    "imagej-macro": {
      linux:
        'curl -sSfLo fiji.zip https://downloads.imagej.net/fiji/latest/fiji-latest-linux64-jdk.zip && unzip -q fiji.zip -d "$HOME"',
    },
    netlogo: {
      linux:
        'curl -sSfL "$(github_asset NetLogo/NetLogo "NetLogo-[0-9.]+-64[.]tgz")" | tar -xz -C "$HOME"',
    },
    modelica: {
      linux: [
        "curl -fsSL https://build.openmodelica.org/apt/openmodelica.asc | sudo gpg --dearmor -o /usr/share/keyrings/openmodelica-keyring.gpg",
        'echo "deb [arch=amd64 signed-by=/usr/share/keyrings/openmodelica-keyring.gpg] https://build.openmodelica.org/apt $(lsb_release -cs) stable" | sudo tee /etc/apt/sources.list.d/openmodelica.list',
        "sudo apt-get update -q",
        apt("omc"),
      ].join(" && "),
    },
  },
};

/** Where installers put commands for a new terminal. Scient reads the same login PATH. */
const PROFILE_PATHS = ["~/.elan/bin", "~/.deno/bin", "~/.local/bin"];

const group = process.argv[2] ?? "";
const languages = GROUPS[group];
if (languages === undefined) {
  throw new Error(`Name a group: ${Object.keys(GROUPS).join(", ")}.`);
}
const platform = NodeProcess.platform as Platform;
const home = NodeOS.homedir();
const append = (variable: string, text: string) => {
  const target = process.env[variable];
  if (target) NodeFS.appendFileSync(target, text);
};

if (platform === "linux") {
  NodeChildProcess.execSync("sudo apt-get update -q", { stdio: "inherit" });
}

// Every download retries what fails for a moment, and gives up on a server that never answers.
const curlHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "curl-"));
NodeFS.writeFileSync(
  NodePath.join(curlHome, ".curlrc"),
  "retry = 3\nretry-all-errors\nconnect-timeout = 30\n",
);

const installed: Array<string> = [];
const failed: Array<string> = [];
const rows: Array<string> = [];
for (const [languageId, ways] of Object.entries(languages)) {
  const way =
    (platform === "darwin" && NodeProcess.arch === "x64" ? ways["darwin-x64"] : undefined) ??
    ways[platform];
  if (way === undefined) {
    rows.push(`| ${languageId} | Tested on another computer |`);
    continue;
  }
  if (typeof way !== "string") {
    rows.push(`| ${languageId} | Not tested: ${way.skip} |`);
    continue;
  }
  console.log(`::group::Install ${languageId}`);
  const result = NodeChildProcess.spawnSync("bash", ["-c", `${LOOKUPS}\n${way}`], {
    stdio: "inherit",
    // The slowest install that works takes about six minutes; a stuck installer stops here.
    timeout: 15 * 60_000,
    env: {
      ...NodeProcess.env,
      CURL_HOME: curlHome,
      HOMEBREW_NO_AUTO_UPDATE: "1",
      HOMEBREW_NO_INSTALL_CLEANUP: "1",
    },
  });
  console.log("::endgroup::");
  if (result.status === 0) {
    installed.push(languageId);
    rows.push(`| ${languageId} | Installed |`);
  } else {
    failed.push(languageId);
    rows.push(`| ${languageId} | Could not install |`);
    console.log(`::error::Could not install ${languageId} with: ${way}`);
  }
}

const paths = PROFILE_PATHS.map((place) => place.replace("~", home));
if (platform === "win32") {
  // An app started after an install sees the PATH the installer saved, not this shell's.
  const saved = NodeChildProcess.execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
    ],
    { encoding: "utf8" },
  );
  paths.push(...saved.trim().split(";").filter(Boolean));
}
// Only what installs added: GitHub puts these first, and the saved PATH also holds Windows'
// WindowsApps, whose bash is the WSL launcher and would replace Git Bash for the next steps.
const separator = platform === "win32" ? ";" : ":";
const key = (place: string) =>
  platform === "win32" ? place.toLowerCase().replace(/\\$/u, "") : place;
const current = new Set((NodeProcess.env.PATH ?? "").split(separator).map(key));
const added = [...new Set(paths)].filter(
  (place) =>
    !current.has(key(place)) && !/\\WindowsApps\\?$/iu.test(place) && NodeFS.existsSync(place),
);
append("GITHUB_PATH", `${added.join("\n")}\n`);
append("GITHUB_ENV", `SCIENT_TEST_RUN_TABLE_EXPECT=${installed.join(",")}\n`);
append("GITHUB_ENV", `SCIENT_RUN_LANGUAGES_NOT_INSTALLED=${failed.join(",")}\n`);
append(
  "GITHUB_STEP_SUMMARY",
  `### ${group} on ${platform} ${NodeProcess.arch}\n\n| Language | Install |\n| --- | --- |\n${rows.join("\n")}\n`,
);
