import { expect, it } from "vite-plus/test";
import { literalCounterCommands, rawCounterEffect } from "./scientTeXRawCounters";

const commands = literalCounterCommands(String.raw`\DeclareMathOperator{\distance}{dist}
\newcommand{\diagram}[1]{\begin{tikzpicture}\draw (#1,0);\end{tikzpicture}}
\newcommand{\bad}{\stepcounter{thm}}`);
const effect = (raw: string) => rawCounterEffect(raw, new Set(["lemma", "thm"]), commands);

it("accounts for a cited statement but never takes an inner equation label", () => {
  expect(
    effect(String.raw`\begin{lemma}[{\cite[Cor. 2]{key}}]\label{one}
    \distance \begin{equation}\label{eq}1\end{equation}\end{lemma}`),
  ).toEqual({ statement: "lemma", label: "one" });
  expect(
    effect(String.raw`\begin{thm}\begin{equation}\label{eq}1\end{equation}\end{thm}`)?.label,
  ).toBeUndefined();
  expect(effect(String.raw`\begin{figure}\diagram{1}\end{figure}`)?.statement).toBeUndefined();
  expect(effect(String.raw`\begin{figure}\diagram{1}\end{figure}`)).not.toBeNull();
});
it("refuses nested, unknown and stateful raw material", () => {
  for (const value of [
    "\\begin{thm}\\begin{lemma}\\end{lemma}\\end{thm}",
    "\\begin{figure}\\end{table}",
    "\\stepcounter{thm}",
    "\\bad",
    "\\section{Other}",
    "\\input{file}",
    "\\unknown",
  ])
    expect(effect(value)).toBeNull();
});
