import type { ScientLatexToolchainReport } from "@t3tools/contracts/scientLatex";
import { compilerSelection } from "../latexCompiler";
import { useEffect, useEffectEvent, useState } from "react";
import { createMarkdownPersistenceTransport } from "../../markdownEditor/persistence/markdownPersistenceTransport";
import { markdownPersistenceRegistry } from "../../markdownEditor/persistence/markdownPersistenceRegistry";
import { readLatexToolchain } from "../client";
import type { LatexBuildTarget } from "../latexBuildStore";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

class RootRevision {
  readonly #text: string | null;
  constructor(text: string | null) {
    this.#text = text;
  }
  matches(other: RootRevision) {
    return this.#text === other.#text;
  }
}

/** Read the root and environment capabilities without acquiring another document writer. */
export function useLatexDocumentCompiler(input: {
  target: LatexBuildTarget | null;
  selectedPath: string;
  selectedSource: string;
  refreshKey: unknown;
  offline: boolean;
  report?: ScientLatexToolchainReport | null;
}) {
  const { target } = input;
  const key =
    target === null ? null : `${target.environmentId}\0${target.cwd}\0${target.relativePath}`;
  const environmentId = target?.environmentId ?? null;
  const [root, setRoot] = useState<{
    key: string;
    source: string | null;
    error: string | null;
  } | null>(null);
  const [capabilities, setCapabilities] = useState<{
    environmentId: string;
    report: ScientLatexToolchainReport | null;
    error: string | null;
  } | null>(null);

  // A refresh key change re-reads the root with the same target.
  const watchRoot = useEffectEvent((..._changes: readonly unknown[]) => {
    if (!target || key === null || target.relativePath === input.selectedPath) return;
    let disposed = false;
    let sequence = 0;
    const transport = createMarkdownPersistenceTransport(target);
    const update = async () => {
      sequence += 1;
      const issued = sequence;
      try {
        const disk = await transport.read();
        if (disposed || issued !== sequence) return;
        const owned = markdownPersistenceRegistry.getTargetSnapshot(target);
        setRoot({
          key,
          source: disk.truncated ? null : (owned?.draftSource ?? disk.source),
          error: disk.truncated
            ? m(msg("The root document was only partially read. Open it to review its compiler."))
            : null,
        });
      } catch (error) {
        if (!disposed && issued === sequence)
          setRoot({
            key,
            source: null,
            error:
              error instanceof Error ? error.message : m(msg("Could not read the root document.")),
          });
      }
    };
    void update();
    const stop = transport.subscribe({
      hint: () => {
        void update();
      },
      connected: (connected) => {
        if (connected) void update();
      },
    });
    const stopOwned = markdownPersistenceRegistry.subscribe(() => {
      const owned = markdownPersistenceRegistry.getTargetSnapshot(target);
      if (owned) setRoot({ key, source: owned.draftSource, error: null });
    });
    return () => {
      disposed = true;
      stop();
      stopOwned();
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the compile root over the environment connection when the target or refresh key changes
  useEffect(
    () => watchRoot(target, key, input.selectedPath, input.refreshKey),
    [target, key, input.selectedPath, input.refreshKey],
  );

  // A refresh key change reads capabilities again for the same environment.
  const readCapabilities = useEffectEvent((..._changes: readonly unknown[]) => {
    if (environmentId === null || input.offline || input.report != null) return;
    let disposed = false;
    void (async () => {
      try {
        const report = await readLatexToolchain(environmentId, { refresh: false });
        if (!disposed) setCapabilities({ environmentId, report, error: null });
      } catch (error) {
        if (!disposed)
          setCapabilities({
            environmentId,
            report: null,
            error:
              error instanceof Error
                ? error.message
                : m(msg("Compiler availability could not be checked.")),
          });
      }
    })();
    return () => {
      disposed = true;
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads toolchain capabilities over the environment connection when the refresh key changes
  useEffect(
    () => readCapabilities(environmentId, input.offline, input.refreshKey, input.report),
    [environmentId, input.offline, input.refreshKey, input.report],
  );

  const currentRoot = root?.key === key ? root : null;
  const currentCapabilities = capabilities?.environmentId === environmentId ? capabilities : null;
  const source =
    target?.relativePath === input.selectedPath
      ? input.selectedSource
      : (currentRoot?.source ?? null);
  // A pending build must still refer to the exact root revision after installation.
  return {
    ...compilerSelection(source),
    rootRevision: new RootRevision(source),
    sourceError: currentRoot?.error ?? null,
    report: input.report ?? currentCapabilities?.report ?? null,
    capabilityError: input.report != null ? null : (currentCapabilities?.error ?? null),
  };
}
