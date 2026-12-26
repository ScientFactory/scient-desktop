import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientSourceSavePageRequest } from "@t3tools/contracts/scientSources";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import {
  initializeScientProjectForOpening,
  inspectScientProjectForOpening,
  scientProjectFolderName,
} from "~/lib/scientProjectInitialization";
import { readPreparedConnection } from "~/state/session";

import { saveScientSourcePage } from "./client";

const HOST = {
  inspect: inspectScientProjectForOpening,
  initialize: initializeScientProjectForOpening,
  save: saveScientSourcePage,
};

/** What a paper's card offers: a paper only in the personal Library can join this project. */
export function paperLibraryAction(
  record: { readonly pinned?: boolean | undefined } | null,
  project: { readonly isScratch?: true } | null,
): "save" | "add-to-project" | "open" {
  if (!record) return "save";
  // A thread without a project has nothing to add a paper to.
  return record.pinned === false && !project?.isScratch ? "add-to-project" : "open";
}

/**
 * Saves a page to the Library, first setting up a folder that is not a Scient project yet: the
 * Library cannot list or open anything beside a thread without one.
 */
export async function savePageToLibrary(
  input: {
    readonly environmentId: EnvironmentId;
    readonly root: string;
    readonly project: { readonly title: string; readonly isScratch?: true } | null;
    readonly page: ScientSourceSavePageRequest["page"];
    /** The page comes from a link, not from a tab that shows it. */
    readonly link?: true;
    readonly m: MessageResolver;
  },
  prepared = readPreparedConnection(input.environmentId),
  host = HOST,
) {
  const { environmentId, root, project, page, m } = input;
  if (!prepared) throw new Error(m(msg("This environment is not connected.")));
  const scratch = project?.isScratch === true;
  let setUp = false;
  let folder: Awaited<ReturnType<typeof inspectScientProjectForOpening>> = await host.inspect(
    prepared,
    root,
  );
  if (folder.state !== "initialized" && folder.canInitialize) {
    folder = await host.initialize({
      prepared,
      root,
      title: project?.title ?? scientProjectFolderName(root),
    });
    setUp = true;
  }
  if (folder.state !== "initialized") {
    throw new Error(
      folder.issues[0]?.message ?? m(msg("Scient will not change conflicting files.")),
    );
  }
  // The scratch folder is not a project a person chose: the paper goes to the Library alone.
  const saved = await host.save(environmentId, {
    root,
    page,
    ...(input.link ? { link: true } : {}),
    ...(scratch ? { pin: false } : {}),
  });
  return { saved, setUp: setUp && !scratch };
}
