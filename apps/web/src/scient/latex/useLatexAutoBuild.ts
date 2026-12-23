import { useEffect, useRef } from "react";
import {
  DEFAULT_LATEX_COMPILATION,
  LATEX_AUTO_COMPILE_DELAY_MS,
  type LatexCompilationMode,
} from "./latexCompilation";

/** Schedule a settled document; the existing build coordinator owns execution and reruns. */
export function useLatexAutoBuild(input: {
  mode?: LatexCompilationMode;
  documentKey?: string;
  visible: boolean;
  needsBuild: boolean;
  blocked: boolean;
  busy: boolean;
  toolchainReady: boolean;
  sourceKey: string;
  inputPending?: () => boolean;
  requestBuild: () => void;
}) {
  const {
    visible,
    needsBuild,
    blocked,
    busy,
    toolchainReady,
    sourceKey,
    inputPending,
    requestBuild,
    documentKey,
  } = input;
  const mode = input.mode ?? DEFAULT_LATEX_COMPILATION;
  const attempted = useRef<string | null>(null);
  const wasVisible = useRef(false);
  const openingPending = useRef(false);
  const policy = useRef("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the auto-build policy against the compiler connection, resetting attempt tracking on policy or visibility changes
  useEffect(() => {
    const nextPolicy = `${documentKey ?? ""}\0${mode}`;
    if (policy.current !== nextPolicy) {
      policy.current = nextPolicy;
      attempted.current = null;
      wasVisible.current = false;
      openingPending.current = false;
    }
    const opening = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (mode === "manual") return;
    if (mode === "on-save" && !visible) {
      attempted.current = null;
      openingPending.current = false;
      return;
    }
    if (mode === "on-save" && opening) {
      attempted.current = null;
      openingPending.current = true;
    }
    if (!needsBuild && !blocked && !busy) {
      openingPending.current = false;
      // A later outside edit can make this PDF stale without changing the selected file.
      attempted.current = null;
    }
    if (
      (mode === "on-save" && !openingPending.current) ||
      !needsBuild ||
      blocked ||
      busy ||
      !toolchainReady ||
      attempted.current === sourceKey
    )
      return;
    // The editor reports the first keystroke synchronously, before the
    // blocked prop paints. Keep the opening request if the edit is undone
    // within that frame and React never observes a blocked transition.
    const build = () => {
      if (inputPending?.()) {
        timer = setTimeout(build, LATEX_AUTO_COMPILE_DELAY_MS);
        return;
      }
      openingPending.current = false;
      attempted.current = sourceKey;
      requestBuild();
    };
    let timer = setTimeout(build, mode === "auto" ? LATEX_AUTO_COMPILE_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [
    visible,
    mode,
    documentKey,
    needsBuild,
    blocked,
    busy,
    toolchainReady,
    sourceKey,
    inputPending,
    requestBuild,
  ]);
}
