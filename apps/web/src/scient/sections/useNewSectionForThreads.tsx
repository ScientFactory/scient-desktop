import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadSection, ThreadSectionProjectRef } from "@t3tools/contracts/settings";
import { msg, useMessages } from "gt-react";
import { type ReactNode, useState } from "react";

import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { readThreadShell } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useThreadSectionActions } from "./actions";
import { useThreadSectionCatalogs } from "./catalog";
import type { SectionRef } from "./logic";
import type { SectionOrigin } from "@t3tools/shared/threadSectionCatalog";
import { NewSectionPopover, type SectionCreateAnchor } from "./NewSectionPopover";
import { SectionPickerPopover } from "./SectionPickerPopover";
import { readSidebarSectionScope } from "./sidebarScope";

/**
 * What a section created on `environmentId` for `threadRefs` (all on that
 * environment) records: the environment once it holds threads, and as the
 * projects it was created for, their projects plus the sidebar's selected
 * project (`scopeProjectRefs`, null under All projects) on that environment.
 */
function sectionOriginForThreads(
  environmentId: EnvironmentId,
  threadRefs: readonly ScopedThreadRef[],
  scopeProjectRefs: readonly ThreadSectionProjectRef[] | null,
): SectionOrigin {
  const threadProjects = threadRefs.flatMap((ref) => {
    const projectId = readThreadShell(ref)?.projectId ?? null;
    return projectId === null ? [] : [{ environmentId: ref.environmentId, projectId }];
  });
  return {
    environmentIds: threadRefs.length > 0 ? [environmentId] : [],
    createdInProjects: [
      ...(scopeProjectRefs ?? []).filter((ref) => ref.environmentId === environmentId),
      ...threadProjects,
    ],
  };
}

/** The sections one creation made, and the environments where it failed. */
export interface CreatedSections {
  readonly created: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly section: ThreadSection;
  }>;
  readonly failedEnvironmentIds: readonly EnvironmentId[];
}

/**
 * Create separately for each selected environment and file nothing where creation failed. With no
 * threads, use environmentId; filing failures and Undo remain the filing operation's
 * responsibility.
 */
export async function createSectionAndFile(input: {
  readonly name: string;
  readonly threadRefs: readonly ScopedThreadRef[];
  readonly scopeProjectRefs: readonly ThreadSectionProjectRef[] | null;
  /** Where a section without threads is created; null when there is nowhere. */
  readonly environmentId: EnvironmentId | null;
  readonly create: (
    environmentId: EnvironmentId,
    name: string,
    origin: SectionOrigin,
  ) => Promise<ThreadSection | null>;
  readonly moveThreadsToSection: (
    threadRefs: readonly ScopedThreadRef[],
    section: SectionRef,
  ) => Promise<boolean>;
}): Promise<CreatedSections> {
  const byEnvironment = new Map<EnvironmentId, ScopedThreadRef[]>();
  for (const ref of input.threadRefs) {
    const refs = byEnvironment.get(ref.environmentId) ?? [];
    refs.push(ref);
    byEnvironment.set(ref.environmentId, refs);
  }
  if (byEnvironment.size === 0 && input.environmentId !== null) {
    byEnvironment.set(input.environmentId, []);
  }
  const results = await Promise.all(
    [...byEnvironment].map(async ([environmentId, threadRefs]) => {
      const section = await input.create(
        environmentId,
        input.name,
        sectionOriginForThreads(environmentId, threadRefs, input.scopeProjectRefs),
      );
      if (section !== null && threadRefs.length > 0) {
        await input.moveThreadsToSection(threadRefs, { environmentId, sectionId: section.id });
      }
      return { environmentId, section };
    }),
  );
  return {
    created: results.flatMap(({ environmentId, section }) =>
      section === null ? [] : [{ environmentId, section }],
    ),
    failedEnvironmentIds: results.flatMap(({ environmentId, section }) =>
      section === null ? [environmentId] : [],
    ),
  };
}

/**
 * Where a section without threads goes by default: the environment of the
 * sidebar's selected project when it has one, else the first catalog (the
 * primary environment's, when it stores sections).
 */
