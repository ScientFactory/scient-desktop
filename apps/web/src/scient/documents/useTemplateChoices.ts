import { msg, useMessages, type Msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { DOCUMENT_TEMPLATES, type BuiltInTemplateId } from "./documentTemplates";
import { type TemplatePicture, templatePicture } from "./templatePreviews";
import { userTemplates } from "./userTemplates";

export interface TemplateChoice {
  readonly id: string;
  readonly name: string;
  /** One of the person's own templates, rather than Scient's. */
  readonly own: boolean;
  /** Its first page, shown over its name. */
  readonly picture: TemplatePicture | null;
}

/**
 * The names people see for Scient's templates. `DOCUMENT_TEMPLATES` keeps the English names,
 * because a folder template's new folder is named after it.
 */
const BUILT_IN_TEMPLATE_LABELS = {
  blank: msg({ context: "LaTeX document template name" })`Blank`,
  article: msg({ context: "LaTeX document template name" })`Article`,
  thesis: msg({ context: "LaTeX document template name" })`Thesis`,
  "problem-set": msg({ context: "LaTeX document template name" })`Problem set`,
  "lab-report": msg({ context: "LaTeX document template name" })`Lab report`,
  "lecture-notes": msg({ context: "LaTeX document template name" })`Lecture notes`,
  "grant-proposal": msg({ context: "LaTeX document template name" })`Grant proposal`,
  "response-to-reviewers": msg({ context: "LaTeX document template name" })`Response to reviewers`,
  letter: msg({ context: "LaTeX document template name" })`Letter`,
  cv: msg({ context: "LaTeX document template name, curriculum vitae" })`CV`,
} satisfies Readonly<Record<BuiltInTemplateId, string | Msg>>;

/** Every template a new document can start from: Scient's, then the person's own. */
export function useTemplateChoices(): readonly TemplateChoice[] {
  const messages = useMessages();
  const own = useSyncExternalStore(userTemplates.subscribe, userTemplates.list);
  return [
    ...DOCUMENT_TEMPLATES.map(({ id }) => ({
      id,
      name: messages(BUILT_IN_TEMPLATE_LABELS[id]),
      own: false,
      picture: templatePicture(id, null),
    })),
    ...own.map(({ id, name, preview }) => ({
      id,
      name,
      own: true,
      picture: templatePicture(null, preview),
    })),
  ];
}
