import type { OfficeReason, OfficeSwitch } from "@scientfactory/analytics/office";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import { DataFileTableError } from "@t3tools/contracts/scientData";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { use, useRef } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useServerConfigs } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";

import { officeFileKey, type OfficeOpening, officeOpening, officeConsent } from "./officeAnalytics";
import { type OfficeFile, OfficeFileContext } from "./officeQuote";

const READERS = {
  docx: { app: "word", setting: "wordEditingEnabled" },
  pptx: { app: "powerpoint", setting: "powerPointEditingEnabled" },
  xlsx: { app: "excel", setting: "excelEditingEnabled" },
} as const satisfies Record<string, { app: string; setting: keyof ServerSettings }>;

const REASONS: ReadonlyArray<readonly [RegExp, OfficeReason]> = [
  [/too-(?:large|many|much|deep)|limit|nesting/u, "too-large"],
  [/unavailable|load-failed|incomplete/u, "unavailable"],
  [/timeout/u, "timeout"],
  [/engine|fonts/u, "engine"],
  [/drm|encrypted|protected/u, "protected"],
];
const isTableError = Schema.is(DataFileTableError);
const TABLE_REASONS = {
  not_found: "unavailable",
  unreadable: "unreadable",
  unsupported: "unsupported",
  invalid: "unreadable",
} as const satisfies Record<DataFileTableError["reason"], OfficeReason>;
/** Why a file could not be shown, from the viewer's own code. Its message is not read. */
export function readingReason(cause: unknown): OfficeReason {
  if (cause instanceof Event) return "engine";
  if (isTableError(cause)) return TABLE_REASONS[cause.reason];
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : null;
  if (typeof code !== "string") return "other";
  return REASONS.find(([known]) => known.test(code))?.[1] ?? "unreadable";
}

/** Reports how opening an Office file in its reader went. Any other kind is not measured. */
export function useOfficeReading(kind: string | null, given?: OfficeFile) {
  const around = use(OfficeFileContext);
  const file = given ?? around;
  const environmentId = file?.citeThread.environmentId ?? null;
  const reader = kind === "docx" || kind === "pptx" || kind === "xlsx" ? READERS[kind] : null;
  const settings = useServerConfigs().get(environmentId!)?.settings;
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const opening = useRef<OfficeOpening | null>(null);
  return {
    start: useStableCallback(() => {
      if (!file || !reader || !environmentId) return;
      const isProject = "path" in file && !/^(?:[a-z]:|[\\/])/iu.test(file.path);
      const editing: OfficeSwitch =
        !isProject || !canWrite || !settings
          ? "unavailable"
          : settings[reader.setting]
            ? "on"
            : "off";
      opening.current = officeOpening({
        consent: officeConsent(environmentId),
        app: reader.app,
        surface: "reader",
        file:
          "path" in file
            ? officeFileKey(environmentId, file.cwd, file.path)
            : officeFileKey(environmentId, "", file.attachment.id),
        editing,
      });
    }),
    /** It waits for a password, so how long it takes is up to the person. */
    waits: useStableCallback(() => opening.current?.waits()),
    ready: useStableCallback((known: Parameters<OfficeOpening["ready"]>[0]) =>
      opening.current?.ready(known),
    ),
    failed: useStableCallback((cause: unknown) => opening.current?.failed(readingReason(cause))),
    left: useStableCallback(() => opening.current?.left()),
  };
}
