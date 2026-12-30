import type {
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";

/**
 * A question or approval a WhatsApp request waits on, put to the owner in their private chat, and
 * their written answer read back. Approvals are for this once: nothing here approves for longer.
 */
export type TalkRequest = Extract<
  OrchestrationV2TurnItem,
  { type: "approval_request" | "user_input_request" }
>;
export type TalkRequestAnswer =
  | { readonly decision: "accept" | "decline" }
  | { readonly answers: Record<string, string | string[]> };

const YES = /^(?:yes|y|ok|okay|approve|allow|כן|אשר|מאשר|מאשרת|👍)[.!]*$/iu;
const NO = /^(?:no|n|decline|deny|לא|👎)[.!]*$/iu;
const clip = (text: string, length: number) =>
  text.length <= length ? text : text.slice(0, length).replace(/[\uD800-\uDBFF]$/u, "") + "…";

/** Whether a message that quotes nothing can be read as an answer: only an unmistakable one is. */
export const looksLikeAnswer = (text: string) =>
  YES.test(text.trim()) || NO.test(text.trim()) || /^\d{1,2}$/u.test(text.trim());

/** What the owner reads in WhatsApp, or undefined when it can only be answered in Scient. */
export function describeRequest(request: TalkRequest, thread: string): string | undefined {
  if (request.type === "approval_request") {
    // A page to open or a choice without a plain yes and no needs the app.
    const decisions = request.options?.map((option) => option.decision);
    if (
      request.url !== undefined ||
      (decisions && !(decisions.includes("accept") && decisions.includes("decline")))
    )
      return;
    const what = [request.prompt, request.reason].filter((part) => part?.trim()).join("\n\n");
    if (!what) return;
    return `*${thread}* needs your approval:\n\n${clip(what, 2500)}\n\nReply *yes* or *no*.`;
  }
  const several = request.questions.length > 1;
  const body = request.questions
    .map((question, index) =>
      [
        (several ? `*${index + 1}.* ` : "") + clip(question.question, 1200),
        ...question.options.map(
          (option, i) => `${i + 1}. ${option.label} · ${clip(option.description, 200)}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
  const hint = several
    ? "Reply with one answer per line, in order."
    : request.questions[0]?.options.length
      ? request.questions[0].multiSelect
        ? "Reply with the numbers, such as 1, 3."
        : "Reply with a number, or your own answer."
      : "Reply with your answer.";
  return `*${thread}* asks:\n\n${body}\n\n${hint}`;
}

function answerQuestion(question: OrchestrationV2UserInputQuestion, text: string) {
  const picks = /^\d{1,2}(?:\s*[,\s]\s*\d{1,2})*$/u.test(text) ? text.split(/[,\s]+/u) : [text];
  const values = picks.map((pick) => {
    const option =
      question.options[Number(pick) - 1] ??
      question.options.find((o) => o.label.toLowerCase() === pick.toLowerCase());
    return option && (option.value ?? option.label);
  });
  const chosen = values.filter((value) => value !== undefined);
  if (chosen.length === picks.length && chosen.length > 0)
    return question.multiSelect
      ? chosen.length >= (question.minSelections ?? 1)
        ? [...new Set(chosen)]
        : undefined
      : chosen.length === 1
        ? chosen[0]
        : undefined;
  return question.options.length === 0 || question.allowCustomAnswer !== false ? text : undefined;
}

/** The owner's words as an answer, or undefined when they don't answer what was asked. */
export function readRequestAnswer(
  request: TalkRequest,
  text: string,
): TalkRequestAnswer | undefined {
  const words = text.trim();
  if (!words) return;
  if (request.type === "approval_request")
    return YES.test(words)
      ? { decision: "accept" }
      : NO.test(words)
        ? { decision: "decline" }
        : undefined;
  const lines =
    request.questions.length > 1
      ? words
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      : [words];
  if (lines.length !== request.questions.length) return;
  const answers: Record<string, string | string[]> = {};
  for (const [index, question] of request.questions.entries()) {
    const answer = answerQuestion(question, lines[index]!);
    if (answer === undefined) return;
    answers[question.id] = answer;
  }
  return { answers };
}
