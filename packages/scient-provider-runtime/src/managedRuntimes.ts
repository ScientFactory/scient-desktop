import {
  ManagedProviderRuntime,
  type ManagedProviderRuntimeDependencies,
} from "./managedProviderRuntime.ts";

type Dependencies = Partial<ManagedProviderRuntimeDependencies>;

export class ManagedClaudeRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "claude", displayName: "Claude" }, dependencies);
  }
}

export class ManagedCodexRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "codex", displayName: "Codex" }, dependencies);
  }
}

export class ManagedCursorRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "cursor", displayName: "Cursor" }, dependencies);
  }
}

export class ManagedDroidRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "droid", displayName: "Droid" }, dependencies);
  }
}

export class ManagedGrokRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "grok", displayName: "Grok" }, dependencies);
  }
}

export class ManagedPiRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "pi", displayName: "Pi" }, dependencies);
  }
}

export class ManagedAntigravityRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "antigravity", displayName: "Antigravity" }, dependencies);
  }
}

export class ManagedMuseRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(baseDir, { providerDirectory: "muse", displayName: "Muse Code" }, dependencies);
  }
}

export class ManagedScientAgentRuntime extends ManagedProviderRuntime {
  constructor(baseDir: string, dependencies?: Dependencies) {
    super(
      baseDir,
      { providerDirectory: "scient-agent", displayName: "Scient Agent" },
      dependencies,
    );
  }
}
