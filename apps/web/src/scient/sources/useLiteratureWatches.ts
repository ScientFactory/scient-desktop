import type {
  EnvironmentId,
  ScientLiteratureWatchChange,
  ScientLiteratureWatchChangeResult,
  ScientLiteratureWatchCreateRequest,
  ScientLiteratureWatchCreateResult,
  ScientLiteratureWatchResult,
  ScientLiteratureWatchesResult,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "../../components/ui/toast";
import { useLiveRefresh } from "../../hooks/useLiveRefresh";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  changeLiteratureWatch,
  createLiteratureWatch,
  readLiteratureWatch,
  readLiteratureWatches,
} from "./client";
import { scientSourcesErrorMessage } from "./errorMessage";
import { useCanChangeLibrary } from "./sourcesCommands";
import { useRefreshAfterAgentTurns } from "./useRefreshAfterAgentTurns";

const RUNNING_POLL_MS = 5_000;

const message = (error: unknown) => scientSourcesErrorMessage(error, import.meta.env.DEV);

/** The Library's watches list, for the Library tab badge and the Watches sidebar. */
export function useLiteratureWatchList(input: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly enabled?: boolean;
}) {
  const enabled = input.enabled !== false;
  const key = `${input.environmentId}\u0000${input.root}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly list: ScientLiteratureWatchesResult | null;
    readonly error: string | null;
  }>({ key, list: null, error: null });
  const latest = useRef(0);
  const read = useStableCallback((environmentId: EnvironmentId, root: string) => {
    const request = ++latest.current;
    const requestKey = `${environmentId}\u0000${root}`;
    return readLiteratureWatches(environmentId, { root }).then(
      (next) => {
        if (request === latest.current) setState({ key: requestKey, list: next, error: null });
      },
      (cause: unknown) => {
        if (request !== latest.current) return;
        setState((previous) => ({
          key: requestKey,
          list: previous.key === requestKey ? previous.list : null,
          error: message(cause),
        }));
      },
    );
  });
  const reload = useStableCallback(() =>
    enabled ? read(input.environmentId, input.root) : Promise.resolve(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Library's watches when enabled
  useEffect(() => {
    if (!enabled) return;
    void read(input.environmentId, input.root);
    return () => {
      latest.current += 1;
    };
  }, [enabled, input.environmentId, input.root, read]);

  useLiveRefresh(
    () => {
      if (enabled) void reload();
    },
    { key: `scient-literature-watches:${input.environmentId}:${input.root}` },
  );
  useRefreshAfterAgentTurns(input.environmentId, () => {
    if (enabled) void reload();
  });

  const create = async (
    payload: Omit<ScientLiteratureWatchCreateRequest, "root">,
    failureTitle: string,
  ): Promise<ScientLiteratureWatchCreateResult | null> => {
    const result = await createLiteratureWatch(input.environmentId, {
      root: input.root,
      ...payload,
    }).catch((cause: unknown) => {
      toastManager.add({ type: "error", title: failureTitle, description: message(cause) });
      return null;
    });
    if (result) await reload();
    return result;
  };

  const current = state.key === key;
  return {
    list: current ? state.list : null,
    error: current ? state.error : null,
    reload,
    create,
  };
}

export type LiteratureWatchList = ReturnType<typeof useLiteratureWatchList>;
type Watch = ScientLiteratureWatchResult["watch"];

export function useLiteratureWatch(input: {
  readonly environmentId: EnvironmentId;
  readonly root: string;
  readonly watchId: string | null;
  readonly briefingId: string | null;
  readonly onListChanged: () => void;
}) {
  const [watch, setWatch] = useState<Watch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const canChange = useCanChangeLibrary(input.environmentId);
  const latest = useRef(0);
  const shown = useRef<{ watchId: string | null; briefingId: string | null }>({
    watchId: null,
    briefingId: null,
  });
  const reading = useRef(false);

  const reload = useStableCallback(async (watchId: string, briefingId: string | null) => {
    if (shown.current.watchId !== watchId) return;
    const request = ++latest.current;
    reading.current = true;
    const landed = () =>
      request === latest.current &&
      shown.current.watchId === watchId &&
      shown.current.briefingId === briefingId;
    return readLiteratureWatch(input.environmentId, {
      root: input.root,
      watchId,
      ...(briefingId ? { briefingId } : {}),
    })
      .then(
        (next) => {
          if (!landed()) return;
          setWatch(next.watch);
          setError(null);
        },
        (cause: unknown) => {
          if (landed()) setError(message(cause));
        },
      )
      .finally(() => {
        if (request === latest.current) reading.current = false;
      });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected watch and briefing from the server
  useEffect(() => {
    shown.current = { watchId: input.watchId, briefingId: input.briefingId };
    if (input.watchId) void reload(input.watchId, input.briefingId);
    else latest.current += 1;
  }, [input.watchId, input.briefingId, reload]);

  useLiveRefresh(
    () => {
      if (input.watchId) void reload(input.watchId, input.briefingId);
    },
    {
      key: `scient-literature-watch:${input.environmentId}:${input.root}:${input.watchId}:${input.briefingId}`,
    },
  );
  useRefreshAfterAgentTurns(input.environmentId, () => {
    if (input.watchId) void reload(input.watchId, input.briefingId);
  });

  const onListChanged = useStableCallback(input.onListChanged);
  const running = input.watchId !== null && watch?.watchId === input.watchId && watch.running;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls running watch until it publishes
  useEffect(() => {
    if (!running || !input.watchId) return;
    const watchId = input.watchId;
    const briefingId = input.briefingId;
    const timer = setInterval(() => {
      if (!reading.current) void reload(watchId, briefingId).then(onListChanged);
    }, RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [running, input.watchId, input.briefingId, reload, onListChanged]);

  const change = async (
    key: string,
    action: ScientLiteratureWatchChange,
    failureTitle: string,
  ): Promise<ScientLiteratureWatchChangeResult | null> => {
    if (!input.watchId) return null;
    const watchId = input.watchId;
    const briefingId = input.briefingId;
    setPending(key);
    const result = await changeLiteratureWatch(input.environmentId, {
      root: input.root,
      watchId,
      change: action,
    }).catch((cause: unknown) => {
      toastManager.add({ type: "error", title: failureTitle, description: message(cause) });
      return null;
    });
    setPending(null);
    if (action.action !== "delete") await reload(watchId, briefingId);
    input.onListChanged();
    return result;
  };

  return {
    watch: input.watchId && watch?.watchId === input.watchId ? watch : null,
    error,
    pending,
    canChange,
    change,
  };
}
