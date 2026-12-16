import { NotebookPen, Radical } from "lucide-react";
import { msg, T, useMessages } from "gt-react";

import { MenuItem } from "~/components/ui/menu";

import type { NewDocumentFormat } from "./documentTemplates";

/** Each kind of document, with the words that tell it apart; hints are `msg()` strings. */
export const NEW_DOCUMENT_FORMATS = {
  markdown: { label: "Markdown", hint: msg("Notes · Word · PDF") },
  latex: { label: "LaTeX", hint: msg("Papers · PDF") },
} as const satisfies Record<NewDocumentFormat, { label: string; hint: string }>;

export type NewDocumentChoice = NewDocumentFormat | "notebook";

export function NewDocumentMenuItems(props: {
  readonly onChoose: (choice: NewDocumentChoice) => void;
}) {
  const messages = useMessages();
  return (
    <>
      {(["markdown", "latex"] as const).map((format) => (
        <MenuItem key={format} onClick={() => props.onChoose(format)}>
          {format === "markdown" ? (
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              className="text-blue-600 dark:text-blue-400"
            >
              <rect x="1" y="4.5" width="22" height="15" rx="2" />
              <path d="M5 16V8l3.5 5L12 8v8M17.5 8v7m-3-3 3 3 3-3" />
            </svg>
          ) : (
            <Radical aria-hidden className="text-teal-600 dark:text-teal-400" />
          )}
          <span className="flex-1">{NEW_DOCUMENT_FORMATS[format].label}</span>
          <span className="ps-4 text-2xs text-muted-foreground/45">
            {messages(NEW_DOCUMENT_FORMATS[format].hint)}
          </span>
        </MenuItem>
      ))}
      <MenuItem onClick={() => props.onChoose("notebook")}>
        <NotebookPen aria-hidden className="text-orange-600 dark:text-orange-400" />
        <span className="flex-1">
          <T>Notebook</T>
        </span>
        <span className="ps-4 text-2xs text-muted-foreground/45">
          <T>Code · Results</T>
        </span>
      </MenuItem>
    </>
  );
}
