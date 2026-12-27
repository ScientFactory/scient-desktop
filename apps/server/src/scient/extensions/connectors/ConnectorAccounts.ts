/**
 * Several connections to one address (accounts of one hosted service) and the connection each
 * project chose. A project's choice withholds every other connection to that address from it, and
 * it stays while the chosen one is off, signed out or removed, so nothing falls back to another.
 */
import type { ConnectorSummary } from "@t3tools/contracts/scient/extensions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";

import type {
  ConnectorProjectChoice,
  ConnectorRecord,
  ConnectorStateData,
} from "./ConnectorStateStore.ts";

type Addressed = Pick<ConnectorRecord, "connectorId" | "url">;

/** What choices are read against: the choices, live connectors and those kept for Undo. */
export interface ConnectorChoiceView {
  readonly choices: ReadonlyArray<ConnectorProjectChoice>;
  readonly records: ReadonlyArray<Addressed>;
}

export const choiceViewOf = (state: ConnectorStateData): ConnectorChoiceView => ({
  choices: state.projectChoices ?? [],
  records: [...state.connectors, ...(state.removed ?? []).map((entry) => entry.record)],
});

/** Labels compare without case; unlabelled connections share one empty label. */
const accountKeyOf = (record: Pick<ConnectorRecord, "accountLabel">) =>
  record.accountLabel?.trim().toLowerCase() ?? "";

/**
 * The live connection a new one would duplicate. A plain add refuses any connection to its
 * address; a labelled add, or an Undo, refuses only one to that address with the same label.
 */
export const duplicateConnection = (
  connectors: ReadonlyArray<ConnectorRecord>,
  record: Pick<ConnectorRecord, "url" | "accountLabel">,
  mode: "add" | "restore",
): ConnectorRecord | undefined =>
  connectors.find(
    (existing) =>
      existing.url === record.url &&
      ((mode === "add" && record.accountLabel === undefined) ||
        accountKeyOf(existing) === accountKeyOf(record)),
  );

/** The base a labelled connection's server name is made from (`gmail-work`). */
export const serverNameBaseOf = (displayName: string, accountLabel: string | undefined) =>
  accountLabel === undefined ? displayName : `${displayName} ${accountLabel}`;

/** A move must preserve the exclusion at both paths, even after Undo expires. */
const addressesOf = (choice: ConnectorProjectChoice, records: ReadonlyArray<Addressed>) => {
  const chosen = records.find((record) => record.connectorId === choice.connectorId);
  return [choice.url, ...(choice.movedTo ?? []), ...(chosen ? [chosen.url] : [])];
};

export const choicesAfterMove = (view: ConnectorChoiceView, previous: Addressed, url: string) =>
  view.choices.map((choice) => {
    const covered = addressesOf(choice, view.records);
    if (!covered.includes(previous.url) || covered.includes(url)) return choice;
    return { ...choice, movedTo: [...(choice.movedTo ?? []), url] };
  });

const coversService = (
  choice: ConnectorProjectChoice,
  record: Addressed,
  records: ReadonlyArray<Addressed>,
) => choice.connectorId === record.connectorId || addressesOf(choice, records).includes(record.url);

/** Whether `projectId` chose another connection to this one's address. */
export const isWithheldIn = (
  record: Addressed,
  projectId: ProjectId | undefined,
  view: ConnectorChoiceView,
): boolean =>
  projectId !== undefined &&
  view.choices.some(
    (choice) =>
      choice.projectId === projectId &&
      choice.connectorId !== record.connectorId &&
      addressesOf(choice, view.records).includes(record.url),
  );

export const choiceFieldsOf = (
  record: Addressed,
  view: ConnectorChoiceView,
): Pick<ConnectorSummary, "chosenIn" | "withheldIn"> => {
  const chosenIn = [
    ...new Set(
      view.choices
        .filter((choice) => choice.connectorId === record.connectorId)
        .map((choice) => choice.projectId),
    ),
  ];
  const withheldIn = [
    ...new Set(
      view.choices
        .filter(
          (choice) =>
            choice.connectorId !== record.connectorId &&
            addressesOf(choice, view.records).includes(record.url),
        )
        .map((choice) => choice.projectId),
    ),
  ];
  return {
    ...(chosenIn.length === 0 ? {} : { chosenIn }),
    ...(withheldIn.length === 0 ? {} : { withheldIn }),
  };
};

/** `projectId` chooses `record` for its service (`chosen`), or has no choice for it any more. */
export const withProjectChoice = (
  view: ConnectorChoiceView,
  record: Addressed,
  projectId: ProjectId,
  chosen: boolean,
): ReadonlyArray<ConnectorProjectChoice> => {
  const others: ConnectorProjectChoice[] = [];
  const movedTo = new Set<string>();
  for (const choice of view.choices) {
    if (choice.projectId !== projectId || !coversService(choice, record, view.records)) {
      others.push(choice);
      continue;
    }
    // Changing accounts must keep the service's old and new addresses together.
    for (const url of addressesOf(choice, view.records)) {
      if (url !== record.url) movedTo.add(url);
    }
  }
  if (chosen) {
    others.push({
      projectId,
      connectorId: record.connectorId,
      url: record.url,
      ...(movedTo.size > 0 ? { movedTo: [...movedTo] } : {}),
    });
  }
  return others;
};