function defaultSectionEnvironment(
  candidates: readonly EnvironmentId[],
  scopeProjectRefs: readonly ThreadSectionProjectRef[] | null,
): EnvironmentId | null {
  const scoped = new Set((scopeProjectRefs ?? []).map((ref) => ref.environmentId));
  if (scoped.size === 1) {
    const [only] = scoped;
    const match = candidates.find((environmentId) => environmentId === only);
    if (match !== undefined) return match;
  }
  return candidates[0] ?? null;
}

/**
 * Move to section from a thread menu opens the section picker, which files the
 * threads into a section or creates one by name. The sidebar's New section
 * starts one empty and asks which environment holds it when several can.
 */
export function useNewSectionForThreads(
  options: {
    readonly onCreated?: (section: SectionRef) => void;
  } = {},
): {
  readonly request: (threadRefs: readonly ScopedThreadRef[], anchor: SectionCreateAnchor) => void;
  readonly popover: ReactNode;
  readonly close: () => void;
} {
  const m = useMessages();
  const { catalogs, create } = useThreadSectionCatalogs();
  const { moveThreadsToSection } = useThreadSectionActions();
  const { environments } = useEnvironments();
  // Keep the origin through dismissal so positioning and return focus can finish.
  const [pending, setPending] = useState<{
    readonly open: boolean;
    readonly threadRefs: readonly ScopedThreadRef[];
    readonly anchor: SectionCreateAnchor;
    readonly environmentId: EnvironmentId | null;
  } | null>(null);
  const [requestKey, setRequestKey] = useState(0);

  const candidates = catalogs.map((catalog) => catalog.environmentId);
  const environmentChoices = candidates.map((environmentId) => ({
    environmentId,
    label:
      environments.find((environment) => environment.environmentId === environmentId)?.label ??
      environmentId,
  }));

  const request = (threadRefs: readonly ScopedThreadRef[], anchor: SectionCreateAnchor) => {
    setRequestKey((key) => key + 1);
    setPending({
      open: true,
      threadRefs,
      anchor,
      environmentId:
        threadRefs.length > 0
          ? null
          : defaultSectionEnvironment(candidates, readSidebarSectionScope()),
    });
  };

  const submit = async (name: string) => {
    const threadRefs = pending?.threadRefs ?? [];
    const result = await createSectionAndFile({
      name,
      threadRefs,
      scopeProjectRefs: readSidebarSectionScope(),
      environmentId: pending?.environmentId ?? null,
      create,
      moveThreadsToSection,
    });
    for (const { environmentId, section } of result.created) {
      options.onCreated?.({ environmentId, sectionId: section.id });
    }
    if (result.created.length > 0 && result.failedEnvironmentIds.length > 0) {
      const labels = result.failedEnvironmentIds.map(
        (environmentId) =>
          environmentChoices.find((choice) => choice.environmentId === environmentId)?.label ??
          environmentId,
      );
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Section not created everywhere")),
          description: m(
            msg`Could not create it on ${{ computers: labels.join(", ") }}. Those threads were not moved.`,
          ),
        }),
      );
    }
    return result.created.length > 0;
  };

  const pickEnvironment =
    pending !== null && pending.threadRefs.length === 0 && environmentChoices.length > 1;
  const onOpenChange = (open: boolean) => {
    if (!open)
      setPending((current) =>
        current && current === pending ? { ...current, open: false } : current,
      );
  };

  return {
    request,
    close: () => setPending((current) => (current ? { ...current, open: false } : current)),
    popover:
      pending !== null && pending.threadRefs.length > 0 ? (
        <SectionPickerPopover
          open={pending.open}
          requestKey={requestKey}
          threadRefs={pending.threadRefs}
          anchor={pending.anchor}
          onOpenChange={onOpenChange}
          onMove={(section) => void moveThreadsToSection(pending.threadRefs, section)}
          onCreate={submit}
        />
      ) : (
        <NewSectionPopover
          open={pending?.open ?? false}
          requestKey={requestKey}
          threadCount={pending?.threadRefs.length ?? 0}
          anchor={pending?.anchor ?? null}
          environmentPicker={
            pickEnvironment
              ? {
                  choices: environmentChoices,
                  value: pending.environmentId,
                  onChange: (environmentId) =>
                    setPending((current) => (current ? { ...current, environmentId } : current)),
                }
              : null
          }
          onOpenChange={onOpenChange}
          onSubmit={submit}
        />
      ),
  };
}
